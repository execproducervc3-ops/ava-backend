// Green Lane Miami: the forwarder's package register at the origin warehouse.
// Each package gets an ID and a QR label when it is received. Its record holds what the warehouse saw (tracking number,
// suite, weight, pieces, photo), what it contains and what it cost (from the customer's pre-alert or invoice, or the
// clerk), whether it goes by air or sea (the forwarder's own rules), and whether it clears on a Bill of Sight (no
// pre-alert by the cut-off). Booking packages onto a flight or sailing gives each one a house waybill number and hands
// them to a Green Lane batch, where the degroupage, XFZB files and entries are made from the same data.
//
// Stored per company in the shared store under miami/<org>/: pkg/<id> (the record), pre/<id> (a pre-alert),
// photo/<id> (the intake photo), rules (air or sea thresholds, house waybill numbering), and two indexes (pkgs, pres)
// that are written with compare-and-set so two clerks receiving at once can't lose each other's rows.
const crypto = require('crypto');
const VC = require('../../public/greenlane/value-check.js');

const ALPH = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const PKG_CODES = ['BX', 'PK', 'CT', 'BG', 'EN', 'DR', 'CR', 'PL', 'TU', 'RL'];
const MAX_INDEX = 20000, MAX_PHOTO = 600000, MAX_LINES = 60;
const clean = (v, n = 120) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v, max = 1e7) => { if (v === '' || v == null) return null; const x = Number(v); return Number.isFinite(x) && x >= 0 && x < max ? Math.round(x * 1000) / 1000 : null; };
const key = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const digits = s => String(s || '').replace(/\D/g, '');
const now = () => new Date().toISOString();
const orgOf = who => String((who && who.org) || '_').replace(/[^A-Za-z0-9_-]/g, '');
const K = (who, k) => `miami/${orgOf(who)}/${k}`;

// ---------- package IDs and labels ----------
function newId() { const b = crypto.randomBytes(7); return 'P' + [...b].map(x => ALPH[x % ALPH.length]).join(''); }
function sig(org, id) {
  const s = process.env.GL_SESSION_SECRET || 'green-lane';
  const h = crypto.createHmac('sha256', s).update(`${org}|${id}`).digest();
  return [...h.slice(0, 4)].map(x => ALPH[x % ALPH.length]).join('');
}
// what the QR holds: the package ID and a signature that only Green Lane can make. No names, contents or values.
const label = (org, id) => `GLM1*${id}*${sig(org, id)}`;
// accepts the label as scanned, or the ID typed (P + 7 characters, any case, with or without spaces or dashes)
function parseRef(org, s) {
  const t = String(s || '').trim().toUpperCase();
  const m = t.match(/^GLM1\*(P[A-Z0-9]{7})\*([A-Z0-9]{4})$/);
  if (m) return m[2] === sig(org, m[1]) ? { id: m[1], signed: true } : { error: 'This label was not made by Green Lane for your company' };
  const k = key(t); return /^P[A-Z0-9]{7}$/.test(k) ? { id: k } : null;
}

// ---------- the forwarder's rules ----------
const RULE_DEFAULTS = { prefix: '', next: 1, airMaxKg: 30, airMaxValue: null, defaultRoute: 'air', cutoff: 'booking', origin: 'USMIA', originAddress: 'MIAMI, FL, US', destAddress: 'KINGSTOWN, ST VINCENT', office: { air: 'VCAIA', sea: 'VCKTN' } };
function cleanRules(r = {}) {
  const o = { ...RULE_DEFAULTS };
  if (r.prefix != null) o.prefix = key(r.prefix).slice(0, 8);
  if (r.next != null && Number.isInteger(+r.next) && +r.next > 0 && +r.next < 1e9) o.next = +r.next;
  if (r.airMaxKg !== undefined) o.airMaxKg = r.airMaxKg === '' || r.airMaxKg === null ? null : num(r.airMaxKg, 10000);
  if (r.airMaxValue !== undefined) o.airMaxValue = r.airMaxValue === '' || r.airMaxValue === null ? null : num(r.airMaxValue, 1e7);
  if (['air', 'sea'].includes(r.defaultRoute)) o.defaultRoute = r.defaultRoute;
  if (['receiving', 'booking', 'never'].includes(r.cutoff)) o.cutoff = r.cutoff;
  if (r.origin) o.origin = key(r.origin).slice(0, 5);
  if (r.originAddress) o.originAddress = clean(r.originAddress, 80).toUpperCase();
  if (r.destAddress) o.destAddress = clean(r.destAddress, 80).toUpperCase();
  if (r.office) o.office = { air: key(r.office.air || o.office.air).slice(0, 5), sea: key(r.office.sea || o.office.sea).slice(0, 5) };
  return o;
}
async function rulesGet(st, who) { const r = await st.get(K(who, 'rules')); return cleanRules(r || {}); }
async function rulesSet(st, who, body) {
  if (!['owner', 'admin'].includes(who.role)) return { status: 403, error: 'Only an owner or admin can change the intake rules' };
  const cur = (await st.get(K(who, 'rules'))) || {};
  const next = cleanRules({ ...cur, ...(body.rules || {}) });
  await st.set(K(who, 'rules'), next); return { ok: true, rules: next };
}
// air or sea, by the forwarder's thresholds; a clerk's or customer's choice wins
function routeFor(p, rules) {
  if (p.routeSet && ['air', 'sea'].includes(p.route)) return { route: p.route, why: p.routeWhy || 'set by hand' };
  if (rules.airMaxKg != null && p.kg != null && p.kg > rules.airMaxKg) return { route: 'sea', why: `over ${rules.airMaxKg} kg` };
  if (rules.airMaxValue != null && p.value != null && p.value > rules.airMaxValue) return { route: 'sea', why: `over US$${rules.airMaxValue}` };
  return { route: rules.defaultRoute, why: rules.defaultRoute === 'air' ? `up to ${rules.airMaxKg ?? 'any'} kg goes by air` : 'sea by default' };
}

// ---------- compare-and-set indexes ----------
async function casUpdate(st, k, fn) {
  for (let i = 0; i < 8; i++) {
    const { data, etag } = await st.getMeta(k);
    const next = fn(data || { rows: [] });
    const r = await st.setIf(k, next, etag ? { etag } : {});
    if (r && r.modified) return next;
  }
  throw new Error('The register is busy, try again');
}
const pkgRow = p => ({ id: p.id, t: p.tracking, s: p.suite, n: p.customer.name, ph: digits(p.customer.phone), st: p.status, r: p.route, b: !!(p.bos && p.bos.on),
  h: p.hawb || '', kg: p.kg, v: p.value, chk: p.check.level, pre: !!p.prealertId, c: p.created, u: p.updated, bt: p.batchId || '' });
const preRow = a => ({ id: a.id, t: a.tracking, s: a.suite, n: a.name, ph: digits(a.phone), v: a.value, pk: a.packageId || '', c: a.created });
const putRow = (k, row) => idx => { const rows = (idx.rows || []).filter(r => r.id !== row.id); rows.unshift(row); return { rows: rows.slice(0, MAX_INDEX) }; };

// ---------- contents ----------
function cleanLines(lines) {
  return (Array.isArray(lines) ? lines : []).slice(0, MAX_LINES).map(l => ({ desc: clean(l.desc, 120), qty: num(l.qty, 1e6), value: num(l.value) }))
    .filter(l => l.desc || l.value != null);
}
const linesTotal = L => L.length && L.some(l => l.value != null) ? Math.round(L.reduce((s, l) => s + (l.value || 0), 0) * 100) / 100 : null;

// the package's declared contents and value: an invoice or pre-alert beats the clerk's estimate
function applyValue(p) {
  const src = p.invoice && p.invoice.lines.length ? 'invoice' : p.prealert && p.prealert.lines.length ? 'prealert' : p.clerk && (p.clerk.lines.length || p.clerk.value != null) ? 'clerk' : 'none';
  const from = src === 'invoice' ? p.invoice : src === 'prealert' ? p.prealert : src === 'clerk' ? p.clerk : { lines: [], value: null };
  p.lines = from.lines || []; p.value = linesTotal(p.lines) ?? (from.value ?? null); p.currency = from.currency || 'USD'; p.valueSource = src;
  p.check = VC.check({ lines: p.lines, total: p.value, kg: p.kg, currency: p.currency });
  return p;
}
// Bill of Sight: on by hand, or automatically when nothing declares the contents by the cut-off
function applyBos(p, rules, stage) {
  if (p.bos && p.bos.set) return p;   // a person decided: keep it
  const declared = ['invoice', 'prealert'].includes(p.valueSource);
  const due = rules.cutoff === 'receiving' ? true : rules.cutoff === 'booking' ? stage === 'booking' : false;
  if (declared) p.bos = { on: false };
  else if (due) p.bos = { on: true, auto: true, why: rules.cutoff === 'receiving' ? 'No pre-alert or invoice at receiving' : 'No pre-alert or invoice by the time it was booked' };
  else p.bos = { on: false, pending: rules.cutoff !== 'never' };
  return p;
}

// ---------- receiving ----------
async function receive(st, who, b) {
  const rules = await rulesGet(st, who);
  const tracking = clean(b.tracking, 60), suite = clean(b.suite, 20).toUpperCase();
  if (!tracking && !suite) return { status: 400, error: 'Scan the tracking number or enter the suite' };
  const id = newId(), t = now();
  const p = {
    id, label: label(orgOf(who), id), created: t, updated: t, by: who.email || 'owner',
    tracking, courier: clean(b.courier, 30), store: clean(b.store, 60), suite,
    customer: { name: clean(b.name, 80), code: clean(b.code, 20), phone: clean(b.phone, 30), address: clean(b.address, 120) },
    pieces: Math.max(1, Math.round(num(b.pieces, 1000) || 1)), pkg: PKG_CODES.includes(String(b.pkg).toUpperCase()) ? String(b.pkg).toUpperCase() : 'BX',
    kg: num(b.kg, 10000), dims: b.dims ? { l: num(b.dims.l, 1000), w: num(b.dims.w, 1000), h: num(b.dims.h, 1000), unit: b.dims.unit === 'cm' ? 'cm' : 'in' } : null,
    description: clean(b.description, 200),
    clerk: { lines: cleanLines(b.lines), value: num(b.value), currency: 'USD' },
    route: ['air', 'sea'].includes(b.route) ? b.route : null, routeSet: !!b.route, routeWhy: b.route ? 'set by the clerk' : '',
    bos: b.bos === true ? { on: true, set: true, why: clean(b.bosWhy, 80) || 'set by the clerk' } : null,
    status: 'received', history: [{ at: t, by: who.email || 'owner', what: 'Received at intake' }], photo: false,
  };
  // a pre-alert waiting for this package: same tracking number, or the same suite with nothing else waiting for it
  const pres = ((await st.get(K(who, 'pres'))) || { rows: [] }).rows.filter(r => !r.pk);
  const tk = key(tracking);
  let hit = tk && pres.find(r => key(r.t) && (key(r.t) === tk || (tk.length > 8 && key(r.t).endsWith(tk.slice(-8)))));
  if (!hit && suite) { const same = pres.filter(r => key(r.s) === key(suite) && !r.t); if (same.length === 1) hit = same[0]; }
  if (hit) {
    const a = await st.get(K(who, 'pre/' + hit.id));
    if (a && !a.packageId) { p.prealertId = a.id; p.prealert = { lines: a.lines, value: a.value, currency: a.currency, source: a.source };
      p.store = p.store || a.store; p.customer.name = p.customer.name || a.name; p.customer.phone = p.customer.phone || a.phone; p.suite = p.suite || a.suite;
      a.packageId = id; await st.set(K(who, 'pre/' + a.id), a); await casUpdate(st, K(who, 'pres'), putRow('pre', preRow(a)));
      p.history.push({ at: t, by: 'Green Lane', what: `Matched to pre-alert ${a.id}` }); }
  }
  applyValue(p);
  const R = routeFor(p, rules); p.route = R.route; p.routeWhy = R.why;
  applyBos(p, rules, 'receiving');
  if (b.photo && typeof b.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo) && b.photo.length <= MAX_PHOTO) { await st.set(K(who, 'photo/' + id), b.photo); p.photo = true; }
  await st.set(K(who, 'pkg/' + id), p);
  await casUpdate(st, K(who, 'pkgs'), putRow('pkg', pkgRow(p)));
  return { ok: true, pkg: p };
}

// ---------- changes after receiving ----------
async function get(st, who, ref) {
  const r = parseRef(orgOf(who), ref); if (!r) return { status: 400, error: 'Not a package ID or label' }; if (r.error) return { status: 403, error: r.error };
  const p = await st.get(K(who, 'pkg/' + r.id)); if (!p) return { status: 404, error: 'No such package in your register' };
  return { ok: true, pkg: p };
}
async function update(st, who, b) {
  const g = await get(st, who, b.id); if (!g.ok) return g; const p = g.pkg, rules = await rulesGet(st, who), t = now(), did = [];
  if (p.status !== 'received' && (b.kg != null || b.pieces != null || b.route)) return { status: 409, error: 'This package is already on a house waybill: change its weight, pieces or route on the batch' };
  for (const f of ['store', 'courier']) if (b[f] !== undefined) { p[f] = clean(b[f], 60); did.push(f); }
  if (b.suite !== undefined) { p.suite = clean(b.suite, 20).toUpperCase(); did.push('suite'); }
  if (b.customer) { for (const f of ['name', 'code', 'phone', 'address']) if (b.customer[f] !== undefined) p.customer[f] = clean(b.customer[f], f === 'address' ? 120 : f === 'name' ? 80 : 30); did.push('customer'); }
  if (b.kg !== undefined) { p.kg = num(b.kg, 10000); did.push('weight'); }
  if (b.pieces !== undefined) { p.pieces = Math.max(1, Math.round(num(b.pieces, 1000) || 1)); did.push('pieces'); }
  if (b.description !== undefined) { p.description = clean(b.description, 200); did.push('description'); }
  if (b.lines !== undefined || b.value !== undefined) { p.clerk = { lines: cleanLines(b.lines !== undefined ? b.lines : p.clerk.lines), value: b.value !== undefined ? num(b.value) : p.clerk.value, currency: 'USD' }; did.push('contents'); }
  if (b.invoice) { p.invoice = { lines: cleanLines(b.invoice.lines), value: num(b.invoice.value), currency: clean(b.invoice.currency || 'USD', 3).toUpperCase(), number: clean(b.invoice.number, 40), entryId: clean(b.invoice.entryId, 40) }; did.push('invoice'); }
  if (b.route !== undefined) { if (b.route === 'auto') { p.routeSet = false; } else if (['air', 'sea'].includes(b.route)) { p.route = b.route; p.routeSet = true; p.routeWhy = 'set by hand'; } did.push('route'); }
  if (b.bos !== undefined) { p.bos = b.bos === 'auto' ? null : { on: !!b.bos, set: true, why: clean(b.bosWhy, 80) || (b.bos ? 'set by hand' : 'switched back by hand') }; did.push('Bill of Sight'); }
  applyValue(p);
  if (!p.routeSet) { const R = routeFor(p, rules); p.route = R.route; p.routeWhy = R.why; }
  applyBos(p, rules, p.status === 'received' ? 'receiving' : 'booking');
  if (b.photo && typeof b.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo) && b.photo.length <= MAX_PHOTO) { await st.set(K(who, 'photo/' + p.id), b.photo); p.photo = true; did.push('photo'); }
  p.updated = t; if (did.length) p.history.push({ at: t, by: who.email || 'owner', what: 'Changed ' + did.join(', ') });
  await st.set(K(who, 'pkg/' + p.id), p); await casUpdate(st, K(who, 'pkgs'), putRow('pkg', pkgRow(p)));
  return { ok: true, pkg: p };
}
async function photo(st, who, ref) { const g = await get(st, who, ref); if (!g.ok) return g; const d = await st.get(K(who, 'photo/' + g.pkg.id)); return d ? { ok: true, photo: d } : { status: 404, error: 'No photo' }; }

// ---------- pre-alerts ----------
// a customer's word on what is coming: from staff now (WhatsApp, the link page and email later)
async function prealert(st, who, b) {
  const lines = cleanLines(b.lines), value = linesTotal(lines) ?? num(b.value);
  const suite = clean(b.suite, 20).toUpperCase(), tracking = clean(b.tracking, 60);
  if (!suite && !tracking) return { status: 400, error: 'A pre-alert needs the suite or the tracking number' };
  if (!lines.length && value == null) return { status: 400, error: 'Say what is in it, or what it cost' };
  const a = { id: 'A' + newId().slice(1), created: now(), by: who.email || 'owner', source: ['staff', 'whatsapp', 'link', 'email'].includes(b.source) ? b.source : 'staff',
    suite, tracking, store: clean(b.store, 60), name: clean(b.name, 80), phone: clean(b.phone, 30), lines, value, currency: clean(b.currency || 'USD', 3).toUpperCase(), packageId: '' };
  // the package may already be in Miami: attach now
  const rows = ((await st.get(K(who, 'pkgs'))) || { rows: [] }).rows, tk = key(tracking);
  const hit = (tk && rows.find(r => r.st === 'received' && !r.pre && key(r.t) && (key(r.t) === tk || (tk.length > 8 && key(r.t).endsWith(tk.slice(-8))))))
    || (!tk && suite ? (s => s.length === 1 ? s[0] : null)(rows.filter(r => r.st === 'received' && !r.pre && key(r.s) === key(suite))) : null);
  let pkg = null;
  if (hit) {
    const p = await st.get(K(who, 'pkg/' + hit.id));
    if (p && !p.prealertId) { a.packageId = p.id; p.prealertId = a.id; p.prealert = { lines, value, currency: a.currency, source: a.source };
      p.customer.name = p.customer.name || a.name; p.customer.phone = p.customer.phone || a.phone; p.store = p.store || a.store;
      applyValue(p); if (p.bos && p.bos.auto) p.bos = null; applyBos(p, await rulesGet(st, who), p.status === 'received' ? 'receiving' : 'booking');
      p.updated = now(); p.history.push({ at: p.updated, by: who.email || 'owner', what: `Pre-alert ${a.id} added` });
      await st.set(K(who, 'pkg/' + p.id), p); await casUpdate(st, K(who, 'pkgs'), putRow('pkg', pkgRow(p))); pkg = p; }
  }
  await st.set(K(who, 'pre/' + a.id), a); await casUpdate(st, K(who, 'pres'), putRow('pre', preRow(a)));
  return { ok: true, prealert: a, pkg };
}

// ---------- one search box ----------
async function search(st, who, q) {
  const raw = String(q.q || '').trim(), status = String(q.status || ''), limit = Math.min(200, Math.max(1, +q.limit || 50));
  const rows = ((await st.get(K(who, 'pkgs'))) || { rows: [] }).rows;
  const ref = raw && parseRef(orgOf(who), raw);
  if (ref && ref.error) return { status: 403, error: ref.error };
  const k = key(raw), d = digits(raw), low = raw.toLowerCase();
  const hit = r => !raw || (ref && ref.id === r.id) || (k.length >= 4 && (key(r.t).includes(k) || key(r.h).includes(k) || key(r.s) === k))
    || (d.length >= 7 && r.ph && r.ph.endsWith(d.slice(-7))) || (low.length >= 3 && String(r.n || '').toLowerCase().includes(low))
    || (k.length >= 3 && key(r.s).startsWith(k) && /\d/.test(k));
  const list = rows.filter(r => hit(r) && (!status || (status === 'bos' ? r.b : status === 'check' ? ['check', 'none'].includes(r.chk) : r.st === status)));
  const pres = raw ? ((await st.get(K(who, 'pres'))) || { rows: [] }).rows.filter(a => !a.pk && ((k.length >= 4 && (key(a.t).includes(k) || key(a.s) === k)) || (low.length >= 3 && String(a.n || '').toLowerCase().includes(low)))).slice(0, 20) : [];
  return { ok: true, total: list.length, rows: list.slice(0, limit), prealerts: pres, counts: {
    received: rows.filter(r => r.st === 'received').length, booked: rows.filter(r => r.st === 'booked').length,
    bos: rows.filter(r => r.st === 'received' && r.b).length, check: rows.filter(r => r.st === 'received' && ['check', 'none'].includes(r.chk)).length } };
}

// ---------- booking onto a flight or sailing ----------
// gives each package a house waybill number and returns the batch's waybills; the page saves the batch the usual way
async function book(st, who, b) {
  const ids = [...new Set((b.ids || []).map(String))].slice(0, 2000); if (!ids.length) return { status: 400, error: 'Pick the packages to book' };
  const mode = b.mode === 'sea' ? 'sea' : 'air', master = clean(b.master, 40), voyage = clean(b.voyage, 20).toUpperCase(), date = clean(b.date, 10);
  if (!master) return { status: 400, error: `Enter the master ${mode === 'air' ? 'air waybill' : 'bill of lading'} number` };
  const rules = await rulesGet(st, who);
  const pk = []; for (const id of ids) { const p = await st.get(K(who, 'pkg/' + id)); if (!p) return { status: 404, error: `Package ${id} is not in your register` }; if (p.status !== 'received') return { status: 409, error: `Package ${id} is already on house waybill ${p.hawb}` }; pk.push(p); }
  pk.sort((a, b) => String(a.created).localeCompare(String(b.created)));   // house waybill numbers follow the order packages were received
  const wrong = pk.filter(p => p.route !== mode); if (wrong.length && !b.allowMixed) return { status: 409, error: `${wrong.length} of these go by ${mode === 'air' ? 'sea' : 'air'} under your rules (${wrong.map(p => p.id).slice(0, 5).join(', ')}). Change their route or leave them out.`, wrong: wrong.map(p => p.id) };
  // house waybill numbers: the forwarder's prefix and the next number, taken in one compare-and-set step
  let first = null; const n = pk.length;
  await casUpdate(st, K(who, 'rules'), cur => { const r = cleanRules(cur || {}); first = r.next; return { ...r, next: r.next + n }; });
  const pre = rules.prefix || 'HAWB', t = now(), office = mode === 'air' ? rules.office.air : rules.office.sea;
  const houses = pk.map((p, i) => {
    const hawb = `${pre}${String(first + i).padStart(5, '0')}`;
    applyBos(p, rules, 'booking');
    p.status = 'booked'; p.hawb = hawb; p.master = master; p.voyage = voyage; p.date = date; p.updated = t;
    p.history.push({ at: t, by: who.email || 'owner', what: `Booked on ${voyage || mode} under ${master} as ${hawb}` + (p.bos && p.bos.on ? ' (Bill of Sight)' : '') });
    const desc = p.lines.length ? p.lines.map(l => `${l.qty && l.qty > 1 ? l.qty + ' ' : ''}${l.desc}`).join(', ') : p.description;
    return { key: key(hawb), bol_reference: hawb, master_bol: master, line_number: i + 1, kind: mode === 'air' ? 'awb' : 'bl',
      consignee: (p.customer.name || p.suite || '').toUpperCase(), consignee_code: p.customer.code, consignee_phone: p.customer.phone, consignee_address: (p.customer.address || rules.destAddress).toUpperCase(),
      account: p.suite, marks: p.suite ? `${p.suite} ${hawb}` : hawb, exporter: (p.store || 'SHIPPER').toUpperCase(), exporter_address: rules.originAddress, departure_code: rules.origin,
      packages: p.pieces, package_code: p.pkg, gross_kg: p.kg, description: clean(desc || 'GENERAL MERCHANDISE', 200).toUpperCase(),
      value: p.value, value_currency: p.currency, office, miami: { id: p.id, valueSource: p.valueSource, check: p.check.level, bos: !!(p.bos && p.bos.on), tracking: p.tracking }, status: 'waiting' };
  });
  for (const p of pk) { await st.set(K(who, 'pkg/' + p.id), p); await casUpdate(st, K(who, 'pkgs'), putRow('pkg', pkgRow(p))); }
  // the booking: what the warehouse's manifest is made from
  const totals = { houses: houses.length, pieces: pk.reduce((s, p) => s + p.pieces, 0), kg: Math.round(pk.reduce((s, p) => s + (p.kg || 0), 0) * 10) / 10 };
  const bk = { id: 'K' + newId().slice(1), created: t, by: who.email || 'owner', mode, master, voyage, date, office, ids: pk.map(p => p.id), houses, totals, batchId: '', masterCheck: { pieces: null, kg: null }, carrier: '' };
  await st.set(K(who, 'booking/' + bk.id), bk); await casUpdate(st, K(who, 'bookings'), putRow('bk', bookingRow(bk)));
  return { ok: true, bookingId: bk.id, mode, master, voyage, date, office, houses, bos: houses.filter(h => h.miami.bos).map(h => h.key),
    totals: { houses: houses.length, pieces: pk.reduce((s, p) => s + p.pieces, 0), kg: Math.round(pk.reduce((s, p) => s + (p.kg || 0), 0) * 10) / 10 } };
}
// the batch the page saved: remember it on each package
async function linked(st, who, b) {
  const bid = String(b.batchId || '').replace(/[^a-z0-9]/gi, ''); if (!bid) return { status: 400, error: 'No batch' };
  if (b.bookingId) { const k = await st.get(K(who, 'booking/' + String(b.bookingId).replace(/[^A-Z0-9]/gi, ''))); if (k) { k.batchId = bid; await st.set(K(who, 'booking/' + k.id), k); await casUpdate(st, K(who, 'bookings'), putRow('bk', bookingRow(k))); } }
  let n = 0; for (const id of (b.ids || []).slice(0, 2000)) { const p = await st.get(K(who, 'pkg/' + String(id))); if (!p) continue; p.batchId = bid; p.updated = now(); await st.set(K(who, 'pkg/' + p.id), p); await casUpdate(st, K(who, 'pkgs'), putRow('pkg', pkgRow(p))); n++; }
  return { ok: true, linked: n };
}

// ---------- bookings and their manifests ----------
const bookingRow = k => ({ id: k.id, m: k.master, v: k.voyage, d: k.date, mode: k.mode, n: k.totals.houses, pcs: k.totals.pieces, kg: k.totals.kg, c: k.created, bt: k.batchId || '', chk: checkMaster(k).level });
// the house waybills must add up to the master: pieces exactly, weight within 1% (at least 0.5 kg)
function checkMaster(k) {
  const m = k.masterCheck || {}, t = k.totals;
  if (m.pieces == null && m.kg == null) return { level: 'none', notes: ["Enter the master's pieces and weight to check the house waybills add up"] };
  const notes = [];
  if (m.pieces != null && m.pieces !== t.pieces) notes.push(`House waybills have ${t.pieces} pieces; the master says ${m.pieces}`);
  if (m.kg != null && Math.abs(m.kg - t.kg) > Math.max(0.5, m.kg * 0.01)) notes.push(`House waybills weigh ${t.kg} kg; the master says ${m.kg} kg`);
  return notes.length ? { level: 'check', notes } : { level: 'ok', notes: ['The house waybills add up to the master'] };
}
async function bookings(st, who) { return { ok: true, rows: ((await st.get(K(who, 'bookings'))) || { rows: [] }).rows.slice(0, 200) }; }
// one booking, with its waybills as they stand now: from the Green Lane batch if the broker has it, else as booked
async function booking(st, who, id, os) {
  const k = await st.get(K(who, 'booking/' + String(id || '').replace(/[^A-Z0-9]/gi, ''))); if (!k) return { status: 404, error: 'No such booking' };
  let houses = k.houses, from = 'booking';
  if (k.batchId && os) { const b = await os.get('batches/' + k.batchId).catch(() => null); if (b && Array.isArray(b.houses) && b.houses.length) { houses = b.houses.filter(h => k.houses.some(x => x.key === h.key)); from = 'batch'; } }
  const totals = { houses: houses.length, pieces: houses.reduce((s, h) => s + (Number(h.packages) || 0), 0), kg: Math.round(houses.reduce((s, h) => s + (Number(h.gross_kg) || 0), 0) * 10) / 10 };
  const view = { ...k, houses, totals, from };
  return { ok: true, booking: view, check: checkMaster(view) };
}
async function bookingSet(st, who, b) {
  const k = await st.get(K(who, 'booking/' + String(b.id || '').replace(/[^A-Z0-9]/gi, ''))); if (!k) return { status: 404, error: 'No such booking' };
  if (b.masterPieces !== undefined) k.masterCheck.pieces = b.masterPieces === '' || b.masterPieces === null ? null : Math.round(num(b.masterPieces, 1e6));
  if (b.masterKg !== undefined) k.masterCheck.kg = b.masterKg === '' || b.masterKg === null ? null : num(b.masterKg, 1e7);
  if (b.carrier !== undefined) k.carrier = key(b.carrier).slice(0, 2);
  k.updated = now(); await st.set(K(who, 'booking/' + k.id), k); await casUpdate(st, K(who, 'bookings'), putRow('bk', bookingRow(k)));
  return { ok: true, check: checkMaster(k) };
}

module.exports = { bookings, booking, bookingSet, checkMaster, receive, update, get, photo, prealert, search, book, linked, rulesGet, rulesSet, routeFor, applyBos, applyValue, cleanRules, parseRef, label, sig, newId };
