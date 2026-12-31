// Barrel register (packages): the real handler, a stand-in for Netlify Blobs, and a real Postgres (PGlite) with the
// production schema. Sender registers (no sign-in), shipper checks and seals and only then gets the codes, Customs looks
// up and flags, an agency matches its batch's waybills. Each side sees only what it should. Run: node tests/packages.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'pkg-test';
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; if (!c) out.push(`FAIL ${n}${info ? ' — ' + String(info).slice(0, 400) : ''}`); };

const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k),
  list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).sort().map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js'), DB = require('../netlify/functions/greenlane-db.js'), P = require('../netlify/functions/greenlane-packages.js');
const { handler } = require('../netlify/functions/greenlane.js');
const OWNER = { 'x-gl-pass': 'owner-test' };
let ipN = 0;
const call = async (action, body, q = {}, h = {}) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers: { 'x-nf-client-connection-ip': h.ip || '10.0.0.' + (ipN % 200), ...h }, body: body ? JSON.stringify(body) : null }); return { status: r.statusCode, ...JSON.parse(r.body) }; };

const sender = (over = {}) => ({ sender: { name: 'John Smith', phone: '+1 718 555 0100', email: 'john@example.com', country: 'USA', shipper: 'Brooklyn Barrels' },
  receiver: { name: 'Mary Joseph', phone: '784 555 0101', address: 'Lowmans Hill', port: 'Port Elizabeth, Bequia' }, kind: 'barrel', marks: 'MARY JOSEPH BEQUIA',
  items: [{ item: 'Rice', qty: 20, unit: 'lb', value: 18 }, { item: 'Corned beef', qty: 12, unit: 'can', value: 30, tariff: '16025000' }, { item: '', qty: 3 }, { item: 'T-shirts', qty: 6, unit: 'each' }],
  declared: true, ...over });

(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const pg = new PGlite({ extensions: { pg_trgm } });
  await pg.exec('create role anon; create role authenticated;');
  await pg.exec(fs.readFileSync(path.join(__dirname, '../tools/greenlane-db/schema.sql'), 'utf8'));
  DB._test.setSql(async (text, params) => (await pg.query(text, params)).rows);

  const st = gl.store(fakeStore);
  for (const [name, plan] of [['Brooklyn Barrels', 'shipper'], ['Queens Shipping', 'shipper'], ['SVG Customs', 'customs'], ['Harbour Agency', 'enterprise']]) await A.createOrg(st, { role: 'owner' }, { name, plan });
  const mk = async (org, email) => { const u = await A.createUser(st, { role: 'owner' }, { org, email, name: email, role: 'admin' }); const s = await A.signIn(st, email, u.tempPassword);
    await call('password', { old: u.tempPassword, new: 'Correct-horse-9' }, {}, { 'x-gl-session': s.token }); const s2 = await A.signIn(st, email, 'Correct-horse-9'); return { 'x-gl-session': s2.token }; };
  const SHIP = await mk('brooklyn-barrels', 'checker@brooklyn.test'), SHIP2 = await mk('queens-shipping', 'staff@queens.test');
  const CUS = await mk('svg-customs', 'officer@customs.test'), AG = await mk('harbour-agency', 'clerk@harbour.test');

  // ---- numbers and codes
  ok('code round trip', P.parseId(P.label('ABC234')) === 'ABC234');
  ok('typed number', P.parseId('gl-abc-234') === 'ABC234' && P.parseId('ABC 234') === 'ABC234');
  ok('bad check refused', P.parseId('GLB1*ABC234*ZZ') === null);
  ok('letters not in the alphabet refused', P.parseId('GL-AB0-I1O') === null);

  // ---- sender registers: no sign-in, number only, no codes
  const r1 = await call('pkgRegister', sender());
  ok('register works', r1.status === 200 && /^GL-[2-9A-Z]{3}-[2-9A-Z]{3}$/.test(r1.number), JSON.stringify(r1));
  ok('register gives no codes', !('label' in r1));
  const miss = await call('pkgRegister', sender({ items: [], declared: false, receiver: { name: '' } }));
  ok('register checks required fields', miss.status === 400 && /at least one item/.test(miss.error) && /declaration/.test(miss.error) && /receiver's name/.test(miss.error), miss.error);
  const badQty = await call('pkgRegister', sender({ items: [{ item: 'Rice', qty: 'lots' }] }));
  ok('register checks quantities', badQty.status === 400, JSON.stringify(badQty));
  const html = await call('pkgRegister', sender({ items: [{ item: '<script>alert(1)</script>', qty: 1 }], sender: { name: 'A\u0000B', phone: '1', country: 'USA', shipper: 'X' } }));
  ok('odd text is stored as text', html.status === 200);
  // the daily cap per connection
  let capped = null; for (let i = 0; i < 30 && !capped; i++) { const r = await call('pkgRegister', sender(), {}, { ip: '9.9.9.9' }); if (r.status === 429) capped = i; }
  ok('daily cap per connection', capped === 25, capped);
  const other = await call('pkgRegister', sender(), {}, { ip: '9.9.9.10' });
  ok('cap is per connection', other.status === 200);

  // ---- nobody signed in can read anything
  const anon = await call('pkgGet', null, { ref: r1.number });
  ok('public cannot look up', anon.status === 401);

  // ---- shipper: look up, check, seal
  const g = await call('pkgGet', null, { ref: r1.number }, SHIP);
  ok('shipper looks up by number', g.status === 200 && g.package.items.length === 3 && g.package.receiver.port === 'Port Elizabeth, Bequia' && g.package.receiver.portCode === 'VCBQU', JSON.stringify(g).slice(0, 300));
  ok('shipper sees sender phone', g.package.sender.phone === '+1 718 555 0100');
  ok('no codes before sealing', !g.package.label);
  const lines = g.package.items.map(i => ({ n: i.n, seen: true, qty: i.qty }));
  const early = await call('pkgSeal', { ref: r1.number, lines: lines.slice(0, 2), weight: 85, seal: 'S-1001', finish: true }, {}, SHIP);
  ok('will not seal with a line unticked', early.status === 400 && /1 line not ticked/.test(early.error), early.error);
  const noSeal = await call('pkgSeal', { ref: r1.number, lines, weight: 85, finish: true }, {}, SHIP);
  ok('will not seal without a seal number', noSeal.status === 400 && /seal number/.test(noSeal.error));
  const part = await call('pkgSeal', { ref: r1.number, lines: lines.slice(0, 1) }, {}, SHIP);
  ok('progress can be saved', part.status === 200 && part.package.status === 'checked' && part.package.shipper === 'brooklyn-barrels');
  ok('checked gives the codes', part.package.label === P.label(part.package.id));
  // another shipper can't take it over once checked
  const steal = await call('pkgGet', null, { ref: r1.number }, SHIP2);
  ok('another shipper is kept out', steal.status === 403);
  lines[0].qty = 18;
  const sealed = await call('pkgSeal', { ref: P.label(P.parseId(r1.number)), lines, added: [{ item: 'Hair dryer', qty: 1 }], weight: 85, seal: 'S-1001', finish: true }, {}, SHIP);
  ok('seals when complete (by scanned code)', sealed.status === 200 && sealed.package.status === 'sealed' && sealed.package.seal === 'S-1001' && sealed.package.weight === 85, JSON.stringify(sealed).slice(0, 300));
  const added = sealed.package.items.find(i => i.item === 'Hair dryer');
  ok('added item marked as the shipper\'s', added && added.addedBy === 'shipper' && added.seen);
  ok('quantity change kept', sealed.package.items[0].qty === 18);
  const again = await call('pkgSeal', { ref: r1.number, lines, weight: 1, seal: 'X', finish: true }, {}, SHIP);
  ok('sealed package cannot be changed', again.status === 409);
  const ev = await pg.query(`select action, who, data from gl_package_event where package_id=$1 order by id`, [P.parseId(r1.number)]);
  const sealEv = ev.rows.find(e => e.action === 'sealed');
  ok('who sealed it is recorded', sealEv && sealEv.who === 'checker@brooklyn.test' && sealEv.data.changed[0].was === 20 && sealEv.data.changed[0].now === 18, JSON.stringify(ev.rows));
  const sl = await call('pkgList', null, {}, SHIP), sl2 = await call('pkgList', null, {}, SHIP2);
  ok('shipper lists its own only', sl.packages.length === 1 && sl2.packages.length === 0, sl.packages.length + '/' + sl2.packages.length);

  // ---- an agency matches its batch, then attaches waybill and shed
  const houses = [{ key: 'h1', bol_reference: 'SWP-0042', consignee: 'MARY JOSEPH', marks: 'as addressed' },
    { key: 'h2', bol_reference: 'SWP-0043', consignee: 'Nobody Here', marks: r1.number.replace(/-/g, ' ') },
    { key: 'h3', bol_reference: 'SWP-0044', consignee: 'Peter Pan', marks: '' }];
  const m = await call('pkgMatch', { houses }, {}, AG);
  ok('match by name needs confirming', m.matches.h1 && m.matches.h1.by === 'name' && m.matches.h1.confirm === true, JSON.stringify(m.matches.h1 || {}).slice(0, 200));
  ok('match by GL number in the marks', m.matches.h2 && m.matches.h2.by === 'marks' && !m.matches.h2.confirm);
  ok('no match stays empty', !m.matches.h3);
  ok('agency does not get the sender', m.matches.h2 && !('sender' in m.matches.h2.package));
  const at = await call('pkgAttach', { ref: r1.number, waybill: 'SWP-0042', shed: 'tshed' }, {}, AG);
  ok('agency attaches waybill and shed', at.status === 200);
  const m2 = await call('pkgMatch', { houses: [{ key: 'x', bol_reference: 'SWP-0042', consignee: '' }] }, {}, AG);
  ok('then matches by waybill', m2.matches.x && m2.matches.x.by === 'waybill' && m2.matches.x.package.shed === 'TSHED' && m2.matches.x.package.status === 'manifested', JSON.stringify(m2).slice(0, 300));
  const clash = await call('pkgAttach', { ref: r1.number, waybill: 'OTHER-1' }, {}, AG);
  ok('a package keeps its waybill', clash.status === 409);
  ok('agency cannot open packages directly', (await call('pkgGet', null, { ref: r1.number }, AG)).status === 403);

  // ---- Customs: looks up anything, flags, lists everything; cannot seal
  const cg = await call('pkgGet', null, { ref: r1.number }, CUS);
  ok('customs looks up', cg.status === 200 && cg.package.items.length === 4);
  ok('customs cannot seal', (await call('pkgSeal', { ref: r1.number, lines }, {}, CUS)).status === 403);
  ok('customs flags for exam', (await call('pkgFlag', { ref: r1.number }, {}, CUS)).status === 200 && (await call('pkgGet', null, { ref: r1.number }, CUS)).package.exam === true);
  ok('shipper cannot flag', (await call('pkgFlag', { ref: r1.number }, {}, SHIP)).status === 403);
  const cl = await call('pkgList', null, { search: 'mary' }, CUS);
  ok('customs lists all', cl.status === 200 && cl.packages.length >= 27, cl.packages && cl.packages.length);

  // ---- shipper and customs accounts can't use the rest of Green Lane
  ok('shipper kept out of entries', (await call('list', null, {}, SHIP)).status === 403);
  ok('customs kept out of entries', (await call('list', null, {}, CUS)).status === 403);
  ok('agency still has its entries', (await call('list', null, {}, AG)).status === 200);

  // ---- weight check: a list of clothes that weighs like a set of rims gets flagged; an honest barrel doesn't
  const wc1 = P.weightCheck('barrel', [{ item: 'T-shirts', qty: 20, unit: 'each' }, { item: 'Jeans', qty: 6, unit: 'each' }], 140);
  ok('heavy barrel of clothes flagged', wc1.flag === 'heavier' && wc1.expected < 50, JSON.stringify(wc1));
  const wc2 = P.weightCheck('barrel', [{ item: 'Rice', qty: 20, unit: 'lb' }, { item: 'Canned tuna', qty: 24, unit: 'can' }, { item: 'T-shirts', qty: 10 }], 70);
  ok('honest barrel not flagged', wc2.flag === null, JSON.stringify(wc2));
  const wc3 = P.weightCheck('barrel', [{ item: 'Rice', qty: 100, unit: 'lb' }, { item: 'Flour', qty: 50, unit: 'lb' }], 40);
  ok('much lighter than its list flagged', wc3.flag === 'lighter', JSON.stringify(wc3));
  ok('no weight, no check', P.weightCheck('barrel', [], null) === null);
  const heavy = await call('pkgRegister', sender({ receiver: { name: 'Rim Hider', phone: '784 555 0199', port: 'Kingstown Port' }, items: [{ item: 'T-shirts', qty: 20 }, { item: 'Jeans', qty: 6 }] }));
  const hg = await call('pkgGet', null, { ref: heavy.number }, SHIP);
  const hs = await call('pkgSeal', { ref: heavy.number, lines: hg.package.items.map(i => ({ n: i.n, seen: true })), weight: 140, seal: 'S-2', finish: true }, {}, SHIP);
  ok('weight check saved at sealing', hs.package.weightCheck && hs.package.weightCheck.flag === 'heavier', JSON.stringify(hs.package.weightCheck));
  const cw = await call('pkgGet', null, { ref: heavy.number }, CUS);
  ok('customs sees the weight flag', cw.package.weightCheck && cw.package.weightCheck.flag === 'heavier');

  // ---- sailings: master bill, picked barrels, degroupage to Customs' schema
  const third = await call('pkgRegister', sender({ receiver: { name: 'Ann Baptiste', phone: '784 555 0102', address: 'Union Island', port: 'Union Island' } }));
  const tg = await call('pkgGet', null, { ref: third.number }, SHIP);
  await call('pkgSeal', { ref: third.number, lines: tg.package.items.map(i => ({ n: i.n, seen: true })), weight: 60, seal: 'S-3', finish: true }, {}, SHIP);
  const unsealed = await call('pkgRegister', sender()); await call('pkgGet', null, { ref: unsealed.number }, SHIP);
  const base = { masterBol: 'MAEU123456789', vessel: 'Caribbean Trader', voyage: 'CT-2651', container: 'MSKU 1234567', sails: '2026-12-20', loadPort: 'USNYC', dischPort: 'VCKTN' };
  const sNo = await call('pkgSailingSave', { ...base, masterBol: '', packages: [heavy.number] }, {}, SHIP);
  ok('sailing needs the master bill', sNo.status === 400 && /master bill/.test(sNo.error), sNo.error);
  const sBad = await call('pkgSailingSave', { ...base, packages: [heavy.number, unsealed.number] }, {}, SHIP);
  ok('only sealed barrels can be loaded', sBad.status === 400 && /isn't sealed yet/.test(sBad.error), sBad.error);
  const s2 = await call('pkgSailingSave', { ...base, packages: [heavy.number, third.number] }, {}, SHIP2);
  ok('another shipper cannot load them', s2.status === 400 && /wasn't checked by you/.test(s2.error), s2.error);
  const sv = await call('pkgSailingSave', { ...base, packages: [heavy.number, third.number] }, {}, SHIP);
  ok('sailing saved with the picked barrels', sv.status === 200 && sv.packages.length === 2 && sv.packages.every(p => p.status === 'loaded' && /^GL[2-9A-Z]{6}$/.test(p.waybill)), JSON.stringify(sv).slice(0, 300));
  ok('first barrel (already on a waybill) not picked here', !sv.packages.some(p => p.number === r1.number));
  const xr = await call('pkgSailingXml', null, { id: sv.id }, SHIP);
  ok('degroupage built', xr.status === 200 && xr.count === 2 && /^Degroupage_CT-2651\.xml$/.test(xr.file), JSON.stringify(xr).slice(0, 300));
  fs.writeFileSync('/tmp/pkg-degroupage.xml', xr.xml || '');
  const lint = require('child_process').spawnSync('xmllint', ['--noout', '--schema', path.join(__dirname, 'fixtures/Awbolds-SVG.xsd'), '/tmp/pkg-degroupage.xml'], { encoding: 'utf8' });
  ok('degroupage passes Customs\' Awbolds schema', lint.status === 0, lint.stderr);
  const MX = require('../public/greenlane/manifest-xml.js'), parsed = MX.parse(xr.xml || '');
  ok('Green Lane reads it back as a degroupage', parsed.kind === 'degroupage' && parsed.houses.length === 2, JSON.stringify(parsed).slice(0, 300));
  const segs = String(xr.xml || '').split('<Bol_segment>').slice(1), seg = segs.find(x => /Ann Baptiste/i.test(x)) || '';
  ok('unloading port is the container\'s, the island goes in the address', /<Place_of_unloading_code>VCKTN</.test(seg) && /<Consignee_address>UNION ISLAND, UNION ISLAND</.test(seg) && /<Place_of_loading_code>USNYC</.test(seg), seg.slice(0, 900));
  ok('master bill in the file', /<Reference_number>MAEU123456789<\/Reference_number>/.test(xr.xml) && /<Package_type_code>BA<\/Package_type_code>/.test(xr.xml) && /<Gross_mass>63\.5<\/Gross_mass>/.test(xr.xml), (xr.xml || '').slice(0, 600));
  // take one barrel off: it goes back to sealed, free for another container
  const sv2 = await call('pkgSailingSave', { ...base, id: sv.id, packages: [third.number] }, {}, SHIP);
  const back = await call('pkgGet', null, { ref: heavy.number }, SHIP);
  ok('a barrel taken off goes back to sealed', sv2.packages.length === 1 && back.package.status === 'sealed' && !back.package.waybill, JSON.stringify(back.package).slice(0, 200));
  ok('sailing list', (await call('pkgSailings', null, {}, SHIP)).sailings.length === 1 && (await call('pkgSailings', null, {}, SHIP2)).sailings.length === 0);
  ok('another shipper cannot read the sailing', (await call('pkgSailing', null, { id: sv.id }, SHIP2)).status === 403);
  ok('customs can read the sailing', (await call('pkgSailingXml', null, { id: sv.id }, CUS)).status === 200);

  // ---- the public API keys can't reach the tables
  const rls = await pg.query(`select relname from pg_class where relname like 'gl_package%' or relname = 'gl_sailing'`);
  const sec = await pg.query(`select relname, relrowsecurity from pg_class where relname in ('gl_package','gl_package_item','gl_sailing','gl_package_event')`);
  ok('row level security on every table', sec.rows.length === 4 && sec.rows.every(r => r.relrowsecurity), JSON.stringify(sec.rows) + rls.rows.length);

  // ---- a forwarder approved to receive barrels (the owner's "Receives barrels" switch)
  const fw = await call('pkgRegister', sender({ marks: 'FORWARDER TEST' }));
  ok('forwarder without the switch cannot open a barrel by number', (await call('pkgGet', null, { ref: fw.number }, AG)).status === 403);
  ok('forwarder without the switch cannot seal', (await call('pkgSeal', { ref: fw.number, lines: [] }, {}, AG)).status === 403);
  ok("a company admin cannot turn the switch on for itself", (await call('adminOrgUpdate', { id: 'harbour-agency', receivesBarrels: true }, {}, AG)).status >= 400 || !(await st.get('auth/org/harbour-agency')).receivesBarrels);
  ok('the owner turns it on', (await A.updateOrg(st, { role: 'owner' }, { id: 'harbour-agency', receivesBarrels: true })).ok && (await st.get('auth/org/harbour-agency')).receivesBarrels === true);
  const fg = await call('pkgGet', null, { ref: fw.number }, AG);
  ok('with the switch, the forwarder opens the barrel by number', fg.status === 200 && fg.package, JSON.stringify(fg).slice(0, 200));
  const fs1 = await call('pkgSeal', { ref: fw.number, lines: fg.package.items.map(i => ({ n: i.n, seen: true, qty: i.qty })), weight: 80, seal: 'F-1', finish: true }, {}, AG);
  ok('with the switch, the forwarder checks and seals', fs1.status === 200 && fs1.package && fs1.package.status === 'sealed', JSON.stringify(fs1).slice(0, 200));
  ok('another shipper cannot re-check a barrel the forwarder sealed', (await call('pkgSeal', { ref: fw.number, lines: [] }, {}, SHIP)).status >= 400);
  const fat = await call('pkgAttach', { ref: fw.number, waybill: 'FWD-0001' }, {}, AG);
  ok('the forwarder still matches its batch waybills to barrels', fat.status === 200, JSON.stringify(fat).slice(0, 200));
  await A.updateOrg(st, { role: 'owner' }, { id: 'harbour-agency', receivesBarrels: false });
  const fw2 = await call('pkgRegister', sender({ marks: 'FORWARDER TWO' }));
  ok('switched off again: no sealing', (await call('pkgSeal', { ref: fw2.number, lines: [] }, {}, AG)).status === 403);

  console.log(out.join('\n'));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
