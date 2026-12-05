// Green Lane quick actions: login, checks + duty + XML, saved entries, memory of decisions, tariff search, job results.
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const L = require('./greenlane-local');
const A = require('./greenlane-auth');
const T = require('./greenlane-trial');
const C = require('./greenlane-credits');
const AW = require('./greenlane-asycuda');
const D = require('./greenlane-docs');

const H = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, x-gl-pass', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const out = (code, body) => ({ statusCode: code, headers: H, body: JSON.stringify(body) });

// Store an entry; an entry made from a batch also marks its waybill in the batch
// The Entries list reads one small key per entry instead of opening every entry: the key itself carries what the list
// shows and searches (ix/<month created>/<id>~<updated>~<status>~...). Saving an entry swaps its key.
const IXF = ['id', 'updated', 'status', 'lane', 'total', 'lines', 'changes', 'importer', 'supplier', 'invoice', 'waybill', 'batch', 'code'];
const ixEnc = v => encodeURIComponent(String(v ?? '').slice(0, 40)).replace(/~/g, '%7E');
function ixRow(e) {
  const d = e.draft || {}, inv = d.invoice || {}, t = d.transport || {};
  return { id: e.id, updated: e.updated || e.created || '', status: e.status || 'draft', lane: e.lane || '', total: e.totalDue ?? '', lines: (d.items || []).length, changes: (e.customsChanges || []).length,
    importer: (inv.buyer && inv.buyer.name) || (e.batch && e.batch.consignee) || '', supplier: (inv.seller && inv.seller.name) || '', invoice: inv.number || '',
    waybill: t.number || (e.batch && e.batch.bol) || '', batch: (e.batch && e.batch.name) || '', code: e.customs && e.customs.status === 'query' ? 'query' : '' };
}
const ixKey = e => `ix/${String(e.created || e.updated || new Date().toISOString()).slice(0, 7)}/` + IXF.map(f => ixEnc(ixRow(e)[f])).join('~');
function ixParse(k) {
  const m = k.match(/^ix\/(\d{4}-\d{2})\/(.*)$/); if (!m) return null;
  const v = m[2].split('~').map(x => { try { return decodeURIComponent(x); } catch (e) { return x; } }), r = { month: m[1], key: k };
  IXF.forEach((f, i) => r[f] = v[i] ?? '');
  r.total = r.total === '' ? null : Number(r.total); r.lines = Number(r.lines) || 0; r.changes = Number(r.changes) || 0; r.lane = r.lane || null;
  return r;
}
// every save of an entry goes through here, so the list never falls behind
async function putEntry(os, e) {
  const k = ixKey(e);
  if (e._ix !== k) { await os.set(k, 1); if (e._ix) await os.del(e._ix).catch(() => {}); e._ix = k; }
  await os.set('entries/' + e.id, e);
}
// all of a company's index rows (built once from the entries if this company's index predates it)
async function ixRows(os) {
  if (!(await os.get('ix-ready'))) {
    const keys = await os.list('entries/');
    for (let i = 0; i < keys.length; i += 10) await Promise.all(keys.slice(i, i + 10).map(async k => { const e = await os.get(k); if (e && e.id) await putEntry(os, e); }));
    await os.set('ix-ready', { at: new Date().toISOString(), n: keys.length });
  }
  const byId = new Map(), stale = [];
  for (const k of await os.list('ix/')) { const r = ixParse(k); if (!r) continue; const o = byId.get(r.id);
    if (!o) byId.set(r.id, r); else if (String(r.updated) > String(o.updated)) { stale.push(o.key); byId.set(r.id, r); } else stale.push(r.key); }
  for (const k of stale.slice(0, 20)) await os.del(k).catch(() => {});   // left over from two saves at the same moment
  return [...byId.values()];
}

async function saveEntry(os, st, who, e) {
  e.id = String(e.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6))).replace(/[^a-z0-9]/gi, '');
  e.updated = new Date().toISOString();
  // what was sent to ASYCUDA and any Customs query belong to the server: a save from the page never wipes them
  const old = await os.get('entries/' + e.id);
  e._ix = old ? old._ix : undefined;   // the list key is the server's, never the page's
  if (old) { e.created = e.created || old.created; for (const k of ['sent', 'customs']) if (old[k] !== undefined) e[k] = old[k]; }
  e.ticket = C.isPayg(who) ? await C.bind(st, who, e.ticket, e.id, old && old.ticket) : (old && old.ticket) || undefined;   // the credit that started it
  e.created = e.created || e.updated;
  if (e.customs && e.customs.status === 'query') e.batchStatus = 'query';   // stays flagged on the batch until resolved
  else if (e.customs && e.customs.status === 'resolved' && ['ready', 'downloaded'].includes(e.batchStatus)) e.batchStatus = e.customs.how;   // and shows how it was resolved
  await putEntry(os, e); DUPE_CACHE.delete(who.org || 'main');
  await rememberRates(os, who, e.draft).catch(() => {});
  await A.log(st, who, 'save', { entry: e.id, invoice: (((e.draft || {}).invoice) || {}).number || null, ...(e.offlineSavedAt ? { offline: true } : {}) });
  if (e.batch && e.batch.id && e.batch.key) {
    const b = await os.get('batches/' + e.batch.id);
    const h = b && (b.houses || []).find(x => x.key === e.batch.key);
    if (h) { Object.assign(h, { entryId: e.id, status: ['ready', 'stops', 'draft', 'invoice', 'waiting', 'query', 'amended', 'relodged'].includes(e.batchStatus) ? e.batchStatus : 'draft', totalDue: e.totalDue ?? null, invoice: (((e.draft || {}).invoice) || {}).number || null, updated: e.updated });
      b.updated = e.updated; await os.set('batches/' + b.id, b); }
  }
  return e;
}

// Invoices already on this company's other entries (from the Entries list keys), for "already on another entry"
const DUPE_CACHE = new Map();
async function dupesFor(os, org, draft, entryId) {
  const inv = draft.invoice || {}, nums = [...(inv.parts || []).map(p => p.number), inv.number].filter(Boolean).flatMap(n => String(n).split(' / ')).map(n => n.replace(/[^A-Za-z0-9]/g, '').toUpperCase()).filter(n => n.length >= 3);
  if (!nums.length) return [];
  let c = DUPE_CACHE.get(org || 'main');
  if (!c || Date.now() - c.at > 5000) { c = { at: Date.now(), rows: await ixRows(os) }; DUPE_CACHE.set(org || 'main', c); }
  return c.rows.filter(r => r.id !== entryId && String(r.invoice || '').split(' / ').some(n => nums.includes(n.replace(/[^A-Za-z0-9]/g, '').toUpperCase())))
    .slice(0, 5).map(r => ({ id: r.id, invoice: r.invoice, importer: r.importer, waybill: r.waybill }));
}
// prepare as the page normally gets it (learned location codes included)
async function prepareFull(st, body) {
  const draft = body.draft || {};
  const locs = (await st.get('codes/locations')) || {};
  draft.knownLocations = Object.keys(locs);
  const learn = gl.locationToLearn(draft);
  if (learn) { locs[learn] = { first: Date.now(), from: (draft.transport || {}).number || null }; await st.set('codes/locations', locs); draft.knownLocations.push(learn); }
  return L.localAction('prepare', { draft });
}

// Exchange rates each company has used, per currency, with when: the next entry in that currency starts from them
async function rememberRates(os, who, d) {
  if (!d) return;
  const inv = d.invoice || {}, cur = String(inv.currency || '').toUpperCase(), seen = {};
  if (/^[A-Z]{3}$/.test(cur) && cur !== 'XCD' && Number(d.exchangeRate) > 0) seen[cur] = Number(d.exchangeRate);
  for (const [c, r] of Object.entries(d.rates || {})) if (/^[A-Z]{3}$/.test(c) && c !== 'XCD' && Number(r) > 0) seen[c] = Number(r);
  if (!Object.keys(seen).length) return;
  const R = (await os.get('rates')) || {}, now = new Date().toISOString(); let changed = false;
  for (const [c, r] of Object.entries(seen)) if (!R[c] || R[c].rate !== r || now.slice(0, 10) > String(R[c].at).slice(0, 10)) { R[c] = { rate: r, at: now, by: who.email }; changed = true; }
  if (changed) await os.set('rates', R);
}

async function setBatchRow(os, e, status) {
  if (!(e.batch && e.batch.id && e.batch.key)) return;
  const b = await os.get('batches/' + e.batch.id), h = b && (b.houses || []).find(x => x.key === e.batch.key);
  if (h) { h.status = status; b.updated = new Date().toISOString(); await os.set('batches/' + b.id, b); }
}
function keepSent(e, snap) { snap.amended = !!(e.customs && e.customs.status === 'query'); e.sent = [...(e.sent || []), snap].slice(-10); }

// Reads one manifest job and keeps the result (the picture itself is dropped once read). Used by the background function.
async function runManifestJob(st, job) {
  const j = await st.get(`mjob/${job}`); if (!j || j.result || j.error) return;
  const [, m] = await gl.metered(async () => { try { j.result = await gl.readManifest(j.image); } catch (e) { j.error = 'Could not read this page: ' + e.message; } });
  await A.recordUsage(st, j.org, 'manifest', m);
  delete j.image; j.done = Date.now(); await st.set(`mjob/${job}`, j);
}
// Every request runs inside an AI usage meter; what it used is recorded against the company (owner-only view).
exports.handler = async (event) => {
  const [r, m] = await gl.metered(() => handle(event));
  if (m.calls && m.st) await A.recordUsage(m.st, m.org, m.action, m);
  return r;
};
async function handle(event) {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: H, body: '' };
  try { connectLambda(event); } catch (e) {}
  const q = event.queryStringParameters || {};
  const action = q.action;
  try {
    // Phone companion: no password, only a short-lived pairing code shown as a QR on the computer.
    if (action === 'pairCheck' || action === 'pairUpload') {
      const st0 = gl.store(getStore);
      const code = String(q.code || '').replace(/[^a-z0-9]/gi, '').slice(0, 16);
      const pr = code && await st0.get('pair/' + code);
      if (!pr || Date.now() > pr.expires) return out(404, { error: 'This link has expired. Scan the new code on the computer.' });
      if (action === 'pairCheck') return out(200, { ok: true, count: pr.count, minutesLeft: Math.round((pr.expires - Date.now()) / 60000) });
      if (pr.count >= 25) return out(400, { error: 'Too many photos for one entry' });
      const im = (JSON.parse(event.body || '{}').image) || {};
      if (!im.data || im.data.length > 6e6) return out(400, { error: 'Photo missing or too large' });
      pr.count++; await st0.set(`pair/${code}/${String(pr.count).padStart(3, '0')}`, { name: im.name || `phone-${pr.count}.jpg`, mediaType: im.mediaType || 'image/jpeg', data: im.data, at: Date.now() });
      await st0.set('pair/' + code, pr);
      return out(200, { ok: true, count: pr.count });
    }
    // Public "talk to us" form on the demo page: no sign-in. Saved here and sent to the admin's Telegram.
    if (action === 'enquiry') {
      if (event.httpMethod !== 'POST') return out(405, { error: 'POST only' });
      const b = JSON.parse(event.body || '{}');
      if (b.website) return out(200, { ok: true });   // a form-filling robot filled the hidden field
      const s1 = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
      const e = { name: s1(b.name, 80), company: s1(b.company, 100), email: s1(b.email, 120).toLowerCase(), phone: s1(b.phone, 40), whatsapp: s1(b.whatsapp, 40), kind: s1(b.kind, 40), plan: s1(b.plan, 30), perMonth: s1(b.perMonth, 30), message: String(b.message || '').trim().slice(0, 1000), from: s1(b.from, 40) || 'demo', at: new Date().toISOString() };
      if (!e.name) return out(400, { error: 'Add your name' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.email)) return out(400, { error: 'Add your email address' });
      if (e.phone.replace(/\D/g, '').length < 7) return out(400, { error: 'Add your phone number' });
      const st0 = gl.store(getStore);
      const ip = s1((event.headers || {})['x-nf-client-connection-ip'] || (event.headers || {})['x-forwarded-for'] || 'x', 60).split(',')[0];
      const rk = 'enq-rl/' + require('crypto').createHash('sha256').update(ip).digest('hex').slice(0, 24);
      const rl = (await st0.get(rk)) || { n: 0, since: Date.now() };
      if (Date.now() - rl.since > 3600e3) { rl.n = 0; rl.since = Date.now(); }
      if (rl.n >= 5) return out(429, { error: 'Thanks, we already have your message. We\'ll be in touch.' });
      rl.n++; await st0.set(rk, rl);
      await st0.set('enquiry/' + e.at.replace(/[:.]/g, '-') + '-' + require('crypto').randomBytes(3).toString('hex'), e);
      let told = false;
      try {
        const token = process.env.WATCH_BOT_TOKEN;
        if (token) {
          const W = require('./watch-core'), ws = W.blobStore(getStore), tg = W.telegram(token);
          const admins = (await Promise.all((await ws.list('user/')).map(async k => ({ id: k.slice(5), u: await ws.get(k) })))).filter(x => x.u && x.u.role === 'admin');
          const msg = `🟢 <b>Green Lane enquiry</b>${e.plan ? ' · ' + W.esc(e.plan) : ''}\n<b>${W.esc(e.name)}</b>${e.company ? ' · ' + W.esc(e.company) : ''}\n📧 ${W.esc(e.email)}\n📞 ${W.esc(e.phone)}${e.whatsapp ? '\nWhatsApp ' + W.esc(e.whatsapp) : ''}${e.kind ? '\n' + W.esc(e.kind) : ''}${e.perMonth ? ' · about ' + W.esc(e.perMonth) + ' entries a month' : ''}${e.message ? '\n\n' + W.esc(e.message) : ''}`;
          for (const { id } of admins) { const r = await tg.send(id, msg); if (r && r.ok) told = true; }
        }
      } catch (err) { console.log('enquiry telegram', err.message); }
      return out(200, { ok: true, told });
    }
    const st = gl.store(getStore);
    // Email sign-in for company users (the owner keeps using the AVA admin password)
    // is ASYCUDA reachable? (the 5-minute watch's latest reading; public, holds nothing private)
    if (action === 'asycudaStatus') return out(200, await AW.status(gl.store(getStore)));
    if (action === 'signin') {
      const b = JSON.parse(event.body || '{}');
      const r = await A.signIn(st, b.email, b.password);
      // Green Lane's own admin typed an email out of habit: the admin password still signs them in as admin
      if (r.error && b.password && await gl.authed({ headers: { 'x-gl-pass': String(b.password) } })) return out(200, { owner: true });
      if (r.error) return out(401, r);
      await A.log(st, { org: r.user.org, email: r.user.email, name: r.user.name }, 'signin');
      return out(200, r);
    }
    const who = await A.identify(event, st, gl);
    if (!who) return out(401, { error: 'Wrong password, or your session has ended — sign in again' });
    const os = A.scoped(st, who.org);   // this company's own entries, memory and choices
    const meter = gl.meterHere(); if (meter) Object.assign(meter, { st, org: who.org, action });
    if (action === 'login') return out(200, { ok: true, tariffLines: Object.keys(gl.tariff()).length, who, trial: await T.status(st, who) });
    if (action === 'signout') { await A.signOut(st, event); return out(200, { ok: true }); }
    if (action === 'password') { const b = JSON.parse(event.body || '{}'); const r = await A.changePassword(st, who, b.old, b.new); return out(r.error ? 400 : 200, r); }
    // A temporary password must be replaced before anything else works.
    if (who.mustChange) return out(403, { error: 'Choose your own password first', mustChange: true });
    // Batch processing is part of the Enterprise plans (and the trial's 2 batches)
    if (['batchSave', 'batchList', 'batchGet', 'batchDelete', 'batchXml', 'batchMatch', 'manifestPage', 'manifestPageGet'].includes(action) && !A.batchAllowed(who))
      return out(403, { error: 'Batch processing is part of the Enterprise plans. Schedule a consultation to add it.', enterprise: true });
    // Administration and the monitor (owner: everything; company admin: their own company)
    if (action.startsWith('admin')) {
      if (!['owner', 'admin'].includes(who.role)) return out(403, { error: 'Admins only' });
      const b = JSON.parse(event.body || '{}'); let r;
      if (action === 'adminOrgs') r = { orgs: who.role === 'owner' ? await A.listOrgs(st) : [{ id: who.org, name: who.orgName }] };
      else if (action === 'adminOrgCreate') r = await A.createOrg(st, who, b);
      else if (action === 'adminOrgUpdate') r = await A.updateOrg(st, who, b);
      else if (action === 'adminUsers') r = { users: await A.listUsers(st, who, q.org) };
      else if (action === 'adminUserCreate') r = await A.createUser(st, who, b);
      else if (action === 'adminUserUpdate') r = await A.updateUser(st, who, b);
      else if (action === 'adminUserDelete') r = await A.deleteUser(st, who, b);
      else if (action === 'adminOrgDelete') r = await A.deleteOrg(st, who, b);
      else if (action === 'adminMonitor') r = await A.monitor(st, who, q.month);
      else if (action === 'adminAccountSetup' || action === 'adminEnquirySetup') {   // owner: a company and its admin login in one step (from an enquiry, or typed in)
        const s = await A.setupAccount(st, who, b); const { status, ...rest } = s;
        if (s.ok) await A.log(st, who, 'admin', { what: 'OrgCreate', target: s.org.id, from: b.id ? 'enquiry' : 'monitor', person: s.user.email });
        return out(status, rest);
      }
      else if (action === 'adminEnquiries') {   // the demo page's enquiry form: owner only
        if (who.role !== 'owner') return out(403, { error: 'Owner only' });
        if (event.httpMethod === 'POST') { const u = await A.enquiryUpdate(st, who, b); if (u.error) return out(404, u); }
        r = await A.enquiries(st, { show: q.show || b.show, page: q.page || b.page });
      }
      else if (action === 'adminAsycuda') { if (who.role !== 'owner') return out(403, { error: 'Owner only' }); r = await AW.history(st); }
      else if (action === 'adminActivity') r = await A.activity(st, who, { month: q.month, org: q.org, page: q.page });
      // entry credits: balances for Per entry companies, and adding credits for a bank transfer (owner only)
      else if (action === 'adminCredits') {
        if (who.role !== 'owner') return out(403, { error: 'Owner only' });
        if (event.httpMethod === 'POST') {
          const org = String(b.org || '').replace(/[^a-z0-9-]/gi, ''), qty = Math.trunc(Number(b.qty) || 0), kind = b.kind === 'bank' ? 'bank' : 'owner';
          if (!org || !(await A.listOrgs(st)).some(o => o.id === org)) return out(404, { error: 'No such company' });
          if (b.unlock) {   // a waybill typo locked in at the first download
            const n = await C.unlock(st, org, b.unlock); await A.log(st, who, 'credits', { company: org, unlocked: String(b.unlock).slice(0, 40), n });
            if (!n) return out(404, { error: 'No locked entry with that waybill for this company' });
          } else {
            if (!qty || Math.abs(qty) > 10000) return out(400, { error: 'Choose a number of credits' });
            await C.add(st, org, qty, kind); await A.log(st, who, 'credits', { company: org, added: qty, kind, note: String(b.note || '').slice(0, 120) });
          }
        }
        const orgs = (await A.listOrgs(st)).filter(o => o.plan === C.PLAN);
        r = { priceXCD: C.PRICE_XCD, square: !!C.square(), squareEnv: (C.square() || {}).env || null, companies: await Promise.all(orgs.map(async o => ({ id: o.id, name: o.name, ...(await C.balance(st, o.id)), history: await C.history(st, o.id, 8) }))) };
      }
      // what the AI costs: Green Lane's owner only, never a company admin
      else if (action === 'adminUsage') { if (who.role !== 'owner') return out(403, { error: 'Owner only' }); r = { ...(await A.usageReport(st, q.month, gl.usdOf)), price: gl.PRICE, model: gl.MODEL }; }
      // Customs' exchange rates: one table for every company, kept by the owner; companies see it, and the owner sees the
      // currencies companies have used that the table doesn't have yet
      else if (action === 'adminRates') {
        const customs = (await st.get('codes/customsRates')) || {}, used = [];
        const orgs = who.role === 'owner' ? await A.listOrgs(st) : [{ id: who.org, name: who.orgName }];
        for (const o of orgs) { const R = (await A.scoped(st, o.id).get('rates')) || {};
          for (const [c, m] of Object.entries(R)) if (c !== 'USD' && c !== 'XCD') used.push({ code: c, rate: m.rate, at: m.at, org: o.id, orgName: o.name, inTable: !!customs[c], differs: !!customs[c] && customs[c].rate !== m.rate && String(m.at) > String(customs[c].at || '') }); }
        r = { customs, used: used.sort((a, b) => String(b.at).localeCompare(String(a.at))), canEdit: who.role === 'owner' };
      }
      else if (action === 'adminRateSet') {
        if (who.role !== 'owner') return out(403, { error: 'Only the Green Lane owner keeps Customs\' rates' });
        const code = String(b.code || '').toUpperCase().trim(), rate = Number(b.rate);
        let C = {}; try { C = gl.currencies ? gl.currencies() : {}; } catch (e) {}
        if (!/^[A-Z]{3}$/.test(code) || (Object.keys(C).length && !C[code])) return out(400, { error: `${code || 'That'} isn't a currency code` });
        if (code === 'XCD') return out(400, { error: 'EC$ is always 1' });
        if (!(rate > 0)) return out(400, { error: 'Enter the rate to EC$' });
        const T = (await st.get('codes/customsRates')) || {};
        T[code] = { rate, from: /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : new Date().toISOString().slice(0, 10), at: new Date().toISOString(), by: who.email };
        await st.set('codes/customsRates', T); r = { ok: true, customs: T };
      }
      else if (action === 'adminRateDelete') {
        if (who.role !== 'owner') return out(403, { error: 'Only the Green Lane owner keeps Customs\' rates' });
        const T = (await st.get('codes/customsRates')) || {}; delete T[String(b.code || '').toUpperCase()]; await st.set('codes/customsRates', T); r = { ok: true, customs: T };
      }
      else return out(400, { error: 'unknown action' });
      if (r.error) return out(400, r);
      if (/Create|Update|Delete/.test(action)) await A.log(st, who, 'admin', { what: action.replace('admin', ''), target: b.email || b.id || b.name || null });
      return out(200, r);
    }
    // Trial companies: what's used and what's left; after the trial ends, entries can still be looked at
    if (action === 'trial') return out(200, { trial: await T.status(st, who) });
    if (action === 'rates') return out(200, { rates: (await os.get('rates')) || {}, customs: (await st.get('codes/customsRates')) || {} });
    if (T.isTrial(who) && T.ended(who) && T.ENDED_BLOCKS.includes(action)) return out(403, T.endedMsg(who));
    if (action === 'logExport') { const b = JSON.parse(event.body || '{}'); await A.log(st, who, 'export', { invoice: String(b.invoice || '').slice(0, 40), lines: Number(b.lines) || 0, totalDue: Number(b.totalDue) || null, layout: b.layout || null }); return out(200, { ok: true }); }
    if (action === 'pairStart') {
      const st0 = gl.store(getStore);
      const code = require('crypto').randomBytes(9).toString('base64').replace(/[^a-z0-9]/gi, '').slice(0, 10);
      await st0.set('pair/' + code, { created: Date.now(), expires: Date.now() + 45 * 60000, count: 0 });
      const url = `${(event.headers && (event.headers['x-forwarded-proto'] || 'https'))}://${event.headers.host}/greenlane/snap.html?c=${code}`;
      const qr = await require('qrcode').toDataURL(url, { margin: 1, width: 240 });
      return out(200, { code, url, qr });
    }
    if (action === 'pairPoll') {
      const st0 = gl.store(getStore); const code = String(q.code || '').replace(/[^a-z0-9]/gi, '');
      const since = Number(q.since || 0);
      const keys = (await st0.list(`pair/${code}/`)).sort().filter(k => Number(k.split('/').pop()) > since).slice(0, 4);
      const images = []; for (const k of keys) { const v = await st0.get(k); if (v) images.push({ n: Number(k.split('/').pop()), ...v }); }
      return out(200, { images });
    }
    const body = event.body ? JSON.parse(event.body) : {};

    // Reading and classifying run as short calls (each within Netlify's 26 s), one photo or one batch at a time.
    // A manifest page (or a manifest spreadsheet) is read in a background job, since a long page can take more than
    // Netlify's 26 s; the page asks for the result every few seconds. Each page counts as one reading for a trial.
    if (action === 'manifestPage') {
      const lim = await T.beforeRead(st, who, body.trial || {}); if (lim) return out(403, lim);
      const im = body.image || {}; if (!im.data || im.data.length > 8e6) return out(400, { error: 'Page missing or too large' });
      const job = require('crypto').randomBytes(12).toString('hex');
      await st.set(`mjob/${job}`, { org: who.org || null, user: who.email || 'owner', at: Date.now(), image: { name: String(im.name || '').slice(0, 120), mediaType: im.mediaType, data: im.data, page: Number(im.page) || null, of: Number(im.of) || null } });
      await A.log(st, who, 'read', { file: String(im.name || '').slice(0, 60), manifest: true });
      const base = process.env.URL || process.env.DEPLOY_PRIME_URL;
      if (base && process.env.ADMIN_SECRET) {
        const r = await fetch(`${base}/.netlify/functions/greenlane-manifest-background`, { method: 'POST', headers: { 'x-agent-key': process.env.ADMIN_SECRET, 'Content-Type': 'application/json' }, body: JSON.stringify({ job }) }).catch(e => ({ ok: false, status: e.message }));
        if (!(r.status === 202 || r.ok)) return out(500, { error: 'Could not start reading the page (' + r.status + ')' });
      } else await runManifestJob(st, job);   // local testing: no background functions, read it straight away
      return out(200, { job });
    }
    if (action === 'manifestPageGet') {
      const job = String(q.job || '').replace(/[^a-f0-9]/g, '');
      const j = job && await st.get(`mjob/${job}`); if (!j || (j.org || null) !== (who.org || null)) return out(404, { error: 'Reading not found' });
      if (j.error) return out(200, { done: true, error: j.error });
      if (j.result) return out(200, { done: true, result: j.result });
      if (Date.now() - j.at > 10 * 60000) return out(200, { done: true, error: 'Reading this page took too long. Try it again, or as a clearer photo' });
      return out(200, { done: false });
    }
    if (action === 'read') { const lim = await T.beforeRead(st, who, body.trial || {}); if (lim) return out(403, lim); const ca = await C.allow(st, who, body.ticket, 'read'); if (!ca.ok) return out(402, ca); const r = await gl.readDocuments([body.image].filter(Boolean)); await A.log(st, who, 'read', { file: String((body.image || {}).name || '').slice(0, 60) }); return out(200, r); }
    if (action === 'classifyA') { const its = (body.items || []).slice(0, 10); const ca = await C.allow(st, who, body.ticket, 'lines', its.length); if (!ca.ok) return out(402, ca); const r = { lines: await gl.classifyA(its, (d) => os.get(gl.memKey(d))) }; await Promise.all(its.map(it => A.log(st, who, 'classify', { item: String(it.description || '').slice(0, 60) }))); return out(200, r); }
    if (action === 'classifyB') { const ca = await C.allow(st, who, body.ticket, 'none'); if (!ca.ok) return out(402, ca); } if (action === 'classifyB') return out(200, { lines: await gl.classifyB((body.items || []).slice(0, 10)) });

    // Per entry (credits): the checks and the duty as usual; the entry file comes from creditExport, which uses a credit
    if (action === 'prepare' && C.isPayg(who)) {
      (body.draft || {})._dupes = await dupesFor(os, who.org, body.draft || {}, body.entryId || null).catch(() => []);
      const r = await prepareFull(st, body);
      return out(200, { ...r, xml: null, xmlUnctad: null, creditLocked: !!r.xml, credits: (await C.balance(st, who.org)).balance });
    }
    if (action === 'creditExport') {
      const id = String(body.id || '').replace(/[^a-z0-9]/gi, ''), e = id && await os.get('entries/' + id);
      if (!e || !e.draft) return out(404, { error: 'Save the entry first' });
      const p = gl.prepare(e.draft);
      if (!p.ready || !p.xml) return out(400, { error: 'The entry is not complete' });
      const u = await C.use(st, who, e);
      if (!u.ok) return out(u.locked ? 409 : 402, u);
      await A.log(st, who, 'export', { invoice: (((e.draft || {}).invoice) || {}).number || null, lines: ((e.draft.invoice || {}).lines || []).length, totalDue: p.assessment.totalDue, layout: 'asycuda', credit: true });
      return out(200, { xml: p.xml, xmlUnctad: p.xmlUnctad || null, credits: (await C.balance(st, who.org)).balance });
    }
    if (action === 'credits') return out(200, await C.info(st, who));
    if (action === 'asycudaReport') return out(200, await AW.report(st, who));   // a broker: "ASYCUDA is down for me too"
    if (action === 'creditStart') { const r = await C.start(st, who); if (r.ticket) await A.log(st, who, 'creditStart', { ticket: r.ticket }); return out(r.ok ? 200 : 402, r); }
    if (action === 'buyCredits') {
      const r = await C.buy(st, who, body || {});
      if (r.ok) await A.log(st, who, 'credits', { added: r.added, usd: r.chargedUSD, payment: r.paymentId });
      const { status, ...rest } = r; return out(status, rest);
    }
    if (action === 'prepare' && T.isTrial(who)) {
      // a trial gets the checks and the duty here; the entry file itself comes from trialExport, which counts it
      (body.draft || {})._dupes = await dupesFor(os, who.org, body.draft || {}, body.entryId || null).catch(() => []);
      const r = await prepareFull(st, body);
      return out(200, { ...r, xml: null, xmlUnctad: null, trialLocked: !!r.xml });
    }
    if (action === 'trialExport') {
      if (!T.isTrial(who)) return out(400, { error: C.isPayg(who) ? 'Entry files on the Per entry plan come from creditExport' : 'For trial accounts only' });
      const id = String(body.id || '').replace(/[^a-z0-9]/gi, ''), e = id && await os.get('entries/' + id);
      if (!e || !e.draft) return out(404, { error: 'Save the entry first' });
      const p = gl.prepare(e.draft);
      if (!p.ready) return out(400, { error: 'The entry is not complete' });
      if (p.stops) return out(400, { error: `Resolve the ${p.stops === 1 ? 'stop' : p.stops + ' stops'} first: in the trial, entry files are made once every stop is cleared` });
      const m = await T.mayExport(st, who, e);
      if (!m.ok) return out(403, m);
      await A.log(st, who, 'export', { invoice: (((e.draft || {}).invoice) || {}).number || null, lines: ((e.draft.invoice || {}).lines || []).length, totalDue: p.assessment.totalDue, layout: 'asycuda', trial: true });
      return out(200, { xml: p.xml, xmlUnctad: p.xmlUnctad || null, trial: await T.status(st, who) });
    }
    if (action === 'prepare') {
      const draft = body.draft || {};
      draft._dupes = await dupesFor(os, who.org, draft, body.entryId || null).catch(() => []);
      const locs = (await st.get('codes/locations')) || {};
      draft.knownLocations = Object.keys(locs);
      const learn = gl.locationToLearn(draft);
      if (learn) { locs[learn] = { first: Date.now(), from: (draft.transport || {}).number || null }; await st.set('codes/locations', locs); draft.knownLocations.push(learn); }
      return out(200, L.localAction('prepare', { draft }));
    }
    if (action === 'locations') {
      const locs = (await st.get('codes/locations')) || {};
      if (q.forget && ['owner', 'admin'].includes(who.role)) { delete locs[gl.locCode(q.forget)]; await st.set('codes/locations', locs); }
      return out(200, { seeds: gl.SEED_LOCATIONS, learned: Object.entries(locs).map(([code, v]) => ({ code, ...v })) });
    }
    if (action === 'note') return out(200, L.localAction('note', body));

    if (action === 'codes' || action === 'place') return out(200, L.localAction(action, body, q));
    if (action === 'tariff') {
      const res = L.tariffSearch(q.q), s = String(q.q || '').toLowerCase().trim();
      const words = s.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !/^\d+$/.test(w));
      // few or no text matches: ask the AI which headings such goods fall under
      let headings = [];
      if (words.length && res.length < 4 && q.ai !== '0' && (!C.isPayg(who) || await C.ticketOf(st, who, q.t))) { try { headings = await gl.searchHeadings(s); } catch (e) {} }
      return out(200, { lines: res, headings });
    }
    if (action === 'save') { const e = await saveEntry(os, st, who, body.entry || {}); return out(200, { ok: true, id: e.id }); }
    // Offline mode: the licence (renewed each time they're online), and syncing what was done offline
    if (action === 'offline') return out(200, await A.offlineLicence(st, who));
    // The browser engine for offline mode: only for companies that have offline use (Enterprise, and Green Lane's own admin)
    if (action === 'engine') {
      const lic = await A.offlineLicence(st, who);
      if (lic.disabled) return out(403, { error: 'Offline use is part of the Enterprise plans' });
      const fs = require('fs'), path = require('path');
      let js = null;
      for (const f of [path.join(__dirname, 'greenlane-data', 'engine.js'), path.join(process.env.LAMBDA_TASK_ROOT || '', 'netlify/functions/greenlane-data/engine.js')]) { try { js = fs.readFileSync(f, 'utf8'); break; } catch (e) {} }
      if (!js) return out(500, { error: 'The offline engine is not on the server' });
      return { statusCode: 200, headers: { ...H, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'private, no-store' }, body: js };
    }
    if (action === 'offlineSync') {
      const saved = [];
      for (const x of (body.entries || []).slice(0, 200)) { const e = await saveEntry(os, st, who, { ...(x.entry || x), offlineSavedAt: x.at || null }); saved.push({ local: x.localId || null, id: e.id }); }
      let events = 0;
      for (const ev of (body.events || []).slice(0, 2000)) { if (!['export', 'print'].includes(ev.action)) continue; await A.log(st, who, ev.action, { ...(ev.detail || {}), offline: true, offlineAt: String(ev.at || '').slice(0, 30) }); events++; }
      await A.log(st, who, 'offlinesync', { entries: saved.length, events });
      return out(200, { ok: true, saved, events });
    }
    // Entries: newest first, 50 at a time; q searches importer, supplier, invoice, waybill, batch, status and date
    if (action === 'list') {
      const all = await ixRows(os), months = {};
      for (const r of all) months[r.month] = (months[r.month] || 0) + 1;
      const words = String(q.q || '').toLowerCase().split(/\s+/).filter(Boolean), month = String(q.month || ''), status = String(q.status || '');
      let rows = all.filter(r => (!month || r.month === month) && (!status || r.status === status || r.code === status) &&
        words.every(w => [r.importer, r.supplier, r.invoice, r.waybill, r.batch, r.status, r.id, String(r.updated).slice(0, 10), r.total != null ? Number(r.total).toFixed(2) : ''].join(' ').toLowerCase().includes(w)));
      rows.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
      const size = Math.min(200, Math.max(10, Number(q.size) || 50)), page = Math.max(0, Number(q.page) || 0);
      return out(200, { entries: rows.slice(page * size, page * size + size).map(({ key, month, lines, code, ...r }) => r), total: rows.length, all: all.length, page, size, months: Object.entries(months).sort((a, b) => b[0].localeCompare(a[0])).map(([m, n]) => ({ month: m, n })) });
    }
    if (action === 'get') return out(200, (await os.get('entries/' + q.id)) || { error: 'not found' });
    // an entry's documents, kept online with it (this company's own store only)
    if (['docList', 'docGet', 'docPut', 'docDel'].includes(action)) {
      const r = action === 'docList' ? await D.list(os, q.entry) : action === 'docGet' ? await D.get(os, q.entry, q.hash)
        : action === 'docPut' ? await D.put(os, body || {}) : await D.del(os, body || {});
      if (r.error) return out(r.status || 400, { error: r.error });
      return out(200, r);
    }
    // Sent to ASYCUDA, and Customs queries: the record of what was declared, the reason Customs pushed back, and how it was put right
    if (['markSent', 'customsInfo', 'customsQuery', 'customsResolve', 'compareSent'].includes(action)) {
      const id = String((body || {}).id || '').replace(/[^a-z0-9]/gi, ''), e = id && await os.get('entries/' + id);
      if (!e) return out(404, { error: 'Save the entry first' });
      const now = new Date().toISOString();
      // the tariff lines of the declaration Customs queried: the page offers to remember any line the broker then changed as Customs' decision
      const queried = () => { const qAt = (e.customs || {}).at, S0 = e.sent || [], w = qAt ? [...S0].reverse().find(x => x.at <= qAt) : null; return w ? w.items.map(it => ({ n: it.n, desc: it.desc, code: it.code })) : null; };
      const info = () => ({ customs: e.customs || null, queried: queried(), sent: (e.sent || []).map(x => ({ at: x.at, totalDue: x.totalDue, amended: !!x.amended })) });
      if (action === 'customsInfo') return out(200, info());
      if (action === 'markSent') {
        const p = gl.prepare(body.draft || e.draft); if (!p.ready) return out(400, { error: 'The entry is not complete' });
        keepSent(e, gl.snapshotOf(body.draft || e.draft, p)); await putEntry(os, e);
        if (!(e.customs && e.customs.status === 'query')) await setBatchRow(os, e, 'downloaded');
        return out(200, info());
      }
      if (action === 'customsQuery') {
        const reason = String(body.reason || '').trim().slice(0, 500); if (!reason) return out(400, { error: 'Say what Customs queried' });
        const h = [...((e.customs || {}).history || []), { at: now, what: 'query', reason, ref: String(body.ref || '').slice(0, 60) || undefined }];
        e.customs = { status: 'query', reason, ref: String(body.ref || '').slice(0, 60) || null, at: now, history: h }; await putEntry(os, e);
        await setBatchRow(os, e, 'query'); await A.log(st, who, 'customsquery', { entry: e.id, invoice: (((e.draft || {}).invoice) || {}).number || null });
        return out(200, info());
      }
      if (action === 'customsResolve') {
        const how = ['amended', 'relodged'].includes(body.how) ? body.how : null; if (!how) return out(400, { error: 'Amended in ASYCUDA, or cancelled and re-lodged?' });
        if (!e.customs || e.customs.status !== 'query') return out(400, { error: 'There is no open Customs query on this entry' });
        const p = gl.prepare(e.draft); if (p.ready) { keepSent(e, gl.snapshotOf(e.draft, p)); e.sent[e.sent.length - 1].resolution = how; }
        e.customs = { ...e.customs, status: 'resolved', how, resolvedAt: now, note: String(body.note || '').slice(0, 300) || null, history: [...(e.customs.history || []), { at: now, what: how, note: String(body.note || '').slice(0, 300) || undefined }] };
        await putEntry(os, e); await setBatchRow(os, e, how); await A.log(st, who, 'customsresolve', { entry: e.id, how });
        return out(200, info());
      }
      if (action === 'compareSent') {
        const S0 = e.sent || []; if (!S0.length) return out(400, { error: 'This entry has not been sent to ASYCUDA from Green Lane yet' });
        const qAt = (e.customs || {}).at, was = [...S0].reverse().find(x => !qAt || x.at <= qAt) || S0[S0.length - 1];
        const p = gl.prepare(body.draft || e.draft);
        return out(200, { was: { ...was, xml: undefined }, now: p.ready ? { ...gl.snapshotOf(body.draft || e.draft, p), xml: undefined } : null, stops: p.stops || 0, customs: e.customs || null });
      }
    }
    if (action === 'deleteEntry') {
      const id = String((body || {}).id || '').replace(/[^a-z0-9]/gi, ''); const e = id && await os.get('entries/' + id);
      if (!e) return out(404, { error: 'Entry not found' });
      // a batch waybill that pointed at it goes back to needing an invoice
      if (e.batch && e.batch.id) { const bt = await os.get('batches/' + e.batch.id); const h = bt && (bt.houses || []).find(x => x.entryId === id);
        if (h) { delete h.entryId; delete h.totalDue; delete h.invoice; h.status = 'waiting'; bt.updated = new Date().toISOString(); await os.set('batches/' + bt.id, bt); } }
      await os.del('entries/' + id); if (e._ix) await os.del(e._ix).catch(() => {});
      await D.delAll(os, id).catch(() => {});   // its documents go with it
      await A.log(st, who, 'delete', { entry: id, invoice: (((e.draft || {}).invoice) || {}).number || null });
      return out(200, { ok: true });
    }
    // Batches: one manifest (a consolidated flight or vessel) -> one entry per house waybill
    if (action === 'batchSave') {
      const b = body.batch || {}; b.id = String(b.id || ('b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5))).replace(/[^a-z0-9]/gi, '');
      const lim = await T.beforeBatchSave(st, os, who, (body.batch || {}).id); if (lim) return out(403, lim);
      const old = await os.get('batches/' + b.id);
      const keep = new Map(((old && old.houses) || []).map(h => [h.key, h]));
      b.houses = (b.houses || []).slice(0, 5000).map(h => { const o = keep.get(h.key); return o && o.entryId && !h.entryId ? { ...h, entryId: o.entryId, status: o.status, totalDue: o.totalDue, invoice: o.invoice } : h; })
        // a Customs query, and how it was resolved, are set on the server only: a stale copy of the batch in the page can't clear them
        .map(h => { const o = keep.get(h.key); return o && ['query', 'amended', 'relodged'].includes(o.status) && o.entryId === h.entryId && !['query', 'amended', 'relodged'].includes(h.status) ? { ...h, status: o.status } : h; });
      b.updated = new Date().toISOString(); b.created = (old && old.created) || b.created || b.updated; b.by = b.by || who.email;
      await os.set('batches/' + b.id, b); if (!old) await T.afterBatchSave(st, who, b.id);
      return out(200, { ok: true, id: b.id, batch: b });
    }
    if (action === 'batchList') {
      const rows = [];
      for (const k of (await os.list('batches/')).slice(-100)) { const b = await os.get(k); if (!b) continue;
        const H = b.houses || []; rows.push({ id: b.id, name: b.name, manifestRef: b.manifestRef, flight: b.flight, updated: b.updated, houses: H.length, ready: H.filter(h => ['ready', 'downloaded', 'amended', 'relodged'].includes(h.status)).length, started: H.filter(h => h.entryId).length }); }
      rows.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
      return out(200, { batches: rows });
    }
    if (action === 'batchGet') return out(200, (await os.get('batches/' + String(q.id || '').replace(/[^a-z0-9]/gi, ''))) || { error: 'not found' });
    if (action === 'batchDelete') {
      const id = String((body || {}).id || '').replace(/[^a-z0-9]/gi, ''); if (!id) return out(200, { ok: true, entries: 0 });
      // the entries made from the batch go with it (only ones that still belong to this batch)
      const bt = await os.get('batches/' + id); let n = 0;
      for (const h of (bt && bt.houses) || []) {
        const eid = String(h.entryId || '').replace(/[^a-z0-9]/gi, ''); if (!eid) continue;
        const e = await os.get('entries/' + eid); if (!e || !e.batch || e.batch.id !== id) continue;
        await os.del('entries/' + eid); if (e._ix) await os.del(e._ix).catch(() => {}); await D.delAll(os, eid).catch(() => {}); n++;
      }
      await os.del('batches/' + id);
      await A.log(st, who, 'delete', { batch: id, name: (bt && bt.name) || null, entries: n });
      return out(200, { ok: true, entries: n });
    }
    if (action === 'batchXml') {
      const b = await os.get('batches/' + String((body || {}).id || '').replace(/[^a-z0-9]/gi, '')); if (!b) return out(404, { error: 'Batch not found' });
      const want = new Set((body.keys || []).map(String)), files = [], ts = T.isTrial(who) ? await T.status(st, who) : null;
      for (const h of b.houses || []) {
        if (!h.entryId || (want.size && !want.has(h.key))) continue;
        const e = await os.get('entries/' + h.entryId); if (!e || !e.draft) continue;
        const p = gl.prepare(e.draft);
        // a trial: only entries with every stop cleared, and up to 10 per batch (the ones the broker ticked)
        if (ts && p.ready && !p.stops) { const m = await T.mayExport(st, who, { ...e, batch: { id: b.id, key: h.key } }, ts);
          if (!m.ok) { files.push({ locked: true, key: h.key, bol: h.bol_reference, consignee: h.consignee, invoice: ((e.draft.invoice || {}).number) || '', ready: true, stops: 0, totalDue: p.assessment ? p.assessment.totalDue : null, xml: null }); continue; } }
        if (ts && p.ready && p.stops) { files.push({ key: h.key, bol: h.bol_reference, consignee: h.consignee, invoice: ((e.draft.invoice || {}).number) || '', ready: true, stops: p.stops, totalDue: null, xml: null }); continue; }
        if (p.ready && !p.stops) { keepSent(e, gl.snapshotOf(e.draft, p)); await putEntry(os, e); }
        files.push({ amended: !!(e.customs && e.customs.status === 'query'), key: h.key, bol: h.bol_reference, consignee: h.consignee, consigneeCode: gl.consigneeCodeOf(e.draft) || h.consignee_code || '', invoice: ((e.draft.invoice || {}).number) || '', ready: p.ready, stops: p.stops || 0, totalDue: p.assessment ? p.assessment.totalDue : null, xml: p.ready ? p.xml : null });
        if (p.ready) await A.log(st, who, 'export', { invoice: (((e.draft || {}).invoice) || {}).number || null, lines: ((e.draft.invoice || {}).lines || []).length, totalDue: p.assessment.totalDue, layout: 'asycuda', batch: b.id });
      }
      return out(200, { files, trial: ts ? await T.status(st, who) : null });
    }

    // A broker confirms a line, or Customs changes one: remembered for next time.
    if (action === 'decide') {
      const { description, code, source, note } = body;
      const answers = (body.answers || []).filter(a => a && a.q && a.a).slice(0, 8).map(a => ({ q: String(a.q).slice(0, 300), a: String(a.a).slice(0, 300) }));
      if (!gl.line(code)) return out(400, { error: 'Not an SVG tariff line: ' + code });
      const k = gl.memKey(description); const prev = await os.get(k);
      if (prev && prev.source === 'customs' && source !== 'customs') return out(200, { ok: true, kept: 'customs decision kept' });
      await os.set(k, { description, code, source: source === 'customs' ? 'customs' : 'broker', note: note || '', answers, at: new Date().toISOString(), history: [...((prev && prev.history) || []), prev ? { code: prev.code, source: prev.source, at: prev.at } : null].filter(Boolean).slice(-10) });
      return out(200, { ok: true });
    }
    // Remembered lines: list them, forget one.
    // Procedure codes: suggestions, the list, and remembering a broker's choice per importer
    if (action === 'procSuggest') {
      const imp = gl.importerKey(((body.draft || {}).invoice || {}).buyer?.name); let remembered = [];
      if (imp) { const m = await os.get(imp); if (m && m.code) remembered = [m]; }
      return out(200, L.localAction('procSuggest', { draft: body.draft || {}, remembered }));
    }
    if (action === 'procList') return out(200, L.localAction('procList', body, q));
    // Batch drop: which waybill each dropped document belongs to
    if (action === 'batchMatch') return out(200, L.localAction('batchMatch', body, q));
    // Savings check: the legal savings on this entry (with the importer's remembered procedure, if any)
    if (action === 'savings') {
      const draft = { ...(body.draft || {}) }; const imp = gl.importerKey(((draft.invoice || {}).buyer || {}).name);
      if (imp) { const m = await os.get(imp); if (m && m.code) draft._remembered = { code: m.code, ref: m.ref || '' }; }
      return out(200, L.localAction('savings', { draft }));
    }
    if (action === 'procRemember') {
      const imp = gl.importerKey(body.importer); if (!imp || !body.code) return out(400, { error: 'importer and code needed' });
      await os.set(imp, { code: String(body.code).slice(0, 12), ref: String(body.ref || '').slice(0, 80), importer: String(body.importer).slice(0, 120), at: new Date().toISOString() }); return out(200, { ok: true });
    }
    if (action === 'memList') {
      const keys = await os.list('memory/');
      const rows = (await Promise.all(keys.map(async k => ({ key: k, ...((await os.get(k)) || {}) })))).filter(r => r.code).sort((a, b) => String(b.at).localeCompare(String(a.at)));
      return out(200, { rows: rows.map(r => ({ key: r.key, description: r.description, code: r.code, desc: (gl.line(r.code) || {}).desc, source: r.source, at: r.at, note: r.note, answers: r.answers || [] })) });
    }
    if (action === 'forget') {
      const k = String(body.key || ''); if (!k.startsWith('memory/')) return out(400, { error: 'bad key' });
      await os.del(k); return out(200, { ok: true });
    }
    if (action === 'lane') {
      const e = await os.get('entries/' + body.id); if (!e) return out(404, { error: 'not found' });
      e.lane = body.lane || e.lane; e.status = body.status || e.status;
      if (body.change) {
        e.customsChanges = [...(e.customsChanges || []), { ...body.change, at: new Date().toISOString() }];
        const l = ((e.draft || {}).invoice || {}).lines?.[body.change.i];
        if (l && gl.line(body.change.code)) await os.set(gl.memKey(l.description), { description: l.description, code: body.change.code, source: 'customs', note: body.change.note || '', at: new Date().toISOString() });
      }
      e.updated = new Date().toISOString();
      await putEntry(os, e);
      return out(200, { ok: true });
    }
    if (action === 'stats') {
      const s = { entries: 0, lanes: {}, linesChanged: 0, lines: 0 };
      for (const r of await ixRows(os)) { s.entries++; if (r.lane) s.lanes[r.lane] = (s.lanes[r.lane] || 0) + 1; s.lines += r.lines; s.linesChanged += r.changes; }
      return out(200, s);
    }
    return out(400, { error: 'unknown action' });
  } catch (e) { return out(500, { error: e.message }); }
};
exports.runManifestJob = runManifestJob;
