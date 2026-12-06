// Importing an ASYCUDA manifest XML turns each house BOL into a Green Lane batch entry.
// Run: node tests/manifest-xml.js
const fs = require('fs');
const MX = require('../public/greenlane/manifest-xml.js');
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const full = fs.readFileSync(__dirname + '/fixtures/manifest-full-cargo.xml', 'utf8');
const deg = fs.readFileSync(__dirname + '/fixtures/manifest-degroupage.xml', 'utf8');

// ---- detection
ok('detects a full-cargo manifest (Awmds)', MX.detect(full) === 'full');
ok('detects a degroupage manifest (Awbolds)', MX.detect(deg) === 'degroupage');
ok('rejects a non-manifest', MX.detect('<Declaration><x/></Declaration>') === null);
ok('rejects junk without crashing', MX.parse('not xml at all').error !== undefined);

// ---- full-cargo
const f = MX.parse(full);
ok('full: parses ok', f.ok && f.kind === 'full', JSON.stringify(f).slice(0, 120));
ok('full: header office/voyage', f.header.office === 'VCKTN' && f.header.voyage_or_flight === 'FULLCARXML10');
ok('full: header carries box 21 (carrier + nationality)', f.header.carrier === 'XML LINER' && f.header.nationality === 'VC', JSON.stringify(f.header));
ok('full: three house waybills', f.houses.length === 3, 'got ' + f.houses.length);

const h1 = f.houses[0];
ok('full: h1 waybill + consignee', h1.bol_reference === 'FULLBOL1' && h1.consignee === 'VINCY CHICKEN');
ok('full: h1 packages/weight/package code', h1.packages === 10 && h1.gross_kg === 1000 && h1.package_code === 'BX', JSON.stringify(h1));
ok('full: h1 freight + currency', h1.freight === 2200 && h1.freight_currency === 'USD');
ok('full: h1 description', h1.description === 'CHICKEN WINGS');
ok('full: h1 loading + location', h1.departure === 'USMIA' && h1.location_code === 'KTNCPA');
ok('full: h1 departure_code mirrors loading (box 18)', h1.departure_code === 'USMIA');
ok('full: h1 marks (box 31)', h1.marks === 'VINCY CHICKEN');
ok('full: h1 freight terms (PC indicator)', h1.freight_terms === 'PP');
ok('full: h1 line number + office carried', h1.line_number === 1 && h1.office === 'VCKTN' && h1.manifest_ref === 'FULLCARXML10');
ok('full: sea manifest → kind bl', h1.kind === 'bl');

const h2 = f.houses[1];
ok('full: h2 blank consignee flagged', h2.bol_reference === 'FULLBOL2' && !h2.consignee && h2._unsure.includes('consignee'));
ok('full: h2 consignee code kept', h2.consignee_code === 'B0001004');

const h3 = f.houses[2];
ok('full: h3 is the vehicle, details extracted', !!h3.vehicle && h3.vehicle.make === 'TOYOTA' && h3.vehicle.model === 'RAV4' && h3.vehicle.cc === 1995 && h3.vehicle.year === 2015 && h3.vehicle.condition === 'USED', JSON.stringify(h3.vehicle));
ok('full: a non-vehicle house has no vehicle block', !h1.vehicle);

// ---- degroupage
const d = MX.parse(deg);
ok('degroupage: parses ok', d.ok && d.kind === 'degroupage');
ok('degroupage: master reference carried to each house', d.houses.length === 2 && d.houses.every(h => h.master_bol === 'FULLBOL2'), JSON.stringify(d.houses.map(h => h.master_bol)));
ok('degroupage: two different consignees (one entry per customer)', d.houses[0].consignee === 'SHOPPER ONE' && d.houses[1].consignee === 'SHOPPER TWO');
ok('degroupage: per-house packages/weight/freight', d.houses[1].packages === 8 && d.houses[1].gross_kg === 600 && d.houses[1].freight === 1000);
ok('degroupage: office/voyage from master', d.header.office === 'VCKTN' && d.header.voyage_or_flight === 'FULLCARXML10');

// ---- the house shape matches what the batch expects (same keys manifest-merge produces)
const keys = ['line_number', 'bol_reference', 'consignee', 'packages', 'gross_kg', 'freight', 'description', 'manifest_ref', 'voyage_or_flight', 'office'];
ok('house has the batch keys', keys.every(k => k in h1), keys.filter(k => !(k in h1)).join());

// ---- spec cases the published samples don't exercise (UNCTAD Cargo Manifest XML Message Description v1.60)
// A consolidated house in a FULL manifest carries its own Master_bol_ref_number, and mixed Bol_nature (22 export / 24 transit).
const mixed = `<?xml version="1.0"?><Awmds>
 <General_segment><General_segment_id><Customs_office_code>VCKTN</Customs_office_code><Voyage_number>V1</Voyage_number><Date_of_arrival>2026-01-02</Date_of_arrival></General_segment_id>
  <Transport_information><Mode_of_transport_code>4</Mode_of_transport_code><Identity_of_transporter>CAL</Identity_of_transporter><Nationality_of_transporter_code>tt</Nationality_of_transporter_code></Transport_information></General_segment>
 <Bol_segment><Bol_id><Bol_reference>IMP1</Bol_reference><Line_number>1</Line_number><Bol_nature>23</Bol_nature><Master_bol_ref_number>MASTER9</Master_bol_ref_number></Bol_id>
  <Traders_segment><Consignee><Consignee_name>IMPORTER CO</Consignee_name></Consignee></Traders_segment>
  <Goods_segment><Number_of_packages>2</Number_of_packages><Gross_mass>50</Gross_mass></Goods_segment></Bol_segment>
 <Bol_segment><Bol_id><Bol_reference>EXP1</Bol_reference><Line_number>2</Line_number><Bol_nature>22</Bol_nature></Bol_id>
  <Traders_segment><Consignee><Consignee_name>SHIPPER CO</Consignee_name></Consignee></Traders_segment>
  <Goods_segment><Number_of_packages>1</Number_of_packages><Gross_mass>10</Gross_mass></Goods_segment></Bol_segment></Awmds>`;
const mx = MX.parse(mixed);
ok('full: air manifest → kind awb', mx.houses[0].kind === 'awb');
ok('full: header date prefers arrival', mx.header.date === '2026-01-02');
ok('full: nationality upper-cased', mx.header.nationality === 'TT');
ok('full: BOL-level Master_bol_ref_number read on a consolidated house', mx.houses[0].master_bol === 'MASTER9', JSON.stringify(mx.houses[0]));
ok('full: Bol_nature captured', mx.houses[0].bol_nature === '23' && mx.houses[1].bol_nature === '22');
ok('full: non-import BOL flagged in notes', mx.notes.some(n => /not marked as an import/i.test(n) && /export/i.test(n)), JSON.stringify(mx.notes));

// ---- known-but-unsupported roots get a clear message (not the generic "no waybills")
const amend = MX.parse('<?xml version="1.0"?><Awamend><Manifest_identification><Voyage_number>V1</Voyage_number></Manifest_identification></Awamend>');
ok('Awamend rejected with an amendment message', !!amend.error && /amendment/i.test(amend.error) && amend.root === 'awamend', JSON.stringify(amend));
const mcds = MX.parse('<?xml version="1.0"?><Awmcds><Manifest_identification><Voyage_number>V1</Voyage_number></Manifest_identification><Bol_segment><Bol_id><Bol_reference>X</Bol_reference></Bol_id></Bol_segment></Awmcds>');
ok('Awmcds rejected with a co-loader message', !!mcds.error && /co-loader|consolidation/i.test(mcds.error) && mcds.root === 'awmcds', JSON.stringify(mcds));
ok('unknown root gets the generic message', /not an ASYCUDA manifest/i.test(MX.parse('<Foo/>').error));

// a file cut off part-way is refused, not imported short
{
  const fs2 = require('fs'), path2 = require('path');
  for (const [nm, f] of [['degroupage', 'manifest-degroupage.xml'], ['full-cargo', 'manifest-full-cargo.xml']]) {
    const full = fs2.readFileSync(path2.join(__dirname, 'fixtures', f), 'utf8');
    ok(`${nm}: the whole file still imports (trailing blank lines are fine)`, MX.parse(full + '\n\n').ok === true);
    for (const cut of [0.3, 0.5, 0.75, 0.97]) { const r = MX.parse(full.slice(0, Math.floor(full.length * cut))); ok(`${nm}: cut at ${Math.round(cut * 100)}% → refused as cut off`, !!r.error && r.incomplete === true, JSON.stringify(r).slice(0, 100)); }
    ok(`${nm}: a missing closing Bol_segment → refused`, MX.parse(full.replace(/<\/Bol_segment>/, '')).incomplete === true);
  }
}

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
