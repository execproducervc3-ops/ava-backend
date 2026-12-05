// Per-line procedure codes: a split shipment (concession lines and duty-paid lines on one entry), as Swift Pac
// described for a large importer (Dec 2026). Run: node tests/per-line-procedure.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const fs = require('fs'), path = require('path');
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const base = () => ({ consigneeCode: 'T0000001',
  invoice: { number: 'SPLIT-1', currency: 'USD', incoterm: 'FOB', seller: { name: 'TEST SUPPLIER', country: 'US' }, buyer: { name: 'TEST IMPORTER' }, charges: { external_freight: 300 },
    lines: [{ description: 'Hardware for sale', quantity: 10, unit: 'EA', amount: 1000, origin: 'US' }, { description: 'Farm tools', quantity: 5, unit: 'EA', amount: 2000, origin: 'US' }, { description: 'Paint', quantity: 20, unit: 'EA', amount: 500, origin: 'US' }] },
  transport: { kind: 'awb', identity: 'CARIBBEAN AIRLINES', nationality: 'TT', number: '000-11112222', from: 'Miami', pieces: 3, gross_kg: 300 },
  manifest: { manifest_ref: '2026 1', bol_reference: '000-11112222', packages: 3, gross_kg: 300, location_code: 'AIACS', bol_nature: '23' },
  exchangeRate: 2.717, acks: {}, overrides: {}, documents: [], procedure: {},
  items: ['82052000000', '82052000000', '32091010000'].map(code => ({ code, source: 'broker', confidence: 1 })) });
const settle = d => { let p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true; return gl.prepare(d); };
const tax = (p, i, t) => ((p.assessment.items[i].assessment.taxes.find(x => x.type === t)) || {});
const itemXml = (xml, i) => xml.split('<Item>')[i + 1] || '';

const full = settle(base());
ok('baseline: all lines duty-paid', full.ready && full.stops === 0 && [0, 1, 2].every(i => tax(full, i, 'ICD').amount > 0), full.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' | '));

// line 2 under an agricultural concession (relieves duty and VAT), the rest normal
const d1 = base(); Object.assign(d1.items[1], { cpc: '4300', nationalProcedure: 'A03', ref: 'CAB-2026-01' }); d1.approvals = [{ reference: 'CAB-2026-01' }];
const p1 = settle(d1);
ok('split entry is ready', p1.ready && p1.stops === 0, p1.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' | '));
ok('concession line: duty and VAT relieved', tax(p1, 1, 'ICD').amount === 0 && tax(p1, 1, 'VAT').amount === 0 && tax(p1, 1, 'ICD').relieved > 0);
ok('concession line: CSC still charged', tax(p1, 1, 'CSC').amount > 0);
ok('other lines unchanged', [0, 2].every(i => Math.abs(p1.assessment.items[i].assessment.total - full.assessment.items[i].assessment.total) < 0.005));
ok('XML: line 2 carries 4300 A03, the others 4000 000', /<Extended_customs_procedure>4300</.test(itemXml(p1.xml, 1)) && /<National_customs_procedure>A03</.test(itemXml(p1.xml, 1)) && [0, 2].every(i => /<Extended_customs_procedure>4000</.test(itemXml(p1.xml, i))));
ok('broker sees the split', p1.checks.some(c => c.level === 'ok' && /Procedure by line: line 2 4300 A03/.test(c.msg)));

// missing approval reference on that line
const d2 = base(); Object.assign(d2.items[1], { cpc: '4300', nationalProcedure: 'A03' });
const p2 = gl.prepare(d2), st2 = p2.checks.find(c => c.level === 'stop' && /Line 2: 4300 A03 needs the approval reference/.test(c.msg));
ok('line without its approval reference stops, with a box to type it', st2 && st2.fix && st2.fix.path === 'items.1.ref');
ok('reference not among the documents: asked to present it', gl.prepare({ ...d2, items: d2.items.map((it, i) => i === 1 ? { ...it, ref: 'X-1' } : it) }).checks.some(c => /Line 2: approval X-1 isn't among the documents/.test(c.msg)));

// a code whose relief isn't in the law: the line's own percentage and taxes from the approval
const d3 = base(); Object.assign(d3.items[0], { cpc: '4400', nationalProcedure: 'I09', ref: 'ORD-9' });
ok('unknown relief stops until given', gl.prepare(d3).checks.some(c => c.level === 'stop' && /Line 1: what 4400 I09 relieves/.test(c.msg)));
Object.assign(d3.items[0], { reliefPct: 50, reliefTaxes: 'ICD' }); const p3 = settle(d3);
ok("line's own 50% duty relief applied", Math.abs(tax(p3, 0, 'ICD').amount - tax(full, 0, 'ICD').amount / 2) <= 0.01 && tax(p3, 0, 'VAT').amount > 0, JSON.stringify(tax(p3, 0, 'ICD')));
ok('partial relief flagged on that line', p3.checks.some(c => /Line 1: 4400 I09 is a partial relief/.test(c.msg)));

// the whole entry under a concession, one line duty-paid
const d4 = base(); d4.procedure = { cpc: '4300', add: 'A03', ref: 'CAB-2', asked: 'yes' }; d4.approvals = [{ reference: 'CAB-2' }]; Object.assign(d4.items[2], { cpc: '4000', nationalProcedure: '000' });
const p4 = settle(d4);
ok('concession entry with one duty-paid line: that line pays in full', p4.ready && Math.abs(p4.assessment.items[2].assessment.total - full.assessment.items[2].assessment.total) < 0.005 && tax(p4, 0, 'ICD').amount === 0, p4.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' | '));
ok('XML: that line is 4000 000, the rest 4300 A03', /<Extended_customs_procedure>4000</.test(itemXml(p4.xml, 2)) && /<Extended_customs_procedure>4300</.test(itemXml(p4.xml, 0)));

// a warehousing code on a line: stopped, IM7 entries are always done separately (broker, Dec 2026)
const d5 = base(); Object.assign(d5.items[1], { cpc: '7000', nationalProcedure: '000' });
const w = gl.prepare(d5).checks.find(c => /Line 2: 7000 000 is a warehousing \(IM7\) procedure/.test(c.msg));
ok('warehousing line stopped: IM7 goes on its own entry', w && w.level === 'stop');
ok('warehousing line: no taxes relieved now (suspended)', !gl.reliefFor(d5, 1));

// an invalid code on a line stops
const d6 = base(); Object.assign(d6.items[0], { cpc: '4999', nationalProcedure: 'ZZ9' });
ok('invalid line code stops', gl.prepare(d6).checks.some(c => c.level === 'stop' && /Line 1: procedure 4999 ZZ9 isn't on Customs' procedure code list/.test(c.msg)));

// the page keeps a line's procedure when its tariff line is suggested again
const page = fs.readFileSync(path.join(__dirname, '../public/greenlane/index.html'), 'utf8');
const keepSrc = page.match(/const PROC_KEYS = [^\n]*\n[^\n]*keepProc[^\n]*\n/)[0];
const keepProc = new Function(keepSrc + ';return keepProc')();
const kept = keepProc({ code: 'A', cpc: '4300', nationalProcedure: 'A03', ref: 'R1' }, { code: 'B', reason: 'fresh' });
ok('re-suggesting the tariff line keeps its procedure', kept.code === 'B' && kept.cpc === '4300' && kept.nationalProcedure === 'A03' && kept.ref === 'R1');

console.log(out.join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
