// How the duty is paid (cash/cheque, or a prepayment account with its PRA number), the original or copy air waybill,
// and IM7 kept off IM4 entries. From a broker's answers, Dec 2026.  Run: node tests/payment.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const base = () => ({ invoice: { number: 'T-1', date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'SUPPLIER', country: 'US' }, buyer: { name: 'TEST IMPORTER' }, charges: {}, lines: [{ description: 'Claw hammer', quantity: 24, unit: 'EA', unit_price: 9, amount: 216, origin: 'CN' }] },
  transport: { kind: 'awb', identity: 'CARIBBEAN AIRLINES', nationality: 'TT', number: 'BQN2504', from: 'Aguadilla', pieces: 3, gross_kg: 410, freight: 310 }, manifest: { manifest_ref: '2026 38', bol_reference: 'BQN2504', packages: 3, package_code: 'PK', gross_kg: 410, location_code: 'AIACS', bol_nature: '23', consignee_code: 'C0000001' },
  consigneeCode: 'C0000001', exchangeRate: 2.717, acks: {}, overrides: {}, items: [{ code: '82052000000', source: 'broker', confidence: 1 }] });
const settle = d => { let p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true; return gl.prepare(d); };
const tag = (xml, t) => (xml.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1];

let d = base(), p = settle(d);
ok('cash or cheque by default: Mode_of_payment CASH, no PRA', tag(p.xml, 'Mode_of_payment') === 'CASH' && !tag(p.xml, 'Deffered_payment_reference'), tag(p.xml, 'Mode_of_payment'));
d = base(); d.payment = { mode: 'account' }; p = settle(d);
ok('prepayment account without its number: stop', p.checks.some(c => c.level === 'stop' && /PRA/.test(c.msg)) && !p.ready || p.stops > 0);
d = base(); d.payment = { mode: 'account', pra: ' PRA-0042 ' }; p = settle(d);
ok('prepayment account: ACCOUNT PAYMENT with the PRA number', tag(p.xml, 'Mode_of_payment') === 'ACCOUNT PAYMENT' && tag(p.xml, 'Deffered_payment_reference') === 'PRA-0042', p.xml.match(/<Deffered_payment_reference>[\s\S]{0,40}/)[0]);
ok('no stops otherwise', p.stops === 0, p.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' | '));
d = base(); p = settle(d);
ok('air waybill copy: BL07', /<Attached_document_code>BL07</.test(p.xml) && !/BL06/.test(p.xml));
d = base(); d.transport.original = true; p = settle(d);
ok('original air waybill: BL06', /<Attached_document_code>BL06</.test(p.xml) && !/BL07/.test(p.xml));
ok('scans listed for ASYCUDA\'s Attach tab', p.checks.some(c => /Attach tab: IV05 T-1, BL06 BQN2504/.test(c.msg)));
d = base(); d.procedure = { cpc: '7000', add: '000' }; p = settle(d);
ok('a warehousing (IM7) procedure for the whole entry: stop', p.checks.some(c => c.level === 'stop' && /IM7/.test(c.msg)));
console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
