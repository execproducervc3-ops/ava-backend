// "TT" as origin on goods sold from elsewhere: likely the T/T payment method read into the origin box.
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const ok = (m, c) => { c ? pass++ : fail++; console.log(c ? 'ok  ' : 'FAIL', m); };
const d = (seller, origin, acks = {}) => ({ invoice: { number: 'INV 1', date: '2026-07-20', currency: 'USD', incoterm: 'CFR', seller: { name: 'Test Motors', country: seller }, buyer: { name: 'Test Importer' }, charges: {},
  lines: [{ description: 'Used car parts', quantity: 1, unit_price: 500, amount: 500, origin }] }, transport: { kind: 'bl', number: 'BL1', carrier: 'TEST LINE', flight_or_vessel: 'TEST VESSEL', nationality: 'VC' },
  consigneeCode: 'T0000001', exchangeRate: 2.717, items: [{ code: '87089900000', source: 'broker', confidence: 1 }], acks });
const has = (p, re) => p.checks.some(c => re.test(c.msg));
ok('JP seller, origin TT: asks whether TT is the payment method', has(gl.prepare(d('JP', 'TT')), /telegraphic transfer/));
ok('...and offers the seller\'s country as the origin', gl.prepare(d('JP', 'TT')).checks.find(c => /telegraphic/.test(c.msg)).fix.value === 'JP');
ok('TT seller, origin TT: no question', !has(gl.prepare(d('TT', 'TT')), /telegraphic transfer/));
ok('JP seller, origin JP: no question', !has(gl.prepare(d('JP', 'JP')), /telegraphic transfer/));
ok('confirmed as Trinidad: the question goes', !has(gl.prepare(d('JP', 'TT', { ttorigin0: true })), /telegraphic transfer/));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
