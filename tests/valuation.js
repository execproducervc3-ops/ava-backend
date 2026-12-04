// Bill of sight: a Customs revaluation replaces only the vehicle's price; freight and insurance stay; BL01 attached.
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const ok = (m, c, i = '') => { c ? pass++ : fail++; console.log(c ? 'ok  ' : 'FAIL', m, c ? '' : i); };
const base = (val, extra = []) => ({ invoice: { number: 'SMPL-1', date: '2026-07-20', currency: 'USD', incoterm: 'CFR', seller: { name: 'Sample Exporter', country: 'JP' }, buyer: { name: 'Sample Auto' }, charges: {},
  lines: [{ description: 'Used Toyota Vitz', quantity: 1, amount: 5593, origin: 'JP', year: 2019, engine_cc: 990, fuel: 'gasoline', valuation: val, vehicle: { chassis: 'KSP130-0000000', engineNo: '1KR-0000000', make: 'TOYOTA', model: 'VITZ', colour: 'PEARL' } }, ...extra] },
  transport: { kind: 'bl', number: 'BL1', flight_or_vessel: 'SAMPLE CARRIER', nationality: 'MH' }, consigneeCode: 'S0000000', exchangeRate: 2.717, entryDate: '2026-07-28',
  items: [{ code: '87032190000', source: 'broker', confidence: 1 }, ...extra.map(() => ({ code: '40111000000', source: 'broker', confidence: 1 }))] });
const A = d => gl.prepare(d);
const p0 = A(base(undefined)), a0 = p0.assessment.items[0].assessment;
ok('not submitted: asks for the bill of sight', p0.checks.some(c => /not submitted yet/.test(c.msg)));
ok('no BL01 before approval', !/BILL OF SIGHT/.test(p0.xml));
const p1 = A(base({ status: 'approved', ref: 'BOS 1' }));
ok('approved: same taxes as the invoice', p1.assessment.items[0].assessment.total === a0.total);
ok('approved: BL01 on the entry with its reference', /<Attached_document_code>BL01<\/Attached_document_code>\s*<Attached_document_name>BILL OF SIGHT<\/Attached_document_name>\s*<Attached_document_reference>BOS 1</.test(p1.xml));
const p2 = A(base({ status: 'revalued', ref: 'BOS 1', valueXCD: 18000 })), a2 = p2.assessment.items[0].assessment;
ok('revalued: customs value = EC$18,000 + the same insurance', Math.abs(a2.customsValue - (18000 + a0.costsXCD.insurance)) < 0.005, `${a2.customsValue}`);
ok('revalued: insurance unchanged', a2.costsXCD.insurance === a0.costsXCD.insurance);
ok('revalued: duty follows the new value', Math.abs(a2.taxes.find(t => t.type === 'ICD').amount - Math.round(a2.customsValue * 25) / 100) < 0.011);
ok('revalued without a value: a stop', A(base({ status: 'revalued' })).checks.some(c => c.level === 'stop' && /value Customs gave/.test(c.msg)));
// with a second line, revaluing the car does not move the other line's share of freight
const two = (v) => { const d = base(v, [{ description: 'Tyres', quantity: 4, amount: 400, origin: 'JP' }]); d.invoice.charges.external_freight = 0; d.transport.freight = 600; d.invoice.incoterm = 'FOB'; return A(d); };
const t0 = two({ status: 'approved', ref: 'X' }).assessment.items[1].assessment, t1 = two({ status: 'revalued', ref: 'X', valueXCD: 25000 }).assessment.items[1].assessment;
ok('other line keeps its freight and insurance', JSON.stringify(t0.costsXCD) === JSON.stringify(t1.costsXCD) && t0.customsValue === t1.customsValue, JSON.stringify([t0.costsXCD, t1.costsXCD]));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
