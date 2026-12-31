// Green Lane quick actions: login, checks + duty + XML, saved entries, memory of decisions, tariff search, job results.
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const L = require('./greenlane-local');
const A = require('./greenlane-auth');
const T = require('./greenlane-trial');
const C = require('./greenlane-credits');
const AW = require('./greenlane-asycuda');
const D = require('./greenlane-docs');
const DB = require('./greenlane-db');
const P = require('./greenlane-packages');
const IATA = require('./greenlane-iata');
const M = require('./greenlane-miami');
const OUT = require('./greenlane-outstanding');
const KEYS = require('./greenlane-apikeys');

const H = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, x-gl-pass', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const out = (code, body) => ({ statusCode: code, headers: H, body: JSON.stringify(body) });

// Entries and batches go through the company's wrapped store (greenlane-db.js): Blobs, Postgres, or both, by the current mode.

// a no-entry waybill: waiting, paid (goods still on the shelf), collected but still owed, or done
const neStatus = ne => ne.paid && ne.collected ? 'ne-done' : ne.paid ? 'ne-paid' : ne.collected ? 'ne-owed' : 'ne-waiting';
const CLAIM_TTL = 30 * 60 * 1000;   // a broker's live claim on a waybill goes stale after 30 min, so an abandoned one frees up

// Shared-batch live locks. Each waybill's claim is its own key, written through the store's conditional
// primitives (compare-and-set), so two brokers clicking the same free waybill at the same instant can't both win.
const CKEY = (org, bid, key) => `claim/${String(org || '_')}/${String(bid).replace(/[^a-z0-9]/gi, '')}/${encodeURIComponent(String(key))}`;
const claimActive = c => !!c && Date.now() - Date.parse(c.at) < CLAIM_TTL;
// Take or refresh the lock on one waybill. Wins only if it's free, stale, or already ours; otherwise reports who holds it.
async function claimTake(st, org, bid, key, email) {
  const ck = CKEY(org, bid, key);
  for (let i = 0; i < 6; i++) {
    const { data, etag } = await st.getMeta(ck);
    if (claimActive(data) && data.by !== email) return { taken: true, by: data.by, at: data.at };
    const at = new Date().toISOString();
    const r = await st.setIf(ck, { by: email, at }, etag ? { etag } : {});   // {} => onlyIfNew
    if (r && r.modified) return { ok: true, claim: { by: email, at } };
    // someone wrote between our read and our write — look again
  }
  // contention never let us write: only call it ours if the record actually says so
  const { data } = await st.getMeta(ck);
  return (claimActive(data) && data.by === email) ? { ok: true, claim: data } : { taken: true, by: (data && data.by) || 'another broker', at: data && data.at };
}
// Free the lock when the broker finishes or steps away (only our own, or an already-stale one — never another's live claim).
async function claimFree(st, org, bid, key, email) {
  const { data } = await st.getMeta(CKEY(org, bid, key));
  if (data && (data.by === email || !claimActive(data))) await st.del(CKEY(org, bid, key)).catch(() => {});
}
// Attach each waybill's live claim (from its own key) to the batch's houses for display; stale ones read as free.
async function withClaims(st, org, b) {
  if (!b || !Array.isArray(b.houses)) return b;
  const keys = await st.list(`claim/${String(org || '_')}/${String(b.id).replace(/[^a-z0-9]/gi, '')}/`);
  const m = new Map();
  for (const k of keys) { const c = await st.get(k); if (claimActive(c)) m.set(decodeURIComponent(k.split('/').pop()), c); }
  for (const h of b.houses) { const c = m.get(String(h.key)); if (c) h.claim = c; else delete h.claim; }
  return b;
}
// Entry-open lock: an entry can only be open for work in one place at a time (any tab, device or broker). Keyed by a
// per-open id, so even two tabs of the same account collide. A short TTL + heartbeat frees it when a tab closes or
// crashes; a busy entry can be taken over. Lives in its own key (works for every plan, batch or not), server-decided.
// Releasing leaves a tombstone (released:true) instead of deleting, so whoever held the entry BEFORE a takeover can
// still tell that someone else had it since — their heartbeat says "lost" and their save is refused, rather than
// silently re-taking the entry and writing over the taker's work. Anyone may open a released entry fresh.
const OPEN_TTL = 2 * 60 * 1000;   // goes stale 2 min after the last heartbeat
const EKEY = (org, id) => `entrylock/${String(org || '_')}/${String(id).replace(/[^a-z0-9]/gi, '')}`;
const openActive = l => !!l && !l.released && Date.now() - Date.parse(l.at) < OPEN_TTL;   // someone has it open right now
async function entryAcquire(st, org, id, opid, email, steal) {   // win if free, released, stale, mine, or taking over; else report who holds it
  const k = EKEY(org, id);
  for (let i = 0; i < 6; i++) {
    const { data, etag } = await st.getMeta(k);
    if (!steal && openActive(data) && data.opid !== opid) return { busy: true, by: data.by, at: data.at };
    const r = await st.setIf(k, { opid, by: email, at: new Date().toISOString() }, etag ? { etag } : {});
    if (r && r.modified) return { ok: true };
  }
  const { data } = await st.getMeta(k);   // contention never let us write: only call it ours if the record says so
  return (data && data.opid === opid && !data.released) ? { ok: true } : { busy: true, by: (data && data.by) || null, at: data && data.at };
}
async function entryRefresh(st, org, id, opid, email) {   // heartbeat: keep my lock fresh, or learn someone else has had it
  const k = EKEY(org, id), { data, etag } = await st.getMeta(k);
  if (data && (data.opid !== opid || data.released)) return { lost: true, by: data.released ? null : data.by };   // taken over (even if since released)
  // mine (possibly stale after a sleep, untouched since) — or never written because the open failed: (re)write it
  const r = await st.setIf(k, { opid, by: email, at: new Date().toISOString() }, etag ? { etag } : {});
  return (r && r.modified) ? { ok: true } : { lost: true };
}
async function entryLetGo(st, org, id, opid) {   // release only my own lock, leaving a tombstone
  const k = EKEY(org, id), { data, etag } = await st.getMeta(k);
  if (data && data.opid === opid && !data.released) await st.setIf(k, { ...data, released: true, at: new Date().toISOString() }, etag ? { etag } : {}).catch(() => {});
}
async function saveEntry(os, st, who, e) {
  // Degroupage: one house waybill gets one entry. If this is a brand-new entry (no id from the page) for a batch
  // waybill that already has one — a second tab, or a double-submit, got there first — adopt that entry instead of
  // creating a duplicate, so a consolidated manifest can't split into two entries for the same house.
  if (!e.id && e.batch && e.batch.id && e.batch.key && e.kind !== 'noentry') {
    const b0 = await os.get('batches/' + String(e.batch.id).replace(/[^a-z0-9]/gi, ''));
    const h0 = b0 && (b0.houses || []).find(x => String(x.key) === String(e.batch.key) && x.entryId);
    if (h0) e.id = h0.entryId;
  }
  e.id = String(e.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6))).replace(/[^a-z0-9]/gi, '');
  e.updated = new Date().toISOString();
  // what was sent to ASYCUDA and any Customs query belong to the server: a save from the page never wipes them
  const old = await os.get('entries/' + e.id);
  e._ix = old ? old._ix : undefined;   // the list key is the server's, never the page's
  if (old) { e.created = e.created || old.created; for (const k of ['sent', 'customs']) if (old[k] !== undefined) e[k] = old[k]; }
  if (old && old.kind === 'noentry') { for (const k of ['kind', 'ne', 'wasStatus', 'lane', 'status']) e[k] = old[k]; }   // stays "no entry" until the batch says otherwise
  e.ticket = C.isPayg(who) ? await C.bind(st, who, e.ticket, e.id, old && old.ticket) : (old && old.ticket) || undefined;   // the credit that started it
  e.created = e.created || e.updated;
  if (e.customs && e.customs.status === 'query') e.batchStatus = 'query';   // stays flagged on the batch until resolved
  else if (e.customs && e.customs.status === 'resolved' && ['ready', 'downloaded'].includes(e.batchStatus)) e.batchStatus = e.customs.how;   // and shows how it was resolved
  await os.putEntry(e);
  await rememberRates(os, who, e.draft).catch(() => {});
  await A.log(st, who, 'save', { entry: e.id, invoice: (((e.draft || {}).invoice) || {}).number || null, ...(e.offlineSavedAt ? { offline: true } : {}) });
  if (e.batch && e.batch.id && e.batch.key && e.kind !== 'noentry') {
    const b = await os.get('batches/' + e.batch.id);
    const h = b && (b.houses || []).find(x => x.key === e.batch.key);
    if (h) { Object.assign(h, { entryId: e.id, status: ['ready', 'stops', 'draft', 'invoice', 'waiting', 'query', 'amended', 'relodged'].includes(e.batchStatus) ? e.batchStatus : 'draft', totalDue: e.totalDue ?? null, invoice: (((e.draft || {}).invoice) || {}).number || null, updated: e.updated });
      b.updated = e.updated; await os.set('batches/' + b.id, b);
      // keep this broker's live lock fresh while they work; a finished waybill frees up for the team.
      // claimTake refreshes our own (or an unheld/stale) lock and never seizes another broker's live one.
      if (['ready', 'downloaded', 'amended', 'relodged'].includes(h.status)) await claimFree(st, who.org, b.id, h.key, who.email);
      else await claimTake(st, who.org, b.id, h.key, who.email).catch(() => {}); }
  }
  return e;
}

// Invoices already on this company's other entries (from the Entries list keys), for "already on another entry"
async function dupesFor(os, org, draft, entryId) {
  const inv = draft.invoice || {}, nums = [...(inv.parts || []).map(p => p.number), inv.number].filter(Boolean).flatMap(n => String(n).split(' / ')).map(n => n.replace(/[^A-Za-z0-9]/g, '').toUpperCase()).filter(n => n.length >= 3);
  if (!nums.length) return [];
  return os.dupes(nums, entryId);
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
    // Barrel register: anyone can register a package (create only, capped per connection per day). No sign-in.
    if (action === 'pkgRegister') {
      if (event.httpMethod !== 'POST') return out(405, { error: 'POST only' });
      const sql = DB.sql(); if (!sql) return out(503, { error: 'The barrel register isn\'t open yet.' });
      const ip = String((event.headers || {})['x-nf-client-connection-ip'] || (event.headers || {})['x-forwarded-for'] || '').split(',')[0].trim();
      const r = await P.register(sql, gl.store(getStore), JSON.parse(event.body || '{}'), ip);
      return out(r.status, r);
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
    if (!who || who.ended) return out(401, who && who.ended === 'elsewhere'
      ? { error: 'You\'ve been signed out because this account signed in on another device.', ended: 'elsewhere' }
      : { error: 'Wrong password, or your session has ended — sign in again' });
    const os = DB.wrap(A.scoped(st, who.org), who.org, st);   // this company's own entries, memory and choices
    const meter = gl.meterHere(); if (meter) Object.assign(meter, { st, org: who.org, action });
    if (action === 'login') return out(200, { ok: true, tariffLines: Object.keys(gl.tariff()).length, who, trial: await T.status(st, who) });
    if (action === 'signout') { await A.signOut(st, event); return out(200, { ok: true }); }
    if (action === 'password') { const b = JSON.parse(event.body || '{}'); const r = await A.changePassword(st, who, b.old, b.new); return out(r.error ? 400 : 200, r); }
    // A temporary password must be replaced before anything else works.
    if (who.mustChange) return out(403, { error: 'Choose your own password first', mustChange: true });
    // House air waybills (IATA XFZB) straight to an ASYCUDA IATA web service, once Customs gives the address and login.
    // Until then iataStatus says it is not set up and the page offers the files for download only.
    if (action === 'iataStatus') { const c = IATA.config(); return out(200, { setUp: !!(c && !c.error), mode: c && !c.error ? c.mode : null, problem: c && c.error ? c.error : null }); }
    if (action === 'iataSend') {
      const b = JSON.parse(event.body || '{}'), files = Array.isArray(b.files) ? b.files.slice(0, 5) : [];
      if (!files.length) return out(400, { error: 'No house waybills to send' });
      const results = [];
      for (const f of files) {
        const xml = String(f.xml || '');
        if (!/^<\?xml[^>]*>\s*<rsm:HouseWaybill[\s>]/.test(xml) || xml.length > 200000) { results.push({ hawb: f.hawb, error: 'Not a house air waybill file' }); continue; }
        const r = await IATA.send(xml, { airline: b.airline });
        results.push({ hawb: f.hawb, ...r, raw: undefined });
        if (r.notSetUp || /login|reach Customs/.test(r.error || '')) break;   // the same answer for the rest: stop
      }
      await A.log(st, who, 'iataSend', { count: results.length, accepted: results.filter(r => r.accepted).length, rejected: results.filter(r => r.rejected).length });
      return out(200, { results });
    }
    // Barrel register for signed-in users: shippers check and seal, Customs looks up and flags, agencies match
    if (action.startsWith('pkg')) {
      const sql = DB.sql(); if (!sql) return out(503, { error: 'The barrel register isn\'t open yet.' });
      const b = event.body ? JSON.parse(event.body || '{}') : {};
      const r = action === 'pkgGet' ? await P.get(sql, who, q.ref || b.ref) : action === 'pkgSeal' ? await P.seal(sql, who, b)
        : action === 'pkgList' ? await P.list(sql, who, q) : action === 'pkgFlag' ? await P.flag(sql, who, b)
        : action === 'pkgSailingSave' ? await P.sailingSave(sql, who, b) : action === 'pkgSailing' ? await P.sailingGet(sql, who, q.id)
        : action === 'pkgSailingXml' ? await P.sailingXml(sql, who, q.id) : action === 'pkgSailings' ? await P.sailingList(sql, who)
        : action === 'pkgMatch' ? await P.match(sql, who, b.houses) : action === 'pkgAttach' ? await P.attach(sql, who, b)
        : action === 'pkgPhoto' ? await (async () => { const g = await P.get(sql, who, q.ref); if (!g.ok) return g; return { status: 200, ok: true, photo: (await st.get('pkgphoto/' + g.package.id)) || null }; })()
        : { status: 404, error: 'Unknown action' };
      return out(r.status, r);
    }
    // Shipper and Customs accounts use the barrel register only (plus managing their own staff)
    if (['shipper', 'customs'].includes(who.plan) && !action.startsWith('admin')) return out(403, { error: 'This account is for the barrel register' });
    // Batch processing is part of the Enterprise plans (and the trial's 2 batches)
    if (['outstanding', 'houseClose', 'batchSave', 'batchList', 'batchGet', 'batchDelete', 'batchXml', 'batchMatch', 'manifestPage', 'manifestPageGet', 'noEntry', 'noEntryMark', 'batchMode', 'batchBrokers', 'batchAssignSet', 'batchClaim', 'batchPull', 'batchRelease'].includes(action) && !A.batchAllowed(who))
      return out(403, { error: 'Batch processing is part of the Enterprise plans. Schedule a consultation to add it.', enterprise: true });
    // Cargo intake: the forwarder's package register at the origin warehouse (part of batch processing)
    if (action.startsWith('miami')) {
      if (!A.batchAllowed(who)) return out(403, { error: 'Cargo intake is part of the Enterprise plans. Schedule a consultation to add it.', enterprise: true });
      let b = {}; try { b = event.body ? JSON.parse(event.body) : {}; } catch (e) { return out(400, { error: 'bad request' }); }
      const r = action === 'miamiReceive' ? await M.receive(st, who, b) : action === 'miamiUpdate' ? await M.update(st, who, b)
        : action === 'miamiGet' ? await M.get(st, who, q.id) : action === 'miamiPhoto' ? await M.photo(st, who, q.id)
        : action === 'miamiPrealert' ? await M.prealert(st, who, b) : action === 'miamiSearch' ? await M.search(st, who, q)
        : action === 'miamiBook' ? await M.book(st, who, b) : action === 'miamiLinked' ? await M.linked(st, who, b)
        : action === 'miamiBookings' ? await M.bookings(st, who) : action === 'miamiBooking' ? await M.booking(st, who, q.id, os) : action === 'miamiBookingSet' ? await M.bookingSet(st, who, b)
        : action === 'miamiRules' ? { ok: true, rules: await M.rulesGet(st, who) } : action === 'miamiRulesSet' ? await M.rulesSet(st, who, b)
        : { status: 404, error: 'Unknown action' };
      if (r.ok && ['miamiReceive', 'miamiBook', 'miamiPrealert'].includes(action)) await A.log(st, who, action, { item: r.pkg ? r.pkg.id : r.prealert ? r.prealert.id : (r.houses || []).length + ' houses' }).catch(() => {});
      return out(r.status || 200, r);
    }
    // Administration and the monitor (owner: everything; company admin: their own company)
    if (action.startsWith('admin')) {
      if (!['owner', 'admin'].includes(who.role)) return out(403, { error: 'Admins only' });
      const b = JSON.parse(event.body || '{}'); let r;
      if (action === 'adminOrgs') r = { orgs: who.role === 'owner' ? await A.listOrgs(st) : [{ id: who.org, name: who.orgName }] };
      else if (action === 'adminOrgCreate') r = await A.createOrg(st, who, b);
      else if (action === 'adminOrgUpdate') r = await A.updateOrg(st, who, b);
      else if (action === 'adminUsers') r = { users: await A.listUsers(st, who, q.org) };
      else if (action === 'adminCustomsCodes') r = await A.getCustomsCodes(st, who, q.org);
      else if (action === 'adminCustomsCodesSet') { r = await A.setCustomsCodes(st, who, b.org, b.codes); if (!r.error) await A.log(st, who, 'admin', { what: 'OrgUpdate', target: r.org, customs: true }); }
      else if (action === 'adminUserCreate') r = await A.createUser(st, who, b);
      else if (action === 'adminUserUpdate') r = await A.updateUser(st, who, b);
      else if (action === 'adminUserDelete') r = await A.deleteUser(st, who, b);
      else if (action === 'adminOrgDelete') r = await A.deleteOrg(st, who, b);
      else if (action === 'adminMonitor') r = await A.monitor(st, who, q.month);
      // Entry API connection keys: the key itself is in the answer once and never again
      else if (['adminApiKeys', 'adminApiKeyCreate', 'adminApiKeyRevoke'].includes(action)) {
        const k = action === 'adminApiKeys' ? await KEYS.list(st, who, q.org) : action === 'adminApiKeyCreate' ? await KEYS.create(st, who, b) : await KEYS.revoke(st, who, b);
        const { status, ...rest } = k;
        if (k.ok && action !== 'adminApiKeys') await A.log(st, who, 'admin', { what: action === 'adminApiKeyCreate' ? 'ApiKeyCreate' : 'ApiKeyRevoke', target: k.org, key: k.id }).catch(() => {});
        return out(status || 200, rest);
      }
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
      // the entries database (Postgres): where entries are read and written, copying them across, and checking both sides agree (owner only)
      else if (['adminDb', 'adminDbMode', 'adminDbBackfill', 'adminDbParity'].includes(action)) {
        if (who.role !== 'owner') return out(403, { error: 'Owner only' });
        if (action === 'adminDb') r = await DB.status(st);
        else if (action === 'adminDbMode') { r = await DB.setMode(st, who, b.mode); if (!r.error) await A.log(st, who, 'dbmode', { mode: b.mode }); }
        else if (action === 'adminDbBackfill') r = await DB.backfill(A, st, b.cursor || {});
        else r = await DB.parity(A, st);
        if (r.error) return out(400, r);
      }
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
        r = { priceXCD: C.PRICE_XCD, stripe: !!C.stripe(), stripeMode: (C.stripe() || {}).mode || null, companies: await Promise.all(orgs.map(async o => ({ id: o.id, name: o.name, ...(await C.balance(st, o.id)), history: await C.history(st, o.id, 8) }))) };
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
    // Stripe Checkout: start a hosted payment, then confirm it on return (a webhook is the safety net)
    if (action === 'createCheckout') {
      const origin = `${(event.headers && (event.headers['x-forwarded-proto'] || 'https'))}://${event.headers.host}`;
      const r = await C.checkout(st, who, { qty: (body || {}).qty, origin });
      const { status, ...rest } = r; return out(status, rest);
    }
    if (action === 'confirmCheckout') {
      const r = await C.confirmCheckout(st, who, (body || {}).session);
      if (r.ok && !r.alreadyCredited) await A.log(st, who, 'credits', { added: r.added, usd: r.chargedUSD, via: 'stripe' });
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
    if (action === 'save') {
      // the editor sends its open-id with a save; if the entry's open-lock has since moved to another place (a takeover),
      // refuse so the two can't clobber each other. Saves without an open-id (batch-grid edits) are left to the claim lock.
      const e0 = body.entry || {}, reqOp = String((body || {}).opid || '');
      // work out which entry this save will really write: a fresh save for a waybill that already has its entry
      // adopts that entry (degroupage) — so the open-lock check must look at THAT entry, not at "new"
      let id0 = e0.id ? String(e0.id).replace(/[^a-z0-9]/gi, '') : '', adopted = false;
      if (!id0 && e0.batch && e0.batch.id && e0.batch.key && e0.kind !== 'noentry') {
        const b0 = await os.get('batches/' + String(e0.batch.id).replace(/[^a-z0-9]/gi, ''));
        const h0 = b0 && (b0.houses || []).find(x => String(x.key) === String(e0.batch.key) && x.entryId);
        if (h0) { id0 = String(h0.entryId).replace(/[^a-z0-9]/gi, ''); adopted = true; }
      }
      if (id0 && (reqOp || adopted)) {
        let lk = null; try { lk = (await st.getMeta(EKEY(who.org, id0))).data; } catch (err) { lk = null; }   // a lock-store hiccup never blocks a save
        // editor save: refuse if anyone else has had the entry since this editor opened it (open, idle, or released);
        // adopting save: refuse only if someone has it open right now
        const foreign = adopted ? (openActive(lk) && lk.opid !== reqOp) : (lk && lk.opid !== reqOp);
        if (foreign) return out(409, { error: `This entry was opened elsewhere${lk.by ? ' by ' + lk.by : ''}; reopen it from Entries to make changes.`, busy: true, by: lk.by || null });
      }
      const e = await saveEntry(os, st, who, adopted ? { ...e0, id: id0 } : e0); return out(200, { ok: true, id: e.id });
    }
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
    if (action === 'list') return out(200, await os.listEntries(q));
    if (action === 'get') return out(200, (await os.get('entries/' + q.id)) || { error: 'not found' });
    // entry-open lock: only one live place may have an entry open for work at a time
    if (['entryOpen', 'entryTakeover', 'entryPing', 'entryRelease'].includes(action)) {
      const id = String((body || {}).entryId || '').replace(/[^a-z0-9]/gi, ''), opid = String((body || {}).opid || '');
      if (!id || !opid) return out(400, { error: 'bad request' });
      if (action === 'entryRelease') { await entryLetGo(st, who.org, id, opid); return out(200, { ok: true }); }
      if (action === 'entryPing') return out(200, await entryRefresh(st, who.org, id, opid, who.email));
      return out(200, await entryAcquire(st, who.org, id, opid, who.email, action === 'entryTakeover'));
    }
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
        keepSent(e, gl.snapshotOf(body.draft || e.draft, p)); await os.putEntry(e);
        if (!(e.customs && e.customs.status === 'query')) await setBatchRow(os, e, 'downloaded');
        return out(200, info());
      }
      if (action === 'customsQuery') {
        const reason = String(body.reason || '').trim().slice(0, 500); if (!reason) return out(400, { error: 'Say what Customs queried' });
        const h = [...((e.customs || {}).history || []), { at: now, what: 'query', reason, ref: String(body.ref || '').slice(0, 60) || undefined }];
        e.customs = { status: 'query', reason, ref: String(body.ref || '').slice(0, 60) || null, at: now, history: h }; await os.putEntry(e);
        await setBatchRow(os, e, 'query'); await A.log(st, who, 'customsquery', { entry: e.id, invoice: (((e.draft || {}).invoice) || {}).number || null });
        return out(200, info());
      }
      if (action === 'customsResolve') {
        const how = ['amended', 'relodged'].includes(body.how) ? body.how : null; if (!how) return out(400, { error: 'Amended in ASYCUDA, or cancelled and re-lodged?' });
        if (!e.customs || e.customs.status !== 'query') return out(400, { error: 'There is no open Customs query on this entry' });
        const p = gl.prepare(e.draft); if (p.ready) { keepSent(e, gl.snapshotOf(e.draft, p)); e.sent[e.sent.length - 1].resolution = how; }
        e.customs = { ...e.customs, status: 'resolved', how, resolvedAt: now, note: String(body.note || '').slice(0, 300) || null, history: [...(e.customs.history || []), { at: now, what: how, note: String(body.note || '').slice(0, 300) || undefined }] };
        await os.putEntry(e); await setBatchRow(os, e, how); await A.log(st, who, 'customsresolve', { entry: e.id, how });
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
        if (h) { delete h.entryId; delete h.totalDue; delete h.invoice; delete h.lane; delete h.ne; h.status = 'waiting'; bt.updated = new Date().toISOString(); await os.set('batches/' + bt.id, bt); } }
      await os.del('entries/' + id); if (e._ix) await os.del(e._ix).catch(() => {});
      await st.del(EKEY(who.org, id)).catch(() => {});   // drop any open-lock for it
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
        .map(h => { const o = keep.get(h.key); return o && ['query', 'amended', 'relodged'].includes(o.status) && o.entryId === h.entryId && !['query', 'amended', 'relodged'].includes(h.status) ? { ...h, status: o.status } : h; })
        // "no entry" and its Paid / Collected ticks are set on the server only (noEntry, noEntryMark): a stale page copy can't undo them
        .map(h => { const o = keep.get(h.key); if (!(o && o.lane === 'noentry') && h.lane !== 'noentry') return h;
          const { lane, ne, ...rest } = h; return o && o.lane === 'noentry' ? { ...rest, lane: 'noentry', ne: o.ne, entryId: o.entryId, status: o.status, totalDue: o.totalDue } : rest; })
        // who a waybill is assigned to is set on the server only (batchAssignSet); the live lock lives in its own key, never in the batch json — a stale page copy carries neither back
        .map(h => { const o = keep.get(h.key); const { assignee, claim, ...rest } = h; return (o && o.assignee) ? { ...rest, assignee: o.assignee } : rest; })
        // unclaimed and handed-over marks are set on the server only (houseClose): a stale page copy can't add or clear them
        .map(h => { const o = keep.get(h.key); const { closed, ...rest } = h; return o && o.closed ? { ...rest, closed: o.closed } : rest; });
      b.updated = new Date().toISOString(); b.created = (old && old.created) || b.created || b.updated; b.by = b.by || who.email;
      await os.set('batches/' + b.id, b); if (!old) await T.afterBatchSave(st, who, b.id);
      return out(200, { ok: true, id: b.id, batch: await withClaims(st, who.org, b) });
    }
    // the Outstanding list: every house waybill not yet closed, across every batch
    if (action === 'outstanding') return out(200, { ok: true, ...OUT.outstanding(await os.batchesAll()) });
    // mark a house waybill unclaimed or handed over, or reopen it (admin or owner)
    if (action === 'houseClose') {
      if (!['owner', 'admin'].includes(who.role)) return out(403, { error: 'Only an admin can mark a waybill unclaimed or handed over' });
      const id = String(body.batchId || '').replace(/[^a-z0-9]/gi, ''), b = id && await os.get('batches/' + id); if (!b) return out(404, { error: 'No such batch' });
      const r = OUT.closeHouse(b, body.key, String(body.how || ''), body.note, who.email); if (r.error) return out(r.status || 400, r);
      b.updated = new Date().toISOString(); await os.set('batches/' + b.id, b);
      await A.log(st, who, 'houseClose', { item: `${r.house.bol_reference} ${body.how}` }).catch(() => {});
      return out(200, { ok: true, house: r.house, state: OUT.batchState(b) });
    }
    if (action === 'batchList') {
      const rows = [];
      for (const b of await os.batchesAll()) {
        const H = b.houses || []; rows.push({ id: b.id, name: b.name, manifestRef: b.manifestRef, flight: b.flight, updated: b.updated, houses: H.length, ready: H.filter(h => ['ready', 'downloaded', 'amended', 'relodged'].includes(h.status)).length, started: H.filter(h => h.entryId && h.lane !== 'noentry').length, noEntry: H.filter(h => h.lane === 'noentry').length, ...OUT.batchState(b) }); }
      rows.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
      return out(200, { batches: rows });
    }
    // Waybills that don't need their own entry (the company's own routing). Each is kept as a record beside the entries,
    // lane "noentry": no declaration, no credit, its own count. It's complete when both Paid and Collected are ticked
    // (goods can be paid for and still on the shelf, or collected and still owed).
    if (action === 'noEntry') {
      const id = String(body.batchId || '').replace(/[^a-z0-9]/gi, ''), on = body.on !== false, keys = new Set((body.keys || []).map(String));
      const b = id && await os.get('batches/' + id); if (!b) return out(404, { error: 'Save the batch first' });
      const r = { changed: 0, kept: 0 }, now = new Date().toISOString();
      for (const h of b.houses || []) {
        if (!keys.has(String(h.key))) continue;
        const eid = String(h.entryId || '').replace(/[^a-z0-9]/gi, ''), e = eid ? await os.get('entries/' + eid) : null;
        if (on) {
          if (h.lane === 'noentry') continue;
          if (e && (e.sent || ['downloaded', 'amended', 'relodged', 'query'].includes(h.status))) { r.kept++; continue; }   // already gone to ASYCUDA
          const rec = e || { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), created: now };
          Object.assign(rec, { kind: 'noentry', lane: 'noentry', wasStatus: e ? e.status : undefined, ne: rec.ne || {}, status: neStatus(rec.ne || {}), updated: now,
            batch: { id: b.id, key: h.key, name: b.name, bol: h.bol_reference, consignee: h.consignee }, by: rec.by || who.email });
          await os.putEntry(rec);
          Object.assign(h, { lane: 'noentry', entryId: rec.id, ne: rec.ne, status: rec.status }); r.changed++;
        } else {
          if (h.lane !== 'noentry') continue;
          if (e && e.ne && (e.ne.paid || e.ne.collected)) { r.kept++; continue; }   // money or goods have moved: clear the ticks first
          if (e && e.draft && (e.draft.items || []).length) {      // it had an invoice read: back to an ordinary entry
            delete e.kind; delete e.ne; e.lane = null; e.status = e.wasStatus || 'draft'; delete e.wasStatus; e.updated = now; await os.putEntry(e);
            Object.assign(h, { status: 'draft' });
          } else { if (e) { await os.del('entries/' + e.id); if (e._ix) await os.del(e._ix).catch(() => {}); } h.entryId = undefined; h.status = 'waiting'; }
          delete h.lane; delete h.ne; r.changed++;
        }
      }
      b.updated = now; await os.set('batches/' + b.id, b);
      await A.log(st, who, 'noEntry', { batch: b.id, on, n: r.changed });
      return out(200, { ok: true, ...r, batch: await withClaims(st, who.org, b) });
    }
    if (action === 'noEntryMark') {
      const e = await os.get('entries/' + String(body.id || '').replace(/[^a-z0-9]/gi, ''));
      if (!e || e.kind !== 'noentry') return out(404, { error: 'Not a no-entry waybill' });
      const now = new Date().toISOString(), ne = e.ne || {};
      const amt = body.paid ? Number(String(body.paid.amount ?? '').trim() === '' ? NaN : body.paid.amount) : 0;
      if (body.paid && !(Number.isFinite(amt) && amt >= 0 && amt < 1e8)) return out(400, { error: 'Enter the amount paid' });
      if ('paid' in body) ne.paid = body.paid ? { amount: Math.round(amt * 100) / 100, method: String(body.paid.method || '').slice(0, 30), receipt: String(body.paid.receipt || '').slice(0, 40), by: who.email, at: now } : undefined;
      if ('collected' in body) ne.collected = body.collected ? { name: String(body.collected.name || '').slice(0, 80), by: who.email, at: now } : undefined;
      // the customer's phone (for "ready to collect"), when they were told, and what Customs assessed at examination
      if ('phone' in body) ne.phone = String(body.phone || '').replace(/[^\d+ ()-]/g, '').slice(0, 24) || undefined;
      if ('notified' in body) ne.notified = body.notified ? { via: String(body.notified.via || 'whatsapp').slice(0, 20), by: who.email, at: now } : undefined;
      if ('customs' in body) {
        const c = body.customs;
        if (!c) ne.customs = undefined;
        else {
          const a = String(c.assessed ?? '').trim() === '' ? null : Number(c.assessed);
          if (a !== null && !(Number.isFinite(a) && a >= 0 && a < 1e8)) return out(400, { error: 'Enter the amount Customs assessed' });
          const conc = ['C05', 'C06', 'C07', 'C10'].includes(String(c.concession || '').toUpperCase()) ? String(c.concession).toUpperCase() : null;
          ne.customs = { assessed: a === null ? null : Math.round(a * 100) / 100, concession: conc, bos: String(c.bos || '').slice(0, 40) || null, by: who.email, at: now };
        }
      }
      e.ne = JSON.parse(JSON.stringify(ne)); e.status = neStatus(e.ne); e.updated = now; await os.putEntry(e);
      let batch = null;
      if (e.batch && e.batch.id) { const b = await os.get('batches/' + e.batch.id), h = b && (b.houses || []).find(x => x.key === e.batch.key);
        if (h) { Object.assign(h, { ne: e.ne, status: e.status }); b.updated = now; await os.set('batches/' + b.id, b); batch = b; } }
      await A.log(st, who, 'noEntryMark', { entry: e.id, paid: !!e.ne.paid, collected: !!e.ne.collected });
      return out(200, { ok: true, ne: e.ne, status: e.status, batch: batch ? await withClaims(st, who.org, batch) : null });
    }
    if (action === 'batchGet') { const b = await os.get('batches/' + String(q.id || '').replace(/[^a-z0-9]/gi, '')); return out(200, b ? await withClaims(st, who.org, b) : { error: 'not found' }); }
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
      for (const ck of await st.list(`claim/${String(who.org || '_')}/${id}/`)) await st.del(ck).catch(() => {});   // drop the batch's live locks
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
        if (p.ready && !p.stops) { keepSent(e, gl.snapshotOf(e.draft, p)); await os.putEntry(e); }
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

    // ---- Shared batch work: a team of brokers works one batch together, no two on the same customer.
    // How the work is shared is a company setting (lead / queue / both), overridable per batch. Assignment (who
    // owns a waybill) and the live claim (who's in it now) are the server's, so a stale page can't move them.
    if (action === 'batchMode') { const r = await A.setCompanyBatchMode(st, who, (body || {}).mode); return out(r.error ? 403 : 200, r); }
    if (action === 'batchBrokers') return out(200, { brokers: await A.brokersOf(st, who), you: who.email, lead: ['owner', 'admin'].includes(who.role) });
    if (['batchAssignSet', 'batchClaim', 'batchPull', 'batchRelease'].includes(action)) {
      const id = String((body || {}).batchId || '').replace(/[^a-z0-9]/gi, '');
      const b = id && await os.get('batches/' + id); if (!b) return out(404, { error: 'Save the batch first' });
      const mode = b.assignMode && A.BATCH_MODES.includes(b.assignMode) ? b.assignMode : (who.batchAssign || 'queue');   // per-batch override, else the company setting
      const house = k => (b.houses || []).find(h => String(h.key) === String(k));
      const mine = h => (mode === 'lead' ? h.assignee === who.email : mode === 'both' ? (h.assignee ? h.assignee === who.email : true) : true);  // which waybills this broker may work
      const done = h => ['ready', 'downloaded', 'amended', 'relodged'].includes(h.status);

      if (action === 'batchAssignSet') {   // the lead hands ticked waybills to a broker (or clears them)
        if (!['owner', 'admin'].includes(who.role)) return out(403, { error: 'Only a lead (admin) can assign waybills' });
        const to = (body.assignee || '').trim().toLowerCase();
        if (to && !(await A.brokersOf(st, who)).some(x => x.email === to)) return out(400, { error: 'That broker isn\'t in your company' });
        const keys = new Set(((body.keys) || []).map(String)); let n = 0;
        for (const h of b.houses || []) { if (!keys.has(String(h.key))) continue; if (to) h.assignee = to; else delete h.assignee; n++; }
        b.updated = new Date().toISOString(); await os.set('batches/' + b.id, b);
        await A.log(st, who, 'batchAssign', { batch: b.id, to: to || '(cleared)', n });
        return out(200, { ok: true, assigned: n, batch: await withClaims(st, who.org, b) });
      }
      if (action === 'batchClaim') {   // take the live lock on one waybill (when opening its entry) — atomic, so a simultaneous click can't double-book
        const h = house(body.key); if (!h) return out(404, { error: 'No such waybill' });
        const held = (await st.getMeta(CKEY(who.org, b.id, h.key))).data;   // peek: if someone else holds it, say so before the assignment check
        if (claimActive(held) && held.by !== who.email) return out(409, { taken: true, by: held.by, at: held.at, error: `${held.by} is working this waybill.` });
        if (!mine(h)) return out(403, { error: mode === 'lead' ? 'This waybill is assigned to someone else.' : 'This waybill belongs to another broker.' });
        const r = await claimTake(st, who.org, b.id, h.key, who.email);
        if (r.taken) return out(409, { taken: true, by: r.by, at: r.at, error: `${r.by} is working this waybill.` });
        return out(200, { ok: true, batch: await withClaims(st, who.org, b) });
      }
      if (action === 'batchPull') {   // queue: take the next waybill that's free and mine to work — each claim is atomic, so two pulls grab different waybills
        const cands = (b.houses || []).filter(h => !done(h) && mine(h) && h.status !== 'noentry' && h.lane !== 'noentry');
        for (const h of cands) {
          if (claimActive((await st.getMeta(CKEY(who.org, b.id, h.key))).data)) continue;   // already being worked (by anyone, me included) — find a fresh one
          const r = await claimTake(st, who.org, b.id, h.key, who.email);
          if (r.ok) return out(200, { ok: true, key: h.key, batch: await withClaims(st, who.org, b) });
        }
        return out(200, { ok: true, none: true, batch: await withClaims(st, who.org, b) });
      }
      if (action === 'batchRelease') {   // let a waybill go (only your own claim)
        const h = house(body.key); if (h) await claimFree(st, who.org, b.id, h.key, who.email);
        return out(200, { ok: true, batch: await withClaims(st, who.org, b) });
      }
    }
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
      await os.putEntry(e);
      return out(200, { ok: true });
    }
    if (action === 'stats') {
      return out(200, await os.stats());
    }
    return out(400, { error: 'unknown action' });
  } catch (e) { return out(500, { error: e.message }); }
};
exports.runManifestJob = runManifestJob;
