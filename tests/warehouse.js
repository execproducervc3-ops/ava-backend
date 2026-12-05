// Bonded-warehouse flow: IM7 (entry for warehousing, duty suspended) and WH4 (ex-warehouse for home use, duty assessed,
// citing its IM7 as the previous document). First pass, to validate against Delroy's real IM7+WH4 pair. Run: node tests/warehouse.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const base = () => ({ consigneeCode: 'T0000001',
  invoice: { number: 'WH-1', currency: 'USD', incoterm: 'FOB', seller: { name: 'TEST SUPPLIER', country: 'US' }, buyer: { name: 'BONDED IMPORTER' }, charges: { external_freight: 300 },
    lines: [{ description: 'Hardware for resale', quantity: 10, unit: 'EA', amount: 1000, origin: 'US' }, { description: 'Paint', quantity: 20, unit: 'EA', amount: 500, origin: 'US' }] },
  transport: { kind: 'bl', identity: 'TROPICAL SHIPPING', nationality: 'US', number: 'TSGL-99', from: 'Miami', pieces: 30, gross_kg: 500 },
  manifest: { manifest_ref: '2026 42', bol_reference: 'TSGL-99', packages: 30, gross_kg: 500, location_code: 'KTNCPA', bol_nature: '23' },
  exchangeRate: 2.717, acks: {}, overrides: {}, documents: [], procedure: {},
  items: ['82052000000', '32091010000'].map(code => ({ code, source: 'broker', confidence: 1 })) });
const settle = d => { let p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true; return gl.prepare(d); };
const stops = p => p.checks.filter(c => c.level === 'stop').map(c => c.msg);

// ---- baseline home-use entry (IM4) for comparison
const home = settle(base());
ok('baseline IM4: ready, duty payable', home.ready && home.stops === 0 && home.assessment.totalDue > 0, stops(home).join(' | '));
ok('baseline IM4: general procedure 4, type IM', home.sad.generalProcedure === '4' && home.sad.type === 'IM');

// ---- IM7 into bond (7000 700), duty suspended
const im7 = base(); im7.procedure = { cpc: '7000', add: '700', warehouse: 'PW001' };
const p7 = settle(im7);
const computed = home.assessment.totalDue;   // same goods/values as the baseline
ok('IM7: ready, no stops', p7.ready && p7.stops === 0, stops(p7).join(' | '));
ok('IM7: duty suspended — nothing payable now', p7.assessment.suspended === true && p7.assessment.totalDue === 0, JSON.stringify({ due: p7.assessment.totalDue, susp: p7.assessment.totalSuspended }));
ok('IM7: duty-at-risk still worked out (equals the home-use duty)', Math.abs(p7.assessment.totalSuspended - computed) < 0.01, `${p7.assessment.totalSuspended} vs ${computed}`);
ok('IM7: SAD type IM, general procedure 7', p7.sad.type === 'IM' && p7.sad.generalProcedure === '7');
ok('IM7: XML carries Type IM, gen procedure 7, CPC 7000 700', /<Type_of_declaration>IM<\/Type_of_declaration>/.test(p7.xml) && /<Declaration_gen_procedure_code>7<\/Declaration_gen_procedure_code>/.test(p7.xml) && /<Extended_customs_procedure>7000<\/Extended_customs_procedure>/.test(p7.xml) && /<National_customs_procedure>700<\/National_customs_procedure>/.test(p7.xml));
ok('IM7: bonded warehouse written to box 49', /<Warehouse>\s*<Identification>PW001<\/Identification>/.test(p7.xml), (p7.xml.match(/<Warehouse>[\s\S]{0,60}/) || [''])[0]);
ok('IM7: broker told duty is suspended', p7.checks.some(c => c.level === 'ok' && /IM7|suspend/i.test(c.msg)));

// IM7 without the warehouse id → a clear stop with a box to type it
const im7b = base(); im7b.procedure = { cpc: '7000', add: '700' };
const p7b = gl.prepare(im7b);
ok('IM7 without warehouse id: stops, with a fix box (box 49)', p7b.checks.some(c => c.level === 'stop' && /warehouse/i.test(c.msg) && c.fix && c.fix.path === 'procedure.warehouse'));

// ---- WH4 ex-warehouse for home use (4070 000): duty assessed, cites the IM7
const wh4 = base(); wh4.procedure = { cpc: '4070', add: '000', warehouse: 'PW001', previousDoc: 'VCKTN 2026 C 1234' };
const p4 = settle(wh4);
ok('WH4: ready, no stops', p4.ready && p4.stops === 0, stops(p4).join(' | '));
ok('WH4: duty assessed and payable (not suspended)', !p4.assessment.suspended && p4.assessment.totalDue > 0);
ok('WH4: duty equals the home-use duty on the same goods', Math.abs(p4.assessment.totalDue - computed) < 0.01, `${p4.assessment.totalDue} vs ${computed}`);
ok('WH4: SAD general procedure 4 (ex-warehouse is IM/4/4070)', p4.sad.type === 'IM' && p4.sad.generalProcedure === '4');
ok('WH4: XML carries CPC 4070 000', /<Extended_customs_procedure>4070<\/Extended_customs_procedure>/.test(p4.xml) && /<National_customs_procedure>000<\/National_customs_procedure>/.test(p4.xml));
ok('WH4: XML cites the IM7 as previous document', /<Previous_document_reference>VCKTN 2026 C 1234<\/Previous_document_reference>/.test(p4.xml));
ok('WH4: XML carries the previous warehouse code', /<Previous_warehouse_code>PW001<\/Previous_warehouse_code>/.test(p4.xml));
ok('WH4: broker told it draws down the IM7', p4.checks.some(c => c.level === 'ok' && /draws down IM7|WH4/i.test(c.msg)));

// WH4 without the IM7 reference → stop
const wh4b = base(); wh4b.procedure = { cpc: '4070', add: '000', warehouse: 'PW001' };
ok('WH4 without the IM7 reference: stops, with a fix box', gl.prepare(wh4b).checks.some(c => c.level === 'stop' && c.fix && c.fix.path === 'procedure.previousDoc'));

// ---- a warehousing line mixed onto a home-use entry still stops (don't mix IM7 lines on an IM4)
const mix = base(); Object.assign(mix.items[0], { cpc: '7000', nationalProcedure: '700' });
ok('warehousing line on a home-use entry: stops (make the whole entry an IM7)', gl.prepare(mix).checks.some(c => c.level === 'stop' && /warehousing \(IM7\) procedure/i.test(c.msg)));

console.log(out.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
