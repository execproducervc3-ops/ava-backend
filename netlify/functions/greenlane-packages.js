// Green Lane barrel register (packages). The sender lists what's in a barrel (or box, bag...) before it ships and gets a
// package number. The shipper looks the number up, ticks each line against the barrel, adds anything found, weighs and
// seals it, and only then prints the sheet of codes to cut out and tape on ("no check, no codes"). Customs and the
// barrel agency then match manifest lines to registered packages and get the contents for the bill of sight (C.20).
//
// Stored in Postgres only (Supabase project "Green Lane"), shared across companies; only this server reads or writes.
// Who sees what:
//   anyone          register a package (create only), with a daily cap per connection
//   shipper company look up a package by its number, check and seal it, list the packages it has checked
//   customs         look up and list any package, flag for examination
//   other companies (barrel agencies, forwarders) match their batch's waybills to packages and read what matched
//   Green Lane owner everything

const ALPH = '23456789ABCDEFGHJKMNPQRSTVWXYZ';            // no 0/O, 1/I/L, U: easy to read out and type
const KINDS = ['barrel', 'box', 'bag', 'drum', 'crate', 'suitcase', 'other'];
const UNITS = ['each', 'pack', 'bag', 'bottle', 'can', 'case', 'box', 'lb', 'kg', 'pair', 'dozen'];
const PORTS = { 'Kingstown Port': 'VCKTN', 'Port Elizabeth, Bequia': 'VCBQU', 'Union Island': 'VCUNI', 'Canouan': 'VCCAN' };
const MAX_ITEMS = 120, REGISTER_PER_DAY = 25;

const clean = (v, n = 120) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const numOrNull = (v, max = 1e7) => { if (v === '' || v == null) return null; const x = Number(v); return Number.isFinite(x) && x >= 0 && x < max ? Math.round(x * 1000) / 1000 : NaN; };
const nameKey = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// the check that goes into the code on the sheet: GLB1*<id>*<check>
function check(id) { let h = 7; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 997; return h.toString(36).toUpperCase().padStart(2, '0'); }
const label = id => `GLB1*${id}*${check(id)}`;
const shown = id => `GL-${id.slice(0, 3)}-${id.slice(3)}`;
// accepts GL-ABC-DEF, ABCDEF, a scanned GLB1*ABCDEF*XX (the check must agree), lower case, spaces
function parseId(s) {
  s = String(s || '').trim().toUpperCase();
  const m = s.match(/^GLB1\*([A-Z0-9]{6})\*([A-Z0-9]{2})$/);
  if (m) return m[2] === check(m[1]) && [...m[1]].every(c => ALPH.includes(c)) ? m[1] : null;
  const id = s.replace(/^GL/, '').replace(/[^A-Z0-9]/g, '');
  return id.length === 6 && [...id].every(c => ALPH.includes(c)) ? id : null;
}
function newId() { const b = require('crypto').randomBytes(6); return [...b].map(x => ALPH[x % ALPH.length]).join(''); }

function roleOf(who) {
  if (!who) return 'public';
  if (who.role === 'owner') return 'owner';
  if (who.plan === 'shipper') return 'shipper';
  if (who.plan === 'customs') return 'customs';
  return 'company';
}

// ---------- what each side gets back
async function load(sql, id) {
  const p = (await sql(`select * from gl_package where id=$1`, [id]))[0];
  if (!p) return null;
  p.items = await sql(`select n, item, qty, unit, value_usd, tariff, added_by, seen from gl_package_item where package_id=$1 order by n`, [id]);
  return p;
}
const numF = v => v == null ? null : Number(v);
function view(p, role) {
  const v = { id: p.id, number: shown(p.id), kind: p.kind, status: p.status, receiver: p.receiver, marks: p.marks, photo: p.photo,
    sender: { name: p.sender.name, country: p.sender.country, shipper: p.sender.shipper },
    items: p.items.map(i => ({ n: i.n, item: i.item, qty: numF(i.qty), unit: i.unit, value: numF(i.value_usd), tariff: i.tariff, addedBy: i.added_by, seen: i.seen })),
    weight: numF(p.weight_lb), seal: p.seal, checkedBy: p.checked_by, checkedAt: p.checked_at, shipper: p.shipper, waybill: p.waybill, shed: p.shed, exam: p.exam,
    created: p.created, updated: p.updated };
  if (role === 'shipper' || role === 'owner') v.sender = { ...v.sender, phone: p.sender.phone, email: p.sender.email };   // the shipper may need to call them
  if (p.status !== 'registered') v.label = label(p.id);                                        // codes exist only once checked
  return v;
}
const event = (sql, id, who, action, data) => sql(`insert into gl_package_event (package_id, who, company, action, data) values ($1,$2,$3,$4,$5::jsonb)`,
  [id, (who && who.email) || 'public', (who && who.org) || null, action, data ? JSON.stringify(data) : null]);

// ---------- public: register
async function register(sql, st, body, ip) {
  const s = body.sender || {}, r = body.receiver || {};
  const sender = { name: clean(s.name, 80), phone: clean(s.phone, 30), email: clean(s.email, 120), country: clean(s.country, 40), shipper: clean(s.shipper, 80) };
  const receiver = { name: clean(r.name, 80), phone: clean(r.phone, 30), address: clean(r.address, 200), port: PORTS[clean(r.port, 40)] ? clean(r.port, 40) : 'Kingstown Port' };
  receiver.portCode = PORTS[receiver.port];
  const miss = [];
  if (!sender.name) miss.push('your name'); if (!sender.phone) miss.push('your phone'); if (!sender.country) miss.push("where you're shipping from");
  if (!sender.shipper) miss.push('your shipper'); if (!receiver.name) miss.push("the receiver's name"); if (!receiver.phone) miss.push("the receiver's phone");
  const items = [];
  for (const it of Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : []) {
    const item = clean(it.item, 80); if (!item) continue;
    const qty = numOrNull(it.qty, 1e5), value = numOrNull(it.value, 1e6);
    if (Number.isNaN(qty) || Number.isNaN(value)) return { status: 400, error: `Check the quantity and value for "${item}"` };
    items.push({ item, qty, unit: UNITS.includes(it.unit) ? it.unit : 'each', value, tariff: /^\d{4,10}$/.test(String(it.tariff || '')) ? String(it.tariff) : null });
  }
  if (!items.length) miss.push('at least one item');
  if (body.declared !== true) miss.push('the declaration tick');
  if (miss.length) return { status: 400, error: 'Please add ' + miss.join(', ') + '.' };
  const kind = KINDS.includes(String(body.kind || '').toLowerCase()) ? String(body.kind).toLowerCase() : 'barrel';
  const photo = typeof body.photo === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(body.photo) && body.photo.length < 600000 ? body.photo : null;

  // a cap per connection per day, so the open page can't be used to flood the register
  const day = new Date().toISOString().slice(0, 10), ipk = require('crypto').createHash('sha256').update(String(ip || 'none')).digest('hex').slice(0, 16);
  const rk = `pkgrl/${day}/${ipk}`, used = Number(await st.get(rk).catch(() => 0)) || 0;
  if (used >= REGISTER_PER_DAY) return { status: 429, error: 'Too many packages registered from this connection today. Please try again tomorrow, or ask your shipper.' };
  await st.set(rk, used + 1);

  let id = null;
  for (let i = 0; i < 5 && !id; i++) {
    const c = newId();
    const ins = await sql(`insert into gl_package (id, kind, sender, receiver, marks, photo, receiver_key) values ($1,$2,$3::jsonb,$4::jsonb,$5,$6,$7) on conflict (id) do nothing returning id`,
      [c, kind, JSON.stringify(sender), JSON.stringify(receiver), clean(body.marks, 120), !!photo, nameKey(receiver.name)]);
    if (ins.length) id = c;
  }
  if (!id) return { status: 500, error: 'Could not make a package number. Please try again.' };
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    await sql(`insert into gl_package_item (package_id, n, item, qty, unit, value_usd, tariff) values ($1,$2,$3,$4,$5,$6,$7)`, [id, i + 1, it.item, it.qty, it.unit, it.value, it.tariff]);
  }
  if (photo) await st.set(`pkgphoto/${id}`, photo);
  await event(sql, id, null, 'registered', { items: items.length });
  return { status: 200, ok: true, id, number: shown(id) };
}

// ---------- shipper: look up by number, check, seal
async function get(sql, who, ref) {
  const role = roleOf(who), id = parseId(ref);
  if (role === 'public') return { status: 401, error: 'Sign in first' };
  if (!id) return { status: 400, error: 'That isn\u2019t a Green Lane package number' };
  const p = await load(sql, id);
  if (!p) return { status: 404, error: 'No package with that number' };
  // a shipper sees a package that is still waiting for a shipper, or one its own company checked
  if (role === 'shipper' && p.shipper && p.shipper !== who.org) return { status: 403, error: 'Another shipper has already checked this package' };
  if (role === 'company') return { status: 403, error: 'Open packages from a batch match' };
  await event(sql, id, who, 'opened', null);
  return { status: 200, ok: true, package: view(p, role) };
}

// body: { ref, lines:[{n, seen, qty}], added:[{item, qty, unit}], weight, seal } — seals only when every line is seen
async function seal(sql, who, body) {
  const role = roleOf(who), id = parseId(body.ref);
  if (!['shipper', 'owner'].includes(role)) return { status: 403, error: 'Only a shipper can check and seal a package' };
  if (!id) return { status: 400, error: 'That isn\u2019t a Green Lane package number' };
  const p = await load(sql, id);
  if (!p) return { status: 404, error: 'No package with that number' };
  if (p.shipper && p.shipper !== who.org && role !== 'owner') return { status: 403, error: 'Another shipper has already checked this package' };
  if (!['registered', 'checked'].includes(p.status)) return { status: 409, error: 'This package is already sealed' };
  const byN = new Map((body.lines || []).map(l => [Number(l.n), l]));
  const added = [];
  for (const a of Array.isArray(body.added) ? body.added.slice(0, 40) : []) {
    const item = clean(a.item, 80); if (!item) continue;
    const qty = numOrNull(a.qty, 1e5); if (Number.isNaN(qty)) return { status: 400, error: `Check the quantity for "${item}"` };
    added.push({ item, qty, unit: UNITS.includes(a.unit) ? a.unit : 'each' });
  }
  const unseen = p.items.filter(i => !(byN.get(i.n) || {}).seen);
  const weight = numOrNull(body.weight, 2000), sealNo = clean(body.seal, 40);
  const done = body.finish === true;
  if (done) {
    const miss = [];
    if (unseen.length) miss.push(`${unseen.length} line${unseen.length === 1 ? '' : 's'} not ticked`);
    if (!(weight > 0)) miss.push('the weight'); if (!sealNo) miss.push('the seal number');
    if (miss.length) return { status: 400, error: 'Can\u2019t seal yet: ' + miss.join(', ') + '.' };
  } else if (Number.isNaN(weight)) return { status: 400, error: 'Check the weight' };
  const changed = [];
  for (const i of p.items) {
    const l = byN.get(i.n); if (!l) continue;
    const qty = 'qty' in l ? numOrNull(l.qty, 1e5) : numF(i.qty);
    if (Number.isNaN(qty)) return { status: 400, error: `Check the quantity for "${i.item}"` };
    if (qty !== numF(i.qty)) changed.push({ n: i.n, item: i.item, was: numF(i.qty), now: qty });
    await sql(`update gl_package_item set seen=$3, qty=$4 where package_id=$1 and n=$2`, [id, i.n, !!l.seen, qty]);
  }
  let n = p.items.reduce((m, i) => Math.max(m, i.n), 0);
  for (const a of added) await sql(`insert into gl_package_item (package_id, n, item, qty, unit, added_by, seen) values ($1,$2,$3,$4,$5,'shipper',true)`, [id, ++n, a.item, a.qty, a.unit]);
  const status = done ? 'sealed' : 'checked';
  await sql(`update gl_package set status=$2, shipper=$3, checked_by=$4, checked_at=now(), weight_lb=$5, seal=$6, updated=now() where id=$1`,
    [id, status, role === 'owner' ? (p.shipper || who.org) : who.org, who.email, Number.isNaN(weight) ? null : weight, sealNo || null]);
  await event(sql, id, who, done ? 'sealed' : 'checked', { added: added.length, changed, weight, seal: sealNo || null });
  return { status: 200, ok: true, package: view(await load(sql, id), role) };
}

// ---------- lists
async function list(sql, who, q) {
  const role = roleOf(who);
  if (!['shipper', 'customs', 'owner'].includes(role)) return { status: 403, error: 'Not available for this account' };
  const where = [], args = [];
  if (role === 'shipper') { args.push(who.org); where.push(`shipper=$${args.length}`); }
  if (q.status) { args.push(String(q.status)); where.push(`status=$${args.length}`); }
  if (q.search) { args.push('%' + nameKey(q.search) + '%'); where.push(`(receiver_key like $${args.length} or id like $${args.length})`); }
  const rows = await sql(`select id from gl_package ${where.length ? 'where ' + where.join(' and ') : ''} order by updated desc limit 200`, args);
  const out = [];
  for (const r of rows) out.push(view(await load(sql, r.id), role));
  return { status: 200, ok: true, packages: out };
}

// ---------- customs: flag for examination
async function flag(sql, who, body) {
  const role = roleOf(who), id = parseId(body.ref);
  if (!['customs', 'owner'].includes(role)) return { status: 403, error: 'Only Customs can flag a package' };
  if (!id) return { status: 400, error: 'That isn\u2019t a Green Lane package number' };
  const r = await sql(`update gl_package set exam=$2, updated=now() where id=$1 returning id`, [id, body.exam !== false]);
  if (!r.length) return { status: 404, error: 'No package with that number' };
  await event(sql, id, who, body.exam !== false ? 'exam-flag' : 'exam-clear', null);
  return { status: 200, ok: true };
}

// ---------- a batch's waybills against the register (barrel agencies, forwarders, Customs)
// houses: [{key, bol_reference, consignee, marks}]. In order: the waybill already on a package; a GL number in the marks;
// the receiver's name alone, which is only a suggestion to confirm (two people can share a name).
async function match(sql, who, houses) {
  const role = roleOf(who);
  if (role === 'public') return { status: 401, error: 'Sign in first' };
  const res = {};
  for (const h of (Array.isArray(houses) ? houses : []).slice(0, 2000)) {
    const key = String(h.key || ''); if (!key) continue;
    let p = null, by = null;
    const bol = clean(h.bol_reference, 40);
    if (bol) { const r = await sql(`select id from gl_package where waybill=$1 and status <> 'registered' limit 2`, [bol]); if (r.length === 1) { p = r[0].id; by = 'waybill'; } }
    if (!p) { const m = String(h.marks || '').toUpperCase().match(/GL[-\s]?([2-9A-HJKMNP-TV-Z]{3})[-\s]?([2-9A-HJKMNP-TV-Z]{3})/); const id = m && parseId(m[1] + m[2]);
      if (id && (await sql(`select id from gl_package where id=$1`, [id])).length) { p = id; by = 'marks'; } }
    if (!p && nameKey(h.consignee).length >= 5) {
      const r = await sql(`select id from gl_package where receiver_key=$1 and status in ('sealed','manifested') order by updated desc limit 3`, [nameKey(h.consignee)]);
      if (r.length) { p = r[0].id; by = r.length === 1 ? 'name' : 'name-several'; }
    }
    if (p) { const v = view(await load(sql, p), role === 'customs' || role === 'owner' ? role : 'company'); delete v.sender; res[key] = { by, confirm: by.startsWith('name'), package: v }; }
  }
  return { status: 200, ok: true, matches: res };
}

// the agency attaches a matched package to its waybill (fixing the waybill on the package) and records the shed
async function attach(sql, who, body) {
  const role = roleOf(who), id = parseId(body.ref);
  if (role === 'public' || role === 'shipper') return { status: 403, error: 'Not available for this account' };
  if (!id) return { status: 400, error: 'That isn\u2019t a Green Lane package number' };
  const bol = clean(body.waybill, 40), shed = clean(body.shed, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const p = (await sql(`select waybill from gl_package where id=$1`, [id]))[0];
  if (!p) return { status: 404, error: 'No package with that number' };
  if (p.waybill && bol && p.waybill !== bol) return { status: 409, error: `This package is already on waybill ${p.waybill}` };
  await sql(`update gl_package set waybill=coalesce(nullif($2,''), waybill), shed=coalesce(nullif($3,''), shed), status=case when status='sealed' then 'manifested' else status end, updated=now() where id=$1`, [id, bol, shed]);
  await event(sql, id, who, 'attached', { waybill: bol || null, shed: shed || null });
  return { status: 200, ok: true };
}

module.exports = { register, get, seal, list, flag, match, attach, parseId, check, label, shown, roleOf, PORTS, ALPH };
