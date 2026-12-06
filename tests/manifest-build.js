// Generating a degroupage (Awbolds) from a house list, validated against Customs' real Awbolds-SVG.xsd with xmllint.
// Run: node tests/manifest-build.js   (requires xmllint; skips the schema check with a note if it's absent)
const fs = require('fs'), path = require('path'), os = require('os');
const cp = require('child_process');
const MB = require('../public/greenlane/manifest-build.js');
const MX = require('../public/greenlane/manifest-xml.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const xsd = path.join(__dirname, 'fixtures/Awbolds-SVG.xsd');
const haveXmllint = (() => { try { cp.execSync('xmllint --version', { stdio: 'ignore' }); return true; } catch (e) { return false; } })();
function validates(xml) {
  const f = path.join(os.tmpdir(), `gl-awbolds-${Date.now()}-${Math.random().toString(36).slice(2)}.xml`);
  fs.writeFileSync(f, xml);
  try { cp.execSync(`xmllint --noout --schema ${JSON.stringify(xsd)} ${JSON.stringify(f)}`, { stdio: 'pipe' }); return { ok: true }; }
  catch (e) { return { ok: false, msg: String(e.stderr || e.stdout || e.message).slice(0, 400) }; }
  finally { try { fs.unlinkSync(f); } catch (e) {} }
}

const master = { office: 'VCKTN', voyage: 'FX877', date: '2026-12-05', reference: 'MASTER-001', loading: 'USMIA', unloading: 'VCKTN' };
const houses = [
  { bol_reference: 'HSE1', line_number: 1, consignee: 'SHOPPER ONE', consignee_code: '', exporter: 'MIAMI FORWARDER', departure: 'USMIA', package_code: 'BX', packages: 4, gross_kg: 40, marks: 'SHOPPER ONE', description: 'ELECTRONICS', freight: 120, freight_currency: 'USD', location_code: 'KTNCPA' },
  { bol_reference: 'HSE2', line_number: 2, consignee: 'SHOPPER TWO', exporter: 'MIAMI FORWARDER', departure: 'USMIA', package_code: 'CT', packages: 8, gross_kg: 90, description: 'FOODSTUFF, CLOTHING', freight: 260, freight_currency: 'USD', location_code: 'KTNCPA' },
  { bol_reference: 'HSE3', line_number: 3, consignee: 'VINCY AUTO', exporter: 'MIAMI AUTO', departure: 'JPNGO', package_code: 'UN', packages: 1, gross_kg: 1200, description: '2016 HONDA FIT', freight: 900, freight_currency: 'USD', location_code: 'TSHED',
    vehicle: { chassis: 'JF1ABC123', engine: 'ENG9', cc: 1300, odometer: 55000, make: 'HONDA', model: 'FIT', year: 2016, color: 'SILVER', condition: 'USED' } },
];

const r = MB.buildDegroupage(master, houses);
ok('builds an Awbolds from a house list', r.ok && /<Awbolds/.test(r.xml) && r.count === 3, JSON.stringify(r.error || '').slice(0, 200));
ok('master bill reference written', /<Reference_number>MASTER-001<\/Reference_number>/.test(r.xml || ''));
ok('one Bol_segment per house', (r.xml.match(/<Bol_segment>/g) || []).length === 3);
ok('vehicle house carries a Vehicles_segment before Goods', r.ok && /<Vehicles_segment>[\s\S]*HONDA[\s\S]*<\/Vehicles_segment>\s*<Goods_segment>/.test(r.xml.split('HSE3')[1] || ''));
ok('non-vehicle house has no Vehicles_segment', !/HSE1[\s\S]*?<Vehicles_segment>[\s\S]*?<\/Bol_segment>/.test(r.xml.split('<Bol_segment>')[1] || ''));

if (haveXmllint) {
  const v = validates(r.xml);
  ok('generated Awbolds validates against Customs\' Awbolds-SVG.xsd', v.ok, v.msg);
} else { out.push('..   (xmllint not present — skipped the XSD validation)'); }

// round-trip: parse the real sample, regenerate from its houses, and it must still validate + re-parse the same
const sample = fs.readFileSync(path.join(__dirname, 'fixtures/manifest-degroupage.xml'), 'utf8');
const parsed = MX.parse(sample);
const rtMaster = { office: parsed.header.office, voyage: parsed.header.voyage_or_flight, date: parsed.header.date || '2019-04-19', reference: parsed.header.master_ref, loading: 'USMIA', unloading: 'VCKTN' };
// the sample's houses need an exporter to be a valid house bill; supply the shipper the sample lists
const rtHouses = parsed.houses.map(h => ({ ...h, exporter: h.exporter || 'MIAMI FREIGHT FORWARD' }));
const rt = MB.buildDegroupage(rtMaster, rtHouses);
ok('round-trip: rebuild the real sample\'s houses', rt.ok, JSON.stringify(rt.error || '').slice(0, 200));
if (haveXmllint && rt.ok) { const v = validates(rt.xml); ok('round-trip: the rebuilt degroupage validates against the XSD', v.ok, v.msg); }
if (rt.ok) {
  const reparsed = MX.parse(rt.xml);
  ok('round-trip: re-parsing gives the same houses back', reparsed.ok && reparsed.houses.length === parsed.houses.length
    && reparsed.houses.every((h, i) => h.bol_reference === parsed.houses[i].bol_reference && h.consignee === parsed.houses[i].consignee && h.packages === parsed.houses[i].packages && h.gross_kg === parsed.houses[i].gross_kg),
    JSON.stringify(reparsed.houses.map(h => h.bol_reference)));
}

// missing mandatory fields are reported, not emitted as broken XML
const bad = MB.buildDegroupage({ office: 'VCKTN', voyage: 'V', date: '2026-01-01', reference: 'M' }, [{ bol_reference: 'X1' }]);
ok('missing mandatory fields → error list, no XML', !!bad.error && bad.error.some(e => /exporter/i.test(e)) && bad.error.some(e => /loading/i.test(e)) && !bad.xml, JSON.stringify(bad.error || '').slice(0, 160));

// an impossible date is caught up front, not passed through to fail the XSD
const badDate = MB.buildDegroupage({ office: 'VCKTN', voyage: 'V', date: '2026-12-32', reference: 'M' }, houses);
ok('invalid date of departure → error, no XML', !!badDate.error && badDate.error.some(e => /date of departure/i.test(e)) && !badDate.xml, JSON.stringify(badDate.error || '').slice(0, 120));
ok('a real date passes the guard', MB.buildDegroupage(master, houses).ok);


// every code and reference is held to Customs' length limits, and nothing unreadable reaches the file
const goodH = { bol_reference: 'H1', consignee: 'A', exporter: 'B', departure: 'USMIA', package_code: 'BX', packages: 1, gross_kg: 5, description: 'd', marks: 'm' };
const errsOf = (m, hs) => (MB.buildDegroupage(m, hs).error || []).join(' | ');
ok('voyage over 17 characters → error, no XML', /voyage.*18 characters.*allows 17/i.test(errsOf({ ...master, voyage: 'V'.repeat(18) }, [goodH])));
ok('master reference over 17 characters → error', /master bill reference.*allows 17/i.test(errsOf({ ...master, reference: 'R'.repeat(20) }, [goodH])));
ok('customs office over 5 characters → error', /customs office code.*allows 5/i.test(errsOf({ ...master, office: 'VCKTNX' }, [goodH])));
ok('waybill reference over 17 characters → error', /waybill reference.*allows 17/i.test(errsOf(master, [{ ...goodH, bol_reference: 'B'.repeat(18) }])));
ok('consignee code over 17 characters → error (also stops it reaching the shipping agent code)', /consignee code.*allows 17/i.test(errsOf(master, [{ ...goodH, consignee_code: 'C'.repeat(30) }])) && /shipping agent code.*allows 17/i.test(errsOf(master, [{ ...goodH, consignee_code: 'C'.repeat(30) }])));
ok('currency over 3 characters → error', /freight currency.*allows 3/i.test(errsOf(master, [{ ...goodH, freight_currency: 'DOLLARS' }])));
ok('17 characters exactly is fine', MB.buildDegroupage({ ...master, voyage: 'V'.repeat(17), reference: 'R'.repeat(17) }, [{ ...goodH, bol_reference: 'B'.repeat(17), consignee_code: 'C'.repeat(17) }]).ok);
ok('duplicate waybill reference (any case) → error naming both rows', /used twice \(rows 1 and 2\)/.test(errsOf(master, [goodH, { ...goodH, bol_reference: 'h1', line_number: 2 }])));
ok('duplicate line number → error', /Line number 1 used twice/.test(errsOf(master, [goodH, { ...goodH, bol_reference: 'H2', line_number: 1 }])));
ok('zero packages → error', /package count must be more than 0/.test(errsOf(master, [{ ...goodH, packages: 0 }])));
ok('negative weight → error', /gross weight can't be negative/.test(errsOf(master, [{ ...goodH, gross_kg: -5 }])));
ok('a lowercase office code is written in capitals', /<Customs_office_code>VCKTN</.test(MB.buildDegroupage({ ...master, office: 'vcktn' }, [goodH]).xml || ''));
const ctl = MB.buildDegroupage(master, [{ ...goodH, description: 'a\u0000b\u0007c\uD800d', consignee: 'A\u001FB' }]);
ok('control characters and broken surrogates are dropped, not written', ctl.ok && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800]/.test(ctl.xml) && /abcd/.test(ctl.xml) && /AB/.test(ctl.xml));
if (haveXmllint && ctl.ok) { const v = validates(ctl.xml); ok('...and the file is well-formed and validates', v.ok, v.msg); }
// every message above is a real fix: a file that passes the checks also passes the schema
const edge = MB.buildDegroupage({ ...master, voyage: 'V'.repeat(17), reference: 'R'.repeat(17) }, [{ ...goodH, bol_reference: 'B'.repeat(17), consignee_code: 'C'.repeat(17), exporter_code: 'E'.repeat(17), freight_currency: 'XCD', freight_terms: 'PP', location_code: 'L'.repeat(17), package_code: 'P'.repeat(17) }]);
ok('a file at every limit builds', edge.ok, JSON.stringify(edge.error || ''));
if (haveXmllint && edge.ok) { const v = validates(edge.xml); ok('...and validates against the XSD', v.ok, v.msg); }

// a vehicle house: chassis, engine and make are required, and size/mileage/year are whole numbers
const veh = { chassis: 'JF1ABC123', engine: 'E9', cc: 1300, odometer: 55000, make: 'HONDA', model: 'FIT', year: 2016, color: 'SILVER', condition: 'USED' };
ok('vehicle without a chassis → error', /no chassis number/.test(errsOf(master, [{ ...goodH, vehicle: { ...veh, chassis: '' } }])));
ok('vehicle without an engine number → error', /no engine number/.test(errsOf(master, [{ ...goodH, vehicle: { ...veh, engine: '' } }])));
ok('vehicle without a make → error', /no make/.test(errsOf(master, [{ ...goodH, vehicle: { ...veh, make: '', model: '' } }])));
ok('vehicle year 2016.5 → error', /year "2016.5" must be a whole number/.test(errsOf(master, [{ ...goodH, vehicle: { ...veh, year: 2016.5 } }])));
ok('a model with no make still builds (make taken from the model)', MB.buildDegroupage(master, [{ ...goodH, vehicle: { ...veh, make: '' } }]).ok);
ok('line number beyond the schema\'s integer range → error', /line number must be a whole number/.test(errsOf(master, [{ ...goodH, line_number: 1e21 }])));
ok('freight that is not an amount → error', /freight "abc" is not an amount/.test(errsOf(master, [{ ...goodH, freight: 'abc' }])));
ok('a value that is only unreadable characters counts as empty', /no waybill reference|voyage/i.test(errsOf({ ...master, voyage: '\u0007' }, [goodH])));

console.log(out.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
