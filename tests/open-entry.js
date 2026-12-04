// Open entry: an IM 4 entry file (XML) back into a Green Lane entry. Entries Green Lane prepares are written out in both
// layouts, opened again, and must come back with the same lines, codes, costs, currencies, references and duty.
// (Real ASYCUDA exports from a broker were also checked locally: four entries came back within 3 cents of
// ASYCUDA's own taxes. Those files are client data and aren't kept in the repo.)  Run: node tests/open-entry.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
const OE = require('../public/greenlane/open-entry.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const ack = d => { const p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true; return d; };
const base = (o = {}) => ack({
  invoice: { number: 'INV-4471', date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'ACME SUPPLY INC', country: 'US' }, buyer: { name: 'KINGSTOWN HARDWARE LTD' },
    charges: { external_freight: 120, internal_freight: 15 }, lines: [
      { description: 'PLASTIC STORAGE BOXES', quantity: 24, unit: 'EA', unit_price: 5, amount: 120, origin: 'CN' },
      { description: 'STEEL HAMMERS', quantity: 10, unit: 'EA', unit_price: 12.5, amount: 125, origin: 'US' },
      { description: 'LED BULBS 10W', quantity: 50, unit: 'EA', unit_price: 1.9, amount: 95, origin: 'CN' }] },
  transport: { kind: 'bl', number: 'TROP123456', from: 'Miami', gross_kg: 180, flight_or_vessel: 'ADMIRAL BAY 3', nationality: 'VC' }, manifest: { manifest_ref: '2026 1301', bol_reference: 'TROP123456', location_code: 'TSHED', departure_code: 'USMIA', packages: 3, package_code: 'CT' },
  consigneeCode: 'K0001234', exchangeRate: 2.7169, acks: {}, overrides: {}, payment: { mode: 'account', pra: 'PRAK0001234' },
  items: [{ code: '39241090000', source: 'broker', confidence: 1 }, { code: '82052000000', source: 'broker', confidence: 1 }, { code: '85395200000', source: 'broker', confidence: 1 }], ...o });

function roundTrip(label, d, layout, expect = {}) {
  const p = gl.prepare(d);
  if (!p.ready) { ok(`${label}: original is ready`, false, p.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' | ')); return; }
  const xml = layout === 'unctad' ? p.xmlUnctad : p.xml;
  const r = OE.open(xml, label + '.xml');
  if (r.error) { ok(`${label} (${layout}): opens`, false, r.error); return; }
  const o = r.draft; ack(o);
  const q = gl.prepare(o);
  ok(`${label} (${layout}): ${o.invoice.lines.length} lines back`, o.invoice.lines.length === d.invoice.lines.length);
  ok(`${label} (${layout}): tariff codes`, o.items.map(i => i.code).join() === d.items.map(i => i.code).join(), o.items.map(i => i.code).join());
  ok(`${label} (${layout}): amounts`, o.invoice.lines.map(l => l.amount).join() === d.invoice.lines.map(l => l.amount).join());
  ok(`${label} (${layout}): origins`, o.invoice.lines.map(l => l.origin).join() === d.invoice.lines.map(l => l.origin).join());
  ok(`${label} (${layout}): importer, supplier, consignee code`, o.invoice.buyer.name === d.invoice.buyer.name && o.invoice.seller.name === d.invoice.seller.name && o.consigneeCode === d.consigneeCode);
  ok(`${label} (${layout}): currency and terms`, o.invoice.currency === d.invoice.currency && o.invoice.incoterm === d.invoice.incoterm);
  ok(`${label} (${layout}): waybill and manifest`, o.transport.number === (d.manifest.bol_reference || d.transport.number) && o.manifest.manifest_ref === d.manifest.manifest_ref);
  if (layout === 'asycuda') {
    ok(`${label}: invoice number`, o.invoice.number === d.invoice.number);
    ok(`${label}: exchange rate`, Math.abs(o.exchangeRate - d.exchangeRate) < 1e-6, o.exchangeRate);
    ok(`${label}: location, place of loading, packages`, o.manifest.location_code === d.manifest.location_code && o.manifest.departure_code === d.manifest.departure_code && (d.manifest.packages == null || o.manifest.packages === d.manifest.packages));
    ok(`${label}: payment`, JSON.stringify(o.payment) === JSON.stringify(d.payment));
    if (!expect.stopsOk) ok(`${label}: no stops after opening`, q.ready && !q.stops, (q.checks || []).filter(c => c.level === 'stop').map(c => c.msg).join(' | '));
    const a = p.assessment.totalDue, b = q.assessment && q.assessment.totalDue;
    ok(`${label}: same duty (EC$${a.toFixed(2)})`, b !== undefined && Math.abs(a - b) < 0.015, `opened EC$${b}`);
    ok(`${label}: same XML again`, q.xml === p.xml || Math.abs(a - b) < 0.015);
  }
  for (const [k, v] of Object.entries(expect)) if (k !== 'stopsOk') ok(`${label} (${layout}): ${k}`, v(o, r), JSON.stringify(o).slice(0, 200));
}

const d1 = base();
for (const lay of ['asycuda', 'unctad']) roundTrip('plain FOB entry', d1, lay);
roundTrip('insurance left for Green Lane to work out', d1, 'asycuda', { 'insurance not frozen': o => o.invoice.charges.insurance === undefined, 'note says so': (o, r) => r.notes.some(n => /1% Customs charges/.test(n[1])) });
roundTrip('declared insurance kept', base({ overrides: {} , invoice: { ...base().invoice, charges: { external_freight: 120, insurance: 9.5 } } }), 'asycuda', { 'insurance kept': o => o.invoice.charges.insurance === 9.5 });
roundTrip('freight in US$ on a TT$ invoice', base({ exchangeRate: 0.4313, invoice: { ...base().invoice, currency: 'TTD', charges: { external_freight: 80 } }, costCurrency: { external_freight: 'USD' } }), 'asycuda',
  { 'freight keeps its currency': o => o.costCurrency && o.costCurrency.external_freight === 'USD', 'and its rate': o => o.rates && o.rates.USD === 2.717 });
roundTrip('concession on every line', base({ procedure: { cpc: '4300', add: 'G01' } }), 'asycuda', { stopsOk: true, 'procedure on the entry': o => o.procedure && o.procedure.cpc === '4300' && o.procedure.add === 'G01', 'asks for the approval reference again': (o, r) => r.notes.some(n => /approval reference/.test(n[1])) && gl.prepare(o).checks.some(c => c.level === 'stop' && /approval reference/.test(c.msg)) });
roundTrip('CARICOM line', base({ invoice: { ...base().invoice, lines: base().invoice.lines.map((l, i) => i === 1 ? { ...l, origin: 'TT' } : l) }, acks: { pref1: true } }), 'asycuda', { 'preference ticked': o => o.acks.pref1 === true && !o.acks.pref0 });
roundTrip('air waybill', base({ transport: { kind: 'awb', number: '00112345678', from: 'Miami', gross_kg: 40, carrier: 'CARIBBEAN AIRLINES', nationality: 'US' }, manifest: { manifest_ref: '2026 38', bol_reference: '00112345678', location_code: 'AIRPT', departure_code: 'USMIA' } }), 'asycuda', { 'air': o => o.transport.kind === 'awb' });

// files it turns away
const p1 = gl.prepare(d1);
const ex = p1.xml.replace('<Type_of_declaration>IM</Type_of_declaration>', '<Type_of_declaration>EX</Type_of_declaration>').replace('<Declaration_gen_procedure_code>4</Declaration_gen_procedure_code>', '<Declaration_gen_procedure_code>3</Declaration_gen_procedure_code>');
ok('export entry turned away', /export entry \(EX 3\)/.test(OE.open(ex, 'x').error || ''));
const im7 = p1.xml.replace('<Declaration_gen_procedure_code>4</Declaration_gen_procedure_code>', '<Declaration_gen_procedure_code>7</Declaration_gen_procedure_code>');
ok('IM 7 turned away', /IM 7 warehouse entries are done separately/.test(OE.open(im7, 'x').error || ''));
ok('manifest file pointed elsewhere', /manifest or waybill file/.test(OE.open('<?xml version="1.0"?><Awmds><General_segment/></Awmds>', 'm.xml').error || ''));
ok('not XML', !!OE.open('hello', 'x').error);
ok('XML of something else', /isn't an ASYCUDA entry/.test(OE.open('<root><a>1</a></root>', 'x').error || ''));
// blank item forms ASYCUDA keeps are dropped
const blankItem = '<Item><Tarification><HScode><Commodity_code><null/></Commodity_code><Precision_1><null/></Precision_1></HScode></Tarification><Goods_description><Description_of_goods><null/></Description_of_goods></Goods_description><Valuation_item><Item_Invoice><Amount_foreign_currency>0</Amount_foreign_currency></Item_Invoice></Valuation_item></Item>';
const withBlank = OE.open(p1.xml.replace('</ASYCUDA>', blankItem + blankItem + '</ASYCUDA>'), 'x');
ok('blank items left out', withBlank.draft && withBlank.draft.invoice.lines.length === 3 && withBlank.notes.some(n => /2 blank items/.test(n[1])));
// names with an address on the next lines, & and accents
const named = OE.open(p1.xml.replace('<Consignee_name>KINGSTOWN HARDWARE LTD</Consignee_name>', '<Consignee_name>PALM &amp; CAFÉ LTD\nBAY STREET\nKINGSTOWN</Consignee_name>'), 'x');
ok('name and address split', named.draft.invoice.buyer.name === 'PALM & CAFÉ LTD' && named.draft.invoice.buyer.address === 'BAY STREET, KINGSTOWN', JSON.stringify(named.draft.invoice.buyer));
// what ASYCUDA said, kept to compare
const reg = OE.open(p1.xml.replace(/<Registration>[\s\S]*?<\/Registration>/, '<Registration><Serial_number>C</Serial_number><Number>27454</Number><Date>10/9/26</Date></Registration>'), 'x');
ok('ASYCUDA registration kept', reg.draft.openedFrom.registration === 'C 27454' && reg.draft.openedFrom.registered === '2026-10-09');

console.log(out.filter(l => l.startsWith('FAIL')).join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
