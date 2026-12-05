// Confirmations tied to a line follow it when lines move (found fuzzing real ASYCUDA entries, Dec 2026: taking
// line 2 out of an entry moved line 5's CARICOM certificate claim onto line 4). Run: node tests/line-acks.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const LA = require('../public/greenlane/line-acks.js');
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

// line 3 (index 2) removed: index 4 becomes 3
let a = LA.remap({ pref4: true, wt0: true, mdc2: true, alt4_8471: true, k1x9z: true, ispaid: true }, [0, 1, 3, 4]);
ok('a claim follows its line', a.pref3 === true && !a.pref4, JSON.stringify(a));
ok('a claim before the change stays put', a.wt0 === true);
ok("the removed line's confirmation goes", !('mdc2' in a) && !Object.keys(a).some(k => /^mdc/.test(k)));
ok("an alternative's suffix is kept", a.alt3_8471 === true);
ok('confirmations not tied to a line number are kept', a.k1x9z === true && a.ispaid === true);
// reorder and a new line
a = LA.remap({ pref0: true, pref2: true }, [2, -1, 0]);
ok('reordered: each claim with its own line, none on the new one', a.pref0 === true && a.pref2 === true && !a.pref1, JSON.stringify(a));
a = LA.remap({ pref1: true }, [-1, 0, 1]);
ok('a line added at the top pushes the claim down', a.pref2 === true && !a.pref1);
ok('no confirmations is fine', JSON.stringify(LA.remap(undefined, [0])) === '{}');

// every line-numbered id the engine uses is one remap knows
const src = require('fs').readFileSync(require.resolve('../netlify/functions/greenlane-core.js'), 'utf8');
const ids = [...new Set([...src.matchAll(/(?:id|ack): '([a-z]+)' \+ i\b/g)].map(m => m[1]))];
ok(`all ${ids.length} line-numbered check ids are covered`, ids.length > 5 && ids.every(p => LA.RE.test(p + '3') || LA.RE.test(p + '3_x')), ids.filter(p => !(LA.RE.test(p + '3') || LA.RE.test(p + '3_x'))).join());

// end to end: a CARICOM claim on the cheese line stays with the cheese after an earlier line is removed
const d = { invoice: { number: 'T', date: '2026-10-09', currency: 'TTD', incoterm: 'FOB', seller: { name: 'S', country: 'TT' }, buyer: { name: 'B' }, charges: { external_freight: 50 },
  lines: [{ description: 'Juice', quantity: 10, amount: 300, origin: 'TT', net_kg: 10 }, { description: 'Chocolate', quantity: 5, amount: 200, origin: 'TT', net_kg: 3 }, { description: 'Cream cheese', quantity: 4, amount: 280, origin: 'TT', net_kg: 5 }] },
  transport: { kind: 'bl', number: 'B1', identity: 'ADMIRAL BAY 3', nationality: 'VC', from: 'Port of Spain', gross_kg: 18 }, manifest: { manifest_ref: '2026 1', bol_reference: 'B1', packages: 1, package_code: 'PK', gross_kg: 18, location_code: 'KTNWH', departure_code: 'TTPOS' },
  consigneeCode: 'C0000001', exchangeRate: 0.4313, rates: { USD: 2.717 }, costCurrency: { external_freight: 'USD' }, acks: { pref2: true }, overrides: {},
  items: [{ code: '22021090900', source: 'broker', confidence: 1 }, { code: '18061000000', source: 'broker', confidence: 1 }, { code: '04069000900', source: 'broker', confidence: 1 }] };
const cheese = p => p.assessment.items.find(x => x.code === '04069000900' || x.description === 'Cream cheese');
const before = gl.prepare(JSON.parse(JSON.stringify(d)));
const e = JSON.parse(JSON.stringify(d)); const order = [1, 2]; e.invoice.lines = order.map(i => e.invoice.lines[i]); e.items = order.map(i => e.items[i]); e.acks = LA.remap(e.acks, order);
const after = gl.prepare(e);
const icd = p => (p.assessment.items[p.assessment.items.length - 1].assessment.taxes.find(t => t.type === 'ICD') || {}).amount || 0;
ok('the cheese line is still duty-free under its claim after line 1 goes', icd(before) === 0 && icd(after) === 0, `${icd(before)} / ${icd(after)}`);
ok('and the chocolate line did not pick up the claim', JSON.stringify(e.acks) === '{"pref1":true}', JSON.stringify(e.acks));

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
