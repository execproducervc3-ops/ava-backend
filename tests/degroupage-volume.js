// A forwarder-sized air consolidation: 1,500 house air waybills under one master air waybill, Miami to Argyle.
// Builds the degroupage, validates it against Customs' Awbolds-SVG.xsd, reads it back, and times each step.
// Also checks the broker page's degroupage defaults: an air batch goes to the airport office, not Kingstown port.
// Run: node tests/degroupage-volume.js   (requires xmllint for the schema check)
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const MB = require('../public/greenlane/manifest-build.js');
const MX = require('../public/greenlane/manifest-xml.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const N = 1500, t = () => Number(process.hrtime.bigint() / 1000000n);

const CONTENTS = ['CLOTHING', 'SHOES', 'PHONE ACCESSORIES', 'COSMETICS', 'VITAMINS', 'AUTO PARTS', 'KITCHENWARE', 'TOYS', 'BOOKS', 'HAIR PRODUCTS'];
const houses = Array.from({ length: N }, (_, i) => ({
  bol_reference: `GLA${String(100000 + i)}`, line_number: i + 1, kind: 'awb',
  consignee: `CUSTOMER ${i + 1}`, consignee_address: `MAILBOX SVG${1000 + (i % 900)}, KINGSTOWN`,
  exporter: 'MIAMI FORWARDER LLC', exporter_address: 'MIAMI FL', departure_code: 'USMIA',
  package_code: i % 5 ? 'BX' : 'PK', packages: 1 + (i % 3), gross_kg: Math.round((0.5 + (i % 40) * 0.7) * 10) / 10,
  marks: `SVG${1000 + (i % 900)}`, description: CONTENTS[i % CONTENTS.length] + (i % 4 ? '' : ', ' + CONTENTS[(i + 3) % CONTENTS.length]),
  freight: 5 + (i % 60), freight_currency: 'USD', freight_terms: 'PP', location_code: '', office: 'VCAIA' }));

// the broker page's defaults, taken from the page itself
const page = fs.readFileSync(path.join(__dirname, '../public/greenlane/index.html'), 'utf8');
const airSrc = page.match(/const houseIsAir = h => [^\n]*\n/)[0];
const defSrc = page.match(/const AIR_UNLOAD = [^\n]*\nfunction degDefaults\(\) \{[\s\S]*?\n\}\n/)[0];
const defaults = B => new Function('B', airSrc + defSrc + ';return degDefaults()')(B);
const dAir = defaults({ houses, flight: 'AA1234' });
ok('air batch: office defaults to the airport (VCAIA)', dAir.office === 'VCAIA', JSON.stringify(dAir));
ok('air batch: place of unloading is not Kingstown port', dAir.unloading !== 'VCKTN' && dAir.air, JSON.stringify(dAir));
ok('air batch: the flight number fills the voyage', dAir.voyage === 'AA1234');
const sea = houses.slice(0, 3).map(h => ({ ...h, kind: 'bl', office: '', bol_reference: 'MAEU' + (900000 + h.line_number) }));
const dSea = defaults({ houses: sea, manifestRef: '2026 42' });
ok('sea batch still goes to Kingstown port', dSea.office === 'VCKTN' && dSea.unloading === 'VCKTN', JSON.stringify(dSea));
const dOwn = defaults({ houses: [{ ...sea[0], unloading_code: 'VCBQU' }] });
{ const rs = MB.buildDegroupage({ office: 'VCKTN', voyage: 'V1', date: '2026-12-30', reference: 'MAEU123', loading: 'USMIA', unloading: 'VCKTN' }, sea);
  ok('sea houses stay 710 (bill of lading)', rs.ok && (rs.xml.match(/<Bol_type_code>710</g) || []).length === sea.length, JSON.stringify(rs.error || '')); }
ok("a house's own place of unloading wins", dOwn.unloading === 'VCBQU');

const master = { office: dAir.office, voyage: dAir.voyage, date: '2026-12-30', reference: '001-12345675', loading: 'USMIA', unloading: dAir.unloading };
let t0 = t(); const r = MB.buildDegroupage(master, houses); const tBuild = t() - t0;
ok(`builds the degroupage for ${N} house air waybills`, r.ok && r.count === N, JSON.stringify(r.error || '').slice(0, 300));
ok(`builds in under 2 s (took ${tBuild} ms)`, tBuild < 2000);
ok('every house carries Argyle as place of unloading', (r.xml.match(/<Place_of_unloading_code>VCAIA</g) || []).length === N);
ok('air houses go in as AWB (air waybill), not 710', (r.xml.match(/<Bol_type_code>AWB</g) || []).length === N);
ok('flight number is in the master header', /<Voyage_number>AA1234<\/Voyage_number>/.test(r.xml));
const kb = Math.round(Buffer.byteLength(r.xml) / 1024);
ok(`file size is reasonable for upload (${kb} KB)`, kb < 5000);

const haveXmllint = (() => { try { cp.execSync('xmllint --version', { stdio: 'ignore' }); return true; } catch (e) { return false; } })();
if (haveXmllint) {
  const f = path.join(os.tmpdir(), `gl-vol-${Date.now()}.xml`); fs.writeFileSync(f, r.xml);
  t0 = t(); let v = { ok: true };
  try { cp.execSync(`xmllint --noout --schema ${JSON.stringify(path.join(__dirname, 'fixtures/Awbolds-SVG.xsd'))} ${JSON.stringify(f)}`, { stdio: 'pipe' }); }
  catch (e) { v = { ok: false, msg: String(e.stderr || e.message).slice(0, 400) }; } finally { fs.unlinkSync(f); }
  ok(`all ${N} houses validate against Customs' Awbolds-SVG.xsd (${t() - t0} ms)`, v.ok, v.msg);
} else out.push('..   (xmllint not present — skipped the XSD validation)');

t0 = t(); const back = MX.parse ? MX.parse(r.xml) : MX.parseManifest(r.xml); const tParse = t() - t0;
const bh = back && (back.houses || back.bols || []);
ok(`reads back as a degroupage with ${N} houses (${tParse} ms)`, back && back.kind === 'degroupage' && bh.length === N, JSON.stringify(back && (back.error || back.kind)));
ok('read-back keeps every waybill number', bh.length === N && bh.every((h, i) => h.bol_reference === houses[i].bol_reference));
ok('read-back keeps the total weight', bh.length === N && Math.abs(bh.reduce((a, h) => a + (+h.gross_kg || 0), 0) - houses.reduce((a, h) => a + h.gross_kg, 0)) < 1);

// a saved batch of this size must fit in one request to the Green Lane function (6 MB body limit)
const saved = Buffer.byteLength(JSON.stringify({ name: 'AA1234', flight: 'AA1234', houses }));
ok(`a ${N}-waybill batch saves in one request (${Math.round(saved / 1024)} KB)`, saved < 5.5 * 1024 * 1024);

console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
