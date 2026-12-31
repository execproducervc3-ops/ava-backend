// Green Lane Entry API (v1): the door outside systems use. See the "Green Lane Entry API contract" doc.
//   POST /entry/v1/manifests                     a House Manifest v1 -> creates or updates the company's batch   (send)
//   GET  /entry/v1/manifests/{id}                that manifest as Entry holds it, each waybill with its stage    (read)
//   GET  /entry/v1/manifests?since=YYYY-MM-DD    manifests received since a date, newest first                   (read)
//   GET  /entry/v1/waybills/{waybill}            one house waybill: stage, what is owed, whether paid, collected (read)
//   POST /entry/v1/waybills/{waybill}/collected  handed to the customer at the counter                           (collect)
//   GET  /entry/v1/status?since={seq}            every Waybill Status after seq, oldest first                    (read)
//   POST /entry/v1/webhooks  GET /entry/v1/webhooks  DELETE /entry/v1/webhooks/{id}   push addresses             (read)
// Every call carries a connection key made in the Monitor (greenlane-apikeys.js): "Authorization: Bearer gl_live_...".
// The key decides the company; nothing in the message can point at another company's data.
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const A = require('./greenlane-auth');
const T = require('./greenlane-trial');
const DB = require('./greenlane-db');
const KEYS = require('./greenlane-apikeys');
const STATUS = require('./greenlane-status');
const HOOKS = require('./greenlane-hooks');

const H = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-GL-Key', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS' };
const out = (code, body) => ({ statusCode: code, headers: H, body: JSON.stringify(body) });
const MAX_BODY = 4 * 1024 * 1024, MAX_HOUSES = 5000;
const SITE = 'https://askvincy.com';

// ---------- House Manifest v1: check and turn into a batch ----------
const str = (v, n) => (v === undefined || v === null ? '' : String(v)).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const up = (v, n) => str(v, n).toUpperCase();
const hkey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const LOCODE = /^[A-Z]{2}[A-Z0-9]{3}$/;

function validate(m) {
  const problems = [], warnings = [];
  const bad = (path, message) => problems.push({ path, message });
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { problems: [{ path: '', message: 'The body must be a JSON object' }], warnings };
  if (m.format !== 'house-manifest') bad('format', 'Must be "house-manifest"');
  if (m.version !== 1) bad('version', m.version > 1 ? `Version ${m.version} isn't supported yet; send version 1` : 'Must be 1');
  const id = str(m.id, 80); if (!id) bad('id', 'Your own ID for this shipment is required');
  const sentAt = str(m.sentAt, 40); if (!sentAt || isNaN(Date.parse(sentAt))) bad('sentAt', 'When it was sent, as a UTC time such as 2027-01-20T18:05:00Z');
  const mode = m.mode === 'air' || m.mode === 'sea' ? m.mode : (bad('mode', 'Must be "air" or "sea"'), null);
  const master = up(m.master, 40); if (!master) bad('master', 'The master air waybill or master bill of lading is required');
  const carrier = up(m.carrier, 10); if (mode === 'air' && !/^[A-Z0-9]{2}$/.test(carrier)) bad('carrier', "The airline's 2-character code is required for air");
  const voyage = up(m.voyage, 20); if (!voyage) bad('voyage', 'The flight or voyage is required');
  const date = str(m.date, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) bad('date', 'The departure date, as YYYY-MM-DD');
  const loading = up(m.loading, 10); if (!LOCODE.test(loading)) bad('loading', 'The place of loading as a 5-letter UN/LOCODE, such as USMIA');
  const office = up(m.office, 10); if (!LOCODE.test(office)) bad('office', 'The SVG Customs office as a 5-letter code, such as VCAIA');
  const mt = m.masterTotals && typeof m.masterTotals === 'object' ? { pieces: num(m.masterTotals.pieces), kg: num(m.masterTotals.kg) } : null;
  if (mt && ((mt.pieces !== null && !(Number.isInteger(mt.pieces) && mt.pieces >= 0)) || (mt.kg !== null && !(mt.kg >= 0)))) bad('masterTotals', 'pieces must be a whole number and kg a number');
  const H0 = Array.isArray(m.houses) ? m.houses : (bad('houses', 'The house waybills, as a list'), []);
  if (Array.isArray(m.houses) && !H0.length) bad('houses', 'At least one house waybill');
  if (H0.length > MAX_HOUSES) bad('houses', `At most ${MAX_HOUSES} house waybills in one manifest`);
  const seen = new Map(), houses = [];
  H0.slice(0, MAX_HOUSES).forEach((h, i) => {
    const p = `houses[${i}]`;
    if (!h || typeof h !== 'object') return bad(p, 'Must be an object');
    const waybill = up(h.waybill, 40), key = hkey(waybill);
    if (!key) bad(p + '.waybill', 'The house waybill number is required');
    else if (seen.has(key)) bad(p + '.waybill', `${waybill} is also at houses[${seen.get(key)}]`);
    else seen.set(key, i);
    const consignee = up(h.consignee, 70); if (!consignee) bad(p + '.consignee', "The customer's name is required");
    const pieces = num(h.pieces); if (!(Number.isInteger(pieces) && pieces > 0)) bad(p + '.pieces', 'A whole number of pieces, at least 1');
    const kg = num(h.kg); if (!(Number.isFinite(kg) && kg > 0 && kg < 1e6)) bad(p + '.kg', 'The gross weight in kg');
    const goods = up(h.goods, 200); if (!goods) bad(p + '.goods', 'A plain description of the contents');
    const pcode = up(h.packageCode, 10); if (!/^[A-Z0-9]{2}$/.test(pcode)) bad(p + '.packageCode', 'The package type as a 2-character code, such as BX or PK');
    const value = num(h.value); if (value !== null && !(Number.isFinite(value) && value >= 0 && value < 1e9)) bad(p + '.value', 'A number, or leave it out');
    const currency = up(h.currency, 10); if (value !== null && !/^[A-Z]{3}$/.test(currency)) bad(p + '.currency', 'The currency of the value, such as USD');
    const freight = num(h.freight); if (freight !== null && !(Number.isFinite(freight) && freight >= 0 && freight < 1e9)) bad(p + '.freight', 'A number, or leave it out');
    const fcur = up(h.freightCurrency, 10) || (freight !== null ? 'USD' : '');
    if (freight !== null && !/^[A-Z]{3}$/.test(fcur)) bad(p + '.freightCurrency', 'The currency of the freight, such as USD');
    const vs = ['invoice', 'prealert', 'clerk', 'none'].includes(h.valueSource) ? h.valueSource : '';
    if (h.valueSource && !vs) warnings.push({ path: p + '.valueSource', message: 'Not one of invoice, prealert, clerk or none; left out' });
    if (value === null && !h.billOfSight) warnings.push({ path: p, message: `${waybill || 'This waybill'} has no value: the broker will need an invoice` });
    const line = num(h.line);
    houses.push({ key, bol_reference: waybill, master_bol: master, line_number: Number.isInteger(line) && line > 0 ? line : i + 1, kind: mode === 'air' ? 'awb' : 'bl',
      consignee, consignee_code: up(h.consigneeCode, 17), consignee_phone: str(h.phone, 24).replace(/[^\d+ ()-]/g, ''), consignee_address: up(h.address, 120),
      account: up(h.suite, 20), marks: up(h.suite, 20) ? `${up(h.suite, 20)} ${waybill}` : waybill, exporter: up(h.shipper, 70) || 'SHIPPER', departure_code: loading, departure: loading,
      packages: pieces, package_code: pcode, gross_kg: kg, description: goods, value, value_currency: value !== null ? currency : '',
      freight, freight_currency: freight !== null ? fcur : '', office, arrival_date: '',
      from: { kind: 'api', valueSource: vs || undefined, billOfSight: !!h.billOfSight, tracking: str(h.tracking, 60) || undefined, packageId: str(h.packageId, 40) || undefined },
      status: 'waiting' });
  });
  houses.sort((a, b) => a.line_number - b.line_number || a.key.localeCompare(b.key));
  // the house waybills must add up to the master: pieces exactly, weight within 1% (at least 0.5 kg)
  let totals = null;
  if (houses.length) {
    totals = { houses: houses.length, pieces: houses.reduce((s, h) => s + (h.packages || 0), 0), kg: Math.round(houses.reduce((s, h) => s + (h.gross_kg || 0), 0) * 10) / 10 };
    if (mt && mt.pieces !== null && mt.pieces !== totals.pieces) warnings.push({ path: 'masterTotals.pieces', message: `The master says ${mt.pieces} pieces; the house waybills add up to ${totals.pieces}` });
    if (mt && mt.kg !== null && Math.abs(mt.kg - totals.kg) > Math.max(0.5, mt.kg * 0.01)) warnings.push({ path: 'masterTotals.kg', message: `The master says ${mt.kg} kg; the house waybills add up to ${totals.kg} kg` });
  }
  if (problems.length) return { problems, warnings };
  return { problems, warnings, manifest: { id, sentAt: new Date(Date.parse(sentAt)).toISOString(), mode, master, carrier, voyage, date, loading, office, masterTotals: mt, totals, houses } };
}

// One manifest id -> one batch, always the same one for the same company, so sending it again updates it.
const batchIdFor = (org, id) => 'x' + crypto.createHash('sha256').update(org + '\u0000' + id).digest('hex').slice(0, 14);

// Fields Green Lane keeps on a house waybill once work has started; the sender's copy never changes them.
const WORK = ['entryId', 'status', 'totalDue', 'invoice', 'lane', 'ne', 'assignee', 'closed'];

function mergeBatch(old, mf, who) {
  const now = new Date().toISOString();
  const was = new Map(((old && old.houses) || []).map((h) => [h.key, h]));
  const houses = mf.houses.map((h) => { const o = was.get(h.key); if (!o) return h; const keep = {}; for (const k of WORK) if (o[k] !== undefined) keep[k] = o[k]; return { ...h, ...keep }; });
  const kept = [];
  for (const [k, o] of was) if (!mf.houses.some((h) => h.key === k)) {
    if (o.entryId || o.closed || o.lane === 'noentry') { houses.push({ ...o, from: { ...(o.from || {}), dropped: now } }); kept.push(o.bol_reference); }   // work started: kept, and marked
  }
  const b = { ...(old || {}), id: batchIdFor(who.org, mf.id), name: [...new Set([mf.voyage, mf.master].filter(Boolean))].join(' · '), manifestRef: (old && old.manifestRef) || '', flight: mf.voyage,
    carrier: (old && old.carrier) || mf.carrier, mode: mf.mode, master: mf.master, date: mf.date, office: mf.office, loading: mf.loading,
    source: { kind: 'api', manifestId: mf.id, sentAt: mf.sentAt, key: who.keyId, label: who.label, masterTotals: mf.masterTotals || null, totals: mf.totals },
    houses, updated: now, created: (old && old.created) || now, by: (old && old.by) || who.email };
  return { batch: b, kept };
}

async function postManifest(st, os, who, body) {
  const v = validate(body);
  if (v.problems.length) return { status: 400, error: `${v.problems.length} problem(s) in the manifest; nothing was saved`, problems: v.problems.slice(0, 200), warnings: v.warnings.slice(0, 200) };
  const mf = v.manifest, id = batchIdFor(who.org, mf.id);
  const old = await os.get('batches/' + id);
  // a retry that arrives after a newer copy: the newer one stands
  if (old && old.source && old.source.sentAt && Date.parse(old.source.sentAt) > Date.parse(mf.sentAt))
    return { status: 409, error: 'A newer copy of this manifest is already here (its sentAt is later); this one was not applied', batchId: id, sentAt: old.source.sentAt };
  const lim = await T.beforeBatchSave(st, os, who, id); if (lim) return { status: 403, error: lim.error || 'Your plan does not allow another batch', ...lim };
  const { batch, kept } = mergeBatch(old, mf, who);
  await os.set('batches/' + id, batch); if (!old) await T.afterBatchSave(st, who, id);
  const warnings = [...v.warnings];
  if (kept.length) warnings.push({ path: 'houses', message: `${kept.length} house waybill(s) are no longer in this manifest but already have work on them, so they were kept: ${kept.slice(0, 10).join(', ')}${kept.length > 10 ? '…' : ''}` });
  await A.log(st, who, 'apiManifest', { batch: id, item: `${mf.voyage} ${mf.master}`, houses: mf.houses.length, updated: !!old }).catch(() => {});
  return { status: old ? 200 : 201, ok: true, created: !old, batchId: id, manifestId: mf.id, houses: batch.houses.length, totals: mf.totals, warnings: warnings.slice(0, 200), link: `${SITE}/greenlane/?batch=${id}` };
}


// ---------- reading
function manifestView(org, b) {
  const H = b.houses || [], v = H.map((h) => STATUS.waybillView(org, b, h));
  const count = {}; for (const w of v) count[w.stage] = (count[w.stage] || 0) + 1;
  return { format: 'manifest', version: 1, company: org, manifestId: (b.source && b.source.manifestId) || null, batchId: b.id, mode: b.mode || null, master: b.master || (H[0] && H[0].master_bol) || '',
    voyage: b.flight || '', date: b.date || null, office: b.office || null, received: b.created, updated: b.updated, sentAt: (b.source && b.source.sentAt) || null,
    houses: v.length, finished: v.length > 0 && v.every((w) => w.finished), stages: count, waybills: v };
}
async function listManifests(os, org, since) {
  const from = since ? Date.parse(since) : 0;
  if (since && isNaN(from)) return { status: 400, error: 'since must be a date, such as 2027-01-20' };
  const rows = (await os.batchesAll()).filter((b) => b.source && b.source.kind === 'api' && Date.parse(b.updated || b.created) >= from)
    .map((b) => { const m = manifestView(org, b); delete m.waybills; return m; })
    .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  return { status: 200, format: 'manifest-list', version: 1, manifests: rows.slice(0, 100), more: rows.length > 100 };
}

// ---------- the counter: handed to the customer
const neStatus = (ne) => ne.paid && ne.collected ? 'ne-done' : ne.paid ? 'ne-paid' : ne.collected ? 'ne-owed' : 'ne-waiting';
async function markCollected(st, os, who, waybill, body) {
  const f = await STATUS.findBatch(st, os, who.org, waybill);
  if (!f) return { status: 404, error: `No house waybill ${str(waybill, 40)} at this company` };
  const { b, h } = f, now = new Date().toISOString(), s = STATUS.stageOf(h).stage;
  const name = str(body && body.name, 80);
  if (!name) return { status: 400, error: 'name: who collected it is required' };
  if (s === 'collected') return { status: 200, ok: true, already: true, waybill: STATUS.waybillView(who.org, b, h) };
  if (s === 'unclaimed' || s === 'handed-over') return { status: 409, error: `This waybill is marked ${s}; an admin must reopen it in Green Lane first`, stage: s };
  if (!['lodged', 'bos-paid'].includes(s)) return { status: 409, error: s === 'bos-waiting' ? 'The Bill of Sight has not been paid yet' : `Not cleared yet: the waybill is at "${s}"`, stage: s };
  if (h.lane === 'noentry') {
    const e = h.entryId ? await os.get('entries/' + h.entryId) : null;
    const ne = { ...((e && e.ne) || h.ne || {}), collected: { name, by: who.email, at: now } };
    if (e) { e.ne = ne; e.status = neStatus(ne); e.updated = now; await os.putEntry(e); }
    h.ne = ne; h.status = neStatus(ne);
  } else {
    h.closed = { how: 'collected', at: now, by: who.email, note: name, cleared: true };
  }
  b.updated = now; await os.set('batches/' + b.id, b);
  await A.log(st, who, 'apiCollected', { item: `${h.bol_reference} ${name}` }).catch(() => {});
  return { status: 200, ok: true, waybill: STATUS.waybillView(who.org, b, h) };
}

// ---------- the handler ----------
function route(event) {
  const p = String(event.path || event.rawUrl || '').split('?')[0];
  const m = p.match(/\/entry\/v1\/(.*)$/) || p.match(/\/greenlane-entry-api\/?(.*)$/);
  return m ? m[1].replace(/\/+$/, '') : null;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: H, body: '' };
  try { connectLambda(event); } catch (e) {}
  try {
    const st = gl.store(getStore);
    const k = await KEYS.identifyKey(event, st);
    if (!k) return out(401, { error: 'A valid connection key is required: send "Authorization: Bearer <key>". Keys are made in the Green Lane Monitor.' });
    if (!A.batchAllowed({ role: k.org === A.MAIN ? 'owner' : 'api', plan: k.plan })) return out(403, { error: 'The Entry API is part of the Enterprise plans', enterprise: true });
    const who = { email: 'api:' + k.label, name: k.label, org: k.org, role: 'api', plan: k.plan === 'owner' ? null : k.plan, keyId: k.keyId, label: k.label };
    const os = DB.wrap(A.scoped(st, k.org), k.org, st);
    const path = route(event), method = event.httpMethod;
    const need = (scope) => k.scopes.includes(scope) ? null : out(403, { error: `This key isn't allowed to ${scope === 'send' ? 'send manifests' : scope === 'read' ? 'read status' : 'mark waybills collected'}` });

    if (path === 'manifests' && method === 'POST') {
      const no = need('send'); if (no) return no;
      const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : String(event.body || '');
      if (raw.length > MAX_BODY) return out(413, { error: 'The manifest is too large (at most 4 MB)' });
      let body; try { body = JSON.parse(raw); } catch (e) { return out(400, { error: 'The body is not valid JSON' }); }
      const r = await postManifest(st, os, who, body); const { status, ...rest } = r;
      return out(status, rest);
    }
    const q = event.queryStringParameters || {};
    if (path === 'manifests' && method === 'GET') { const no = need('read'); if (no) return no; const { status, ...rest } = await listManifests(os, k.org, q.since); return out(status, rest); }
    let mm = path.match(/^manifests\/([^/]+)$/);
    if (mm && method === 'GET') {
      const no = need('read'); if (no) return no;
      const b = await os.get('batches/' + batchIdFor(k.org, decodeURIComponent(mm[1])));
      return b ? out(200, manifestView(k.org, b)) : out(404, { error: 'No manifest with that id at this company' });
    }
    mm = path.match(/^waybills\/([^/]+)$/);
    if (mm && method === 'GET') {
      const no = need('read'); if (no) return no;
      const f = await STATUS.findBatch(st, os, k.org, decodeURIComponent(mm[1]));
      return f ? out(200, STATUS.waybillView(k.org, f.b, f.h)) : out(404, { error: 'No house waybill with that number at this company' });
    }
    mm = path.match(/^waybills\/([^/]+)\/collected$/);
    if (mm && method === 'POST') {
      const no = need('collect'); if (no) return no;
      let body = {}; try { body = JSON.parse((event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body) || '{}'); } catch (e) { return out(400, { error: 'The body is not valid JSON' }); }
      const { status, ...rest } = await markCollected(st, os, who, decodeURIComponent(mm[1]), body); return out(status, rest);
    }
    if (path === 'webhooks' || /^webhooks\/[^/]+$/.test(path)) {
      const no = need('read'); if (no) return no;
      let r;
      if (path === 'webhooks' && method === 'POST') { let body = {}; try { body = JSON.parse((event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body) || '{}'); } catch (e) { return out(400, { error: 'The body is not valid JSON' }); } r = await HOOKS.register(st, k, body); if (r.ok) await A.log(st, who, 'apiWebhook', { item: 'added ' + r.url }).catch(() => {}); }
      else if (path === 'webhooks' && method === 'GET') r = await HOOKS.list(st, k);
      else if (method === 'DELETE') { r = await HOOKS.remove(st, k, decodeURIComponent(path.split('/')[1])); if (r.ok) await A.log(st, who, 'apiWebhook', { item: 'removed ' + r.id }).catch(() => {}); }
      else r = { status: 405, error: 'That method is not used here' };
      const { status, ...rest } = r; return out(status, rest);
    }
    if (path === 'status' && method === 'GET') { const no = need('read'); if (no) return no; return out(200, await STATUS.feed(st, k.org, q.since, q.limit)); }
    if (['manifests', 'status', ''].includes(path) || /^(manifests|waybills)\//.test(path)) return out(405, { error: 'That method is not used here' });
    return out(404, { error: 'No such endpoint' });
  } catch (e) {
    console.error('entry-api', e);
    return out(500, { error: 'Something went wrong on our side; nothing may have been saved. Try again.' });
  }
};

module.exports.validate = validate;
module.exports.batchIdFor = batchIdFor;
module.exports.mergeBatch = mergeBatch;
module.exports.route = route;
