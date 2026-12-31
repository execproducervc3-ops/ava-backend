// Green Lane Miami: receiving, pre-alert matching, the value sense-check, air or sea rules, the Bill of Sight cut-off,
// one-box search, signed labels, booking onto a master, and that the booked waybills make a degroupage Customs accepts.
// Run: node tests/miami.js
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
process.env.GL_SESSION_SECRET = 'test-secret';
const M = require('../netlify/functions/greenlane-miami.js');
const VC = require('../public/greenlane/value-check.js');
const MB = require('../public/greenlane/manifest-build.js');
const XF = require('../public/greenlane/xfzb.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
// a store with etags, like Netlify Blobs: setIf refuses a stale write
const mem = new Map(); let ver = 0;
const st = {
  get: async k => mem.has(k) ? JSON.parse(mem.get(k).v) : null,
  set: async (k, v) => { mem.set(k, { v: JSON.stringify(v), e: 'e' + (++ver) }); },
  getMeta: async k => mem.has(k) ? { data: JSON.parse(mem.get(k).v), etag: mem.get(k).e } : { data: null, etag: null },
  setIf: async (k, v, o) => { const cur = mem.get(k); if (o && o.etag ? (!cur || cur.e !== o.etag) : !!cur) return { modified: false }; mem.set(k, { v: JSON.stringify(v), e: 'e' + (++ver) }); return { modified: true }; },
};
const clerk = { email: 'clerk@test', role: 'broker', org: 'swiftpac' }, admin = { email: 'boss@test', role: 'admin', org: 'swiftpac' }, other = { email: 'x@test', role: 'admin', org: 'other' };

(async () => {
  // value sense-check
  ok('no value → none', VC.check({ lines: [], total: null }).level === 'none');
  ok('a US$20 laptop is flagged', VC.check({ lines: [{ desc: 'Laptop 15.6in', qty: 1, value: 20 }] }).level === 'check');
  ok('a US$450 laptop is fine', VC.check({ lines: [{ desc: 'Laptop 15.6in', qty: 1, value: 450 }] }).level === 'ok');
  ok('4 tyres at US$60 total is flagged', VC.check({ lines: [{ desc: 'Car tyre 205/55R16', qty: 4, value: 60 }] }).level === 'check');
  ok('heavy and cheap is flagged', VC.check({ total: 10, kg: 30 }).level === 'check');
  ok('ordinary clothing is fine', VC.check({ lines: [{ desc: 'Cotton T-shirt', qty: 3, value: 36 }], kg: 1 }).level === 'ok');

  // rules
  ok('a broker cannot change the rules', (await M.rulesSet(st, clerk, { rules: { prefix: 'X' } })).status === 403);
  const rs = await M.rulesSet(st, admin, { rules: { prefix: 'spxt', next: 41901, airMaxKg: 30, cutoff: 'booking' } });
  ok('admin sets prefix, numbering, air limit, cut-off', rs.ok && rs.rules.prefix === 'SPXT' && rs.rules.next === 41901 && rs.rules.airMaxKg === 30);

  // a pre-alert before the package arrives
  const a1 = await M.prealert(st, clerk, { suite: 'spx 1801', tracking: '1Z999AA10123456784', store: 'Riverbend Online Market (TEST)', name: 'Natasha Quashie', phone: '+1 784 555 0101', lines: [{ desc: 'Running shoes', qty: 1, value: 64 }] });
  ok('pre-alert saved, waiting for its package', a1.ok && !a1.pkg && a1.prealert.value === 64);
  ok('a pre-alert with no contents or value is refused', (await M.prealert(st, clerk, { suite: 'SPX 1802' })).status === 400);

  // receiving: matched by tracking number
  const r1 = await M.receive(st, clerk, { tracking: '1Z999AA10123456784', suite: 'SPX 1801', kg: 1.4, pieces: 1, pkg: 'bx' });
  const p1 = r1.pkg;
  ok('received and matched to the pre-alert', r1.ok && p1.prealertId === a1.prealert.id && p1.valueSource === 'prealert' && p1.value === 64);
  ok('name and phone come from the pre-alert', p1.customer.name === 'Natasha Quashie' && /0101/.test(p1.customer.phone));
  ok('light package goes by air', p1.route === 'air');
  ok('pre-alerted package is not Bill of Sight', p1.bos && p1.bos.on === false);
  ok('label is signed and parses back', M.parseRef('swiftpac', p1.label).id === p1.id && M.parseRef('swiftpac', p1.label).signed);
  ok("another company's label is refused", !!M.parseRef('other', p1.label).error);
  ok("another company can't open it", (await M.get(st, other, p1.id)).status === 404);

  // receiving with nothing declared: Bill of Sight waits for the booking cut-off
  const p2 = (await M.receive(st, clerk, { tracking: 'TBA308811223344', suite: 'SPX 1814', name: 'Kevon Cato', kg: 3.2, description: 'Kitchen items' })).pkg;
  ok('nothing declared: value none, Bill of Sight pending', p2.valueSource === 'none' && p2.check.level === 'none' && p2.bos.on === false && p2.bos.pending);
  // heavy one goes by sea
  const p3 = (await M.receive(st, clerk, { tracking: '9400111899223344556677', suite: 'SPX 1820', name: 'Juliet Charles', kg: 48, lines: [{ desc: 'Car tyre 205/55R16', qty: 4, value: 80 }] })).pkg;
  ok('48 kg goes by sea under the 30 kg rule', p3.route === 'sea' && /30 kg/.test(p3.routeWhy));
  ok('clerk-declared tyres at US$80 for 4 are flagged', p3.valueSource === 'clerk' && p3.check.level === 'check');
  // a pre-alert after the package is in: attaches to it
  const a2 = await M.prealert(st, clerk, { tracking: 'TBA308811223344', lines: [{ desc: 'Non-stick frying pan', qty: 1, value: 32 }, { desc: 'Knife set', qty: 1, value: 41 }] });
  ok('late pre-alert attaches to the waiting package', a2.ok && a2.pkg && a2.pkg.id === p2.id && a2.pkg.value === 73 && a2.pkg.valueSource === 'prealert');
  // one with nothing, to fall to Bill of Sight at booking
  const p4 = (await M.receive(st, clerk, { tracking: 'SHEIN-GSH88123', suite: 'SPX 1829', name: 'Marlon King', kg: 0.9 })).pkg;
  // a clerk's choice
  const p5 = (await M.receive(st, clerk, { tracking: 'HDX-441', suite: 'SPX 1833', name: 'Felicia Joseph', kg: 2, route: 'sea' })).pkg;
  ok("clerk's route wins over the rules", p5.route === 'sea' && p5.routeSet);
  const u5 = await M.update(st, clerk, { id: p5.id, route: 'auto' });
  ok('back to automatic: air again', u5.ok && u5.pkg.route === 'air');

  // search: one box
  const S = async qq => (await M.search(st, clerk, { q: qq })).rows.map(r => r.id);
  ok('by label', (await S(p1.label))[0] === p1.id);
  ok('by tracking number', (await S('1Z999AA10123456784')).includes(p1.id));
  ok('by suite', (await S('spx 1814')).includes(p2.id));
  ok('by name', (await S('quashie')).includes(p1.id));
  ok('by phone', (await S('784 555 0101')).includes(p1.id));
  const cnt = (await M.search(st, clerk, {})).counts;
  ok('counts: 5 received, 1 to check', cnt.received === 5 && cnt.check >= 1, JSON.stringify(cnt));

  // booking: air packages onto a master
  const mixed = await M.book(st, clerk, { ids: [p1.id, p3.id], mode: 'air', master: '999-55501261', voyage: 'spx 501' });
  ok('sea package refused on an air booking', mixed.status === 409 && mixed.wrong.includes(p3.id));
  const bk = await M.book(st, clerk, { ids: [p1.id, p2.id, p4.id, p5.id], mode: 'air', master: '999-55501261', voyage: 'spx 501', date: '2027-01-14' });
  ok('booked 4 packages', bk.ok && bk.houses.length === 4, JSON.stringify(bk.error || ''));
  ok('house waybills numbered from the rules', bk.houses.map(h => h.bol_reference).join(',') === 'SPXT41901,SPXT41902,SPXT41903,SPXT41904');
  ok('packages with nothing declared are Bill of Sight at the cut-off', bk.bos.length === 2 && bk.houses.find(h => h.miami.id === p4.id).miami.bos && bk.houses.find(h => h.miami.id === p5.id).miami.bos && !bk.houses.find(h => h.miami.id === p2.id).miami.bos);
  ok('declared value and contents travel onto the waybill', bk.houses[0].value === 64 && /RUNNING SHOES/.test(bk.houses[0].description));
  ok('next booking continues the numbering', (await M.rulesGet(st, admin)).next === 41905);
  ok('a booked package cannot be booked again', (await M.book(st, clerk, { ids: [p1.id], mode: 'air', master: 'X' })).status === 409);
  ok('weight cannot change after booking', (await M.update(st, clerk, { id: p1.id, kg: 9 })).status === 409);
  const p4b = (await M.get(st, clerk, p4.id)).pkg;
  ok('package shows its house waybill and Bill of Sight', p4b.status === 'booked' && p4b.hawb === 'SPXT41903' && p4b.bos.on && p4b.bos.auto);
  ok('linked to the batch', (await M.linked(st, clerk, { batchId: 'b123', ids: bk.houses.map(h => h.miami.id) })).linked === 4 && (await M.get(st, clerk, p1.id)).pkg.batchId === 'b123');

  // the booking and its manifest
  ok('booking saved with the manifest totals', bk.bookingId && (await M.bookings(st, clerk)).rows[0].id === bk.bookingId);
  const b0 = await M.booking(st, clerk, bk.bookingId, null);
  ok('booking view: 4 houses, not yet checked against the master', b0.ok && b0.booking.houses.length === 4 && b0.check.level === 'none');
  ok('wrong pieces against the master is flagged', (await M.bookingSet(st, clerk, { id: bk.bookingId, masterPieces: 9, masterKg: bk.totals.kg })).check.level === 'check');
  ok('matching pieces and weight add up', (await M.bookingSet(st, clerk, { id: bk.bookingId, masterPieces: bk.totals.pieces, masterKg: bk.totals.kg + 0.2 })).check.level === 'ok');
  // once linked, the manifest follows the broker's batch (a corrected weight shows)
  await M.linked(st, clerk, { batchId: 'b123', ids: bk.houses.map(h => h.miami.id), bookingId: bk.bookingId });
  const bstore = { get: async k => k === 'batches/b123' ? { houses: bk.houses.map((h, i) => i === 0 ? { ...h, gross_kg: 2.0 } : h) } : null };
  const b1 = await M.booking(st, clerk, bk.bookingId, bstore);
  ok("manifest follows the broker's batch", b1.booking.from === 'batch' && b1.booking.houses[0].gross_kg === 2.0 && b1.booking.totals.kg !== bk.totals.kg);
  ok("another company can't open the booking", (await M.booking(st, other, bk.bookingId, null)).status === 404);
  // the booked waybills make a degroupage Customs' schema accepts, and XFZB files
  const x = MB.buildDegroupage({ office: 'VCAIA', voyage: bk.voyage, date: bk.date, reference: bk.master, loading: 'USMIA', unloading: 'VCAIA', shippingAgent: 'TESTIEF001' }, bk.houses);
  ok('degroupage builds from booked packages', x.ok, JSON.stringify(x.error || ''));
  try {
    const f = path.join(os.tmpdir(), `mi-${Date.now()}.xml`); fs.writeFileSync(f, x.xml);
    cp.execSync(`xmllint --noout --schema ${JSON.stringify(path.join(__dirname, 'fixtures/Awbolds-SVG.xsd'))} ${JSON.stringify(f)}`, { stdio: 'pipe' }); fs.unlinkSync(f);
    ok("valid against Customs' Awbolds-SVG.xsd", true);
  } catch (e) { ok("valid against Customs' Awbolds-SVG.xsd", false, String(e.stderr || e.message).slice(0, 300)); }
  const xf = XF.build(bk.houses[0], { mawb: '999-55501261', flight: 'SPX501', date: bk.date, loading: 'USMIA', unloading: 'VCAIA', sender: 'TESTFILER', carrier: '99' });
  ok('XFZB builds for a booked package', xf && xf.xml && /SPXT41901/.test(xf.xml), JSON.stringify(xf && xf.error || '').slice(0, 300));

  // two clerks at once: neither loses the other's package from the register
  const both = await Promise.all([M.receive(st, clerk, { tracking: 'RACE-A', suite: 'SPX 1901', kg: 1 }), M.receive(st, clerk, { tracking: 'RACE-B', suite: 'SPX 1902', kg: 1 })]);
  const rows = (await M.search(st, clerk, {})).rows.map(r => r.id);
  ok('simultaneous receiving keeps both in the register', both.every(r => rows.includes(r.pkg.id)));

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
