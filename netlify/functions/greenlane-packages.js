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
  if (who.barrels) return 'shipper';   // a forwarder the owner approved to check and seal at its own warehouse
  return 'company';
}

// ---------- weight check: what the barrel should weigh from its list, against the shipper's scale. The estimates are
// rough (a "can" or a "pack" varies), so only a big gap is flagged: enough for, say, a set of rims under the clothes.
const TARE = { barrel: 20, drum: 20, crate: 15, suitcase: 10, box: 2, bag: 1, other: 5 };
const EACH = [[/rice|sugar|flour|cornmeal|oats/, 5], [/olive oil|cooking oil|\boil\b/, 3], [/detergent|softener|bleach|dishwashing/, 5], [/formula|powdered milk/, 1.5],
  [/juice/, 2], [/canned|corned|sardine|tuna|salmon|vienna|evaporated|condensed|beans|vegetables/, 0.8], [/pots|pans/, 3], [/appliance|microwave|blender|kettle/, 6],
  [/used clothing/, 10], [/jeans|pants|jacket|coat/, 1.5], [/shoe|sneaker|boot/, 2], [/slipper|sandal/, 1], [/t-shirt|shirt|blouse|dress|skirt|shorts|underwear|socks|clothes|uniform/, 0.5],
  [/toilet paper|paper towel/, 1], [/book/, 1], [/toy/, 1.5], [/sheet|towel|curtain/, 1.5], [/diaper/, 3], [/cereal|pasta|spaghetti|macaroni|crackers|cookies|biscuit|snack|chips/, 1]];
const PER_UNIT = { lb: 1, kg: 2.2046, case: 15, box: 5, bag: 5, pack: 2, bottle: 2, can: 0.8 };
function expectedLb(kind, items) {
  let lb = TARE[kind] || 5, guessed = 0;
  for (const i of items) {
    const q = Number(i.qty) > 0 ? Number(i.qty) : 1, name = String(i.item || '').toLowerCase();
    const each = (EACH.find(([re]) => re.test(name)) || [null, null])[1];
    let w;
    if (i.unit === 'lb' || i.unit === 'kg') w = q * PER_UNIT[i.unit];
    else if (i.unit === 'dozen') w = q * 12 * (each || 0.5);
    else if (i.unit === 'pair') w = q * (each || 1);
    else if (PER_UNIT[i.unit]) w = q * Math.max(PER_UNIT[i.unit], each || 0);
    else w = q * (each || 1);
    if (each == null && !['lb', 'kg'].includes(i.unit)) guessed++;
    lb += w;
  }
  return { lb: Math.round(lb), guessed };
}
function weightCheck(kind, items, measured) {
  if (!(Number(measured) > 0)) return null;
  const e = expectedLb(kind, items), m = Number(measured), gap = Math.round(m - e.lb);
  const flag = m > e.lb * 1.75 + 30 ? 'heavier' : (e.lb > 60 && m < e.lb * 0.4) ? 'lighter' : null;
  return { expected: e.lb, measured: m, gap, flag, guessedLines: e.guessed };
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
    weight: numF(p.weight_lb), weightCheck: p.weight_check || null, seal: p.seal, sailingId: p.sailing_id, checkedBy: p.checked_by, checkedAt: p.checked_at, shipper: p.shipper, waybill: p.waybill, shed: p.shed, exam: p.exam,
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
  const after = (await load(sql, id)).items;
  const wc = weightCheck(p.kind, after, Number.isNaN(weight) ? null : weight);
  await sql(`update gl_package set status=$2, shipper=$3, checked_by=$4, checked_at=now(), weight_lb=$5, seal=$6, weight_check=$7::jsonb, updated=now() where id=$1`,
    [id, status, role === 'owner' ? (p.shipper || who.org) : who.org, who.email, Number.isNaN(weight) ? null : weight, sealNo || null, wc ? JSON.stringify(wc) : null]);
  await event(sql, id, who, done ? 'sealed' : 'checked', { added: added.length, changed, weight, seal: sealNo || null, weightFlag: wc && wc.flag });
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
      const r = await sql(`select id from gl_package where receiver_key=$1 and status in ('sealed','loaded','manifested') order by updated desc limit 3`, [nameKey(h.consignee)]);
      if (r.length) { p = r[0].id; by = r.length === 1 ? 'name' : 'name-several'; }
    }
    if (p) { const v = view(await load(sql, p), role === 'customs' || role === 'owner' ? role : 'company'); delete v.sender; res[key] = { by, confirm: by.startsWith('name'), package: v }; }
  }
  return { status: 200, ok: true, matches: res };
}

// the agency attaches a matched package to its waybill (fixing the waybill on the package) and records the shed
async function attach(sql, who, body) {
  const role = roleOf(who), id = parseId(body.ref);
  if (role === 'public' || (role === 'shipper' && !who.barrels)) return { status: 403, error: 'Not available for this account' };
  if (!id) return { status: 400, error: 'That isn\u2019t a Green Lane package number' };
  const bol = clean(body.waybill, 40), shed = clean(body.shed, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const p = (await sql(`select waybill from gl_package where id=$1`, [id]))[0];
  if (!p) return { status: 404, error: 'No package with that number' };
  if (p.waybill && bol && p.waybill !== bol) return { status: 409, error: `This package is already on waybill ${p.waybill}` };
  await sql(`update gl_package set waybill=coalesce(nullif($2,''), waybill), shed=coalesce(nullif($3,''), shed), status=case when status in ('sealed','loaded') then 'manifested' else status end, updated=now() where id=$1`, [id, bol, shed]);
  await event(sql, id, who, 'attached', { waybill: bol || null, shed: shed || null });
  return { status: 200, ok: true };
}

// ---------- sailings: the shipper loads a container, enters the carrier's master bill and picks the sealed barrels in it.
// Each barrel becomes one house waybill; Green Lane builds the degroupage (Awbolds) to Customs' schema with the same
// builder the batch page uses (manifest-build.js, checked against Awbolds-SVG.xsd).
const PKG_CODE = { barrel: 'BA', drum: 'DR', crate: 'CR', suitcase: 'SU', box: 'BX', bag: 'BG', other: 'PK' };
const LOCODE = /^[A-Z]{2}[A-Z2-9]{3}$/;
async function sailingSave(sql, who, b) {
  const role = roleOf(who);
  if (!['shipper', 'owner'].includes(role)) return { status: 403, error: 'Only a shipper can load a sailing' };
  const sv = { vessel: clean(b.vessel, 60).toUpperCase(), voyage: clean(b.voyage, 17).toUpperCase(), container: clean(b.container, 20).toUpperCase().replace(/\s/g, ''),
    sails: /^\d{4}-\d{2}-\d{2}$/.test(String(b.sails || '')) ? String(b.sails) : null, load: clean(b.loadPort, 5).toUpperCase(), disch: clean(b.dischPort, 5).toUpperCase() || 'VCKTN',
    office: clean(b.office, 5).toUpperCase() || 'VCKTN', master: clean(b.masterBol, 17).toUpperCase() };
  const miss = [];
  if (!sv.master) miss.push('the master bill number'); if (!sv.voyage) miss.push('the voyage'); if (!sv.sails) miss.push('the sailing date');
  if (!LOCODE.test(sv.load)) miss.push('the loading port code (5 letters, e.g. USNYC)'); if (!LOCODE.test(sv.disch)) miss.push('the discharge port code (e.g. VCKTN)');
  if (miss.length) return { status: 400, error: 'Add ' + miss.join(', ') + '.' };
  const company = role === 'owner' ? (b.company || who.org) : who.org;
  let id = String(b.id || '').replace(/[^a-z0-9]/gi, '');
  if (id) { const s = (await sql(`select company from gl_sailing where id=$1`, [id]))[0]; if (!s) return { status: 404, error: 'No such sailing' }; if (s.company !== company && role !== 'owner') return { status: 403, error: 'Not your sailing' }; }
  else id = 's' + Date.now().toString(36) + require('crypto').randomBytes(2).toString('hex');
  // the barrels picked for this container: sealed, this shipper's, and not already on another sailing
  const want = [...new Set((Array.isArray(b.packages) ? b.packages : []).map(parseId).filter(Boolean))];
  if (!want.length) return { status: 400, error: 'Pick the barrels that went into this container.' };
  const rows = await sql(`select id, status, shipper, sailing_id, waybill from gl_package where id = any($1::text[])`, [want]);
  const bad = [];
  for (const pid of want) { const r = rows.find(x => x.id === pid);
    if (!r) bad.push(`${shown(pid)} isn't registered`); else if (['registered', 'checked'].includes(r.status) && (!r.shipper || r.shipper === company)) bad.push(`${shown(pid)} isn't sealed yet`);
    else if (role !== 'owner' && r.shipper !== company) bad.push(`${shown(pid)} wasn't checked by you`);
    else if (!['sealed', 'loaded'].includes(r.status)) bad.push(`${shown(pid)} has already gone`); else if (r.sailing_id && r.sailing_id !== id) bad.push(`${shown(pid)} is already on another sailing`); }
  if (bad.length) return { status: 400, error: bad.join('; ') + '.' };
  await sql(`insert into gl_sailing (id, company, vessel, voyage, container, sails, load_port, disch_port, master_bol, office) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    on conflict (id) do update set vessel=$3, voyage=$4, container=$5, sails=$6, load_port=$7, disch_port=$8, master_bol=$9, office=$10, updated=now()`,
    [id, company, sv.vessel, sv.voyage, sv.container, sv.sails, sv.load, sv.disch, sv.master, sv.office]);
  // barrels taken off this sailing go back to sealed; the ones on it get a house waybill (GL + number) unless they have one
  const off = await sql(`update gl_package set sailing_id=null, waybill=null, status='sealed', updated=now() where sailing_id=$1 and not (id = any($2::text[])) and status='loaded' returning id`, [id, want]);
  for (const r of off) await event(sql, r.id, who, 'unloaded', { sailing: id });
  for (const pid of want) {
    const r = rows.find(x => x.id === pid);
    if (r.sailing_id === id) continue;
    await sql(`update gl_package set sailing_id=$2, waybill=coalesce(waybill, $3), status='loaded', updated=now() where id=$1`, [pid, id, 'GL' + pid]);
    await event(sql, pid, who, 'loaded', { sailing: id, master: sv.master, container: sv.container });
  }
  return { status: 200, ok: true, id, ...(await sailingGet(sql, who, id)) };
}
async function sailingGet(sql, who, id) {
  const role = roleOf(who);
  const s = (await sql(`select * from gl_sailing where id=$1`, [String(id || '').replace(/[^a-z0-9]/gi, '')]))[0];
  if (!s) return { status: 404, error: 'No such sailing' };
  if (!['owner', 'customs'].includes(role) && s.company !== who.org) return { status: 403, error: 'Not your sailing' };
  const ids = await sql(`select id from gl_package where sailing_id=$1 order by waybill`, [s.id]);
  const packages = []; for (const r of ids) packages.push(view(await load(sql, r.id), role === 'customs' ? 'customs' : role));
  return { status: 200, ok: true, sailing: { id: s.id, vessel: s.vessel, voyage: s.voyage, container: s.container, sails: s.sails ? new Date(s.sails).toISOString().slice(0, 10) : null,
    loadPort: s.load_port, dischPort: s.disch_port, masterBol: s.master_bol, office: s.office }, packages };
}
// the degroupage: one Bol_segment per barrel, in Customs' Awbolds layout
function degroupageHouses(sailing, packages) {
  return packages.map((p, i) => {
    const items = p.items.map(it => `${it.qty != null ? it.qty : 1}${it.unit && it.unit !== 'each' ? ' ' + it.unit : ''} ${it.item}`).join(', ');
    return { bol_reference: p.waybill, line_number: i + 1, exporter: p.sender.name, exporter_address: p.sender.country || '', departure_code: sailing.loadPort,
      // the port is where the container is unloaded (Kingstown on brokers' own bills of sight); the island the barrel goes on
      // to rides in the consignee's address, as on those forms
      unloading_code: sailing.dischPort, consignee: p.receiver.name,
      consignee_address: [p.receiver.address, p.receiver.portCode && p.receiver.portCode !== sailing.dischPort ? p.receiver.port : ''].filter(Boolean).join(', ').toUpperCase().slice(0, 200),
      package_code: PKG_CODE[p.kind] || 'PK', packages: 1, gross_kg: Math.round((p.weight || 0) * 0.45359237 * 10) / 10,
      marks: `${p.number}${p.marks ? ' ' + p.marks : ''}`.toUpperCase().slice(0, 200), description: ('PERSONAL EFFECTS: ' + items).toUpperCase().slice(0, 240),
      location_code: p.shed || '', freight: 0, freight_currency: 'USD', freight_terms: 'PP' };
  });
}
async function sailingXml(sql, who, id) {
  const g = await sailingGet(sql, who, id); if (!g.ok) return g;
  const MB = require('../../public/greenlane/manifest-build.js'), s = g.sailing;
  const r = MB.buildDegroupage({ office: s.office, voyage: s.voyage, date: s.sails, reference: s.masterBol, loading: s.loadPort, unloading: s.dischPort }, degroupageHouses(s, g.packages));
  if (r.error) return { status: 400, error: r.error.join('; ') };
  for (const p of g.packages) await event(sql, p.id, who, 'degroupage', { sailing: s.id });
  return { status: 200, ok: true, xml: r.xml, count: r.count, file: `Degroupage_${(s.voyage || s.masterBol).replace(/[^A-Z0-9-]/gi, '')}.xml` };
}
async function sailingList(sql, who) {
  const role = roleOf(who);
  if (!['shipper', 'owner', 'customs'].includes(role)) return { status: 403, error: 'Not available for this account' };
  const rows = role === 'shipper' ? await sql(`select s.*, (select count(*) from gl_package p where p.sailing_id=s.id)::int n from gl_sailing s where company=$1 order by created desc limit 100`, [who.org])
    : await sql(`select s.*, (select count(*) from gl_package p where p.sailing_id=s.id)::int n from gl_sailing s order by created desc limit 100`);
  return { status: 200, ok: true, sailings: rows.map(s => ({ id: s.id, vessel: s.vessel, voyage: s.voyage, container: s.container, masterBol: s.master_bol, sails: s.sails ? new Date(s.sails).toISOString().slice(0, 10) : null, barrels: s.n })) };
}

module.exports = { sailingSave, sailingGet, sailingXml, sailingList, weightCheck, expectedLb, register, get, seal, list, flag, match, attach, parseId, check, label, shown, roleOf, PORTS, ALPH };
