// Accelerated soak test: a month of a Vincentian broker's work driven through the whole pipeline — standalone entries
// plus consolidated shipments running the full lifecycle (generate degroupage → validate vs Customs' XSD → import →
// mixed IM7/WH4/IM4 split → assess every house → round-trip the SAD). Asserts invariants hold across the whole month.
// Run: node tests/fuzz-month.js [days] [seed]
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const gl = require('../netlify/functions/greenlane-core.js');
const MB = require('../public/greenlane/manifest-build.js');
const MX = require('../public/greenlane/manifest-xml.js');
const OE = require('../public/greenlane/open-entry.js');

const DAYS = +process.argv[2] || 22;           // ~a working month
let seed = +process.argv[3] || 20261205;
const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)], int = (a, b) => a + Math.floor(rnd() * (b - a + 1)), chance = p => rnd() < p;

let fails = 0; const seen = {};
const fail = (what, info) => { fails++; if ((seen[what] = (seen[what] || 0) + 1) <= 3) console.log(`FAIL ${what}${info ? ' — ' + info : ''}`); };

const xsd = path.join(__dirname, 'fixtures/Awbolds-SVG.xsd');
const haveXmllint = (() => { try { cp.execSync('xmllint --version', { stdio: 'ignore' }); return true; } catch (e) { return false; } })();
function xsdValidates(xml) {
  const f = path.join(os.tmpdir(), `gl-month-${Date.now()}-${Math.random().toString(36).slice(2)}.xml`);
  fs.writeFileSync(f, xml);
  try { cp.execSync(`xmllint --noout --schema ${JSON.stringify(xsd)} ${JSON.stringify(f)}`, { stdio: 'pipe' }); return true; }
  catch (e) { return false; } finally { try { fs.unlinkSync(f); } catch (e) {} }
}

// a pool of tariff codes that assess cleanly (hardware, paint, lamps, furniture, footwear, apparel, plastics)
const CODES = ['82052000000', '32091010000', '85131000000', '94031000000', '64021200000', '61091010000', '39241010000'];
const PORTS = ['USMIA', 'USNYC', 'GBLGP', 'CNSHA', 'TTPOS', 'BBBGI'], CUR = ['USD', 'USD', 'USD', 'GBP', 'TTD'];
const NAMES = ['VINCY TRADING', 'KINGSTOWN HARDWARE', 'BEQUIA STORES', 'ARNOS VALE AUTO', 'SHOPPER', 'ISLAND SUPPLIES', 'GRENADINE IMPORTS'];
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;

// one house's draft, with a procedure chosen by regime
function draftFor(house, regime, bond) {
  const nLines = int(1, 3), cur = pick(CUR);
  const lines = Array.from({ length: nLines }, () => ({ description: 'Goods for ' + house.consignee, quantity: int(1, 40), unit: 'EA', amount: int(200, 5000), origin: pick(['US', 'CN', 'GB', 'TT', 'BB']) }));
  const items = Array.from({ length: nLines }, () => ({ code: pick(CODES), source: 'broker', confidence: 1 }));
  const proc = regime === 'im7' ? { cpc: '7000', add: '700', warehouse: bond.warehouse }
    : regime === 'wh4' ? { cpc: '4070', add: '000', warehouse: bond.warehouse, previousDoc: bond.im7Ref }
      : {};
  return { consigneeCode: house.consignee_code || 'T0000001',
    invoice: { number: house.bol_reference, currency: cur, incoterm: 'FOB', seller: { name: house.exporter || 'MIAMI SHIPPER', country: 'US' }, buyer: { name: house.consignee }, charges: { external_freight: int(50, 800) }, lines },
    transport: { kind: house.kind === 'awb' ? 'awb' : 'bl', identity: 'CARIBBEAN AIRLINES', nationality: 'TT', number: house.bol_reference, from: house.departure, pieces: house.packages, gross_kg: house.gross_kg },
    manifest: { manifest_ref: house.manifest_ref || '2026 1', bol_reference: house.bol_reference, packages: house.packages, gross_kg: house.gross_kg, location_code: 'KTNCPA', bol_nature: '23' },
    exchangeRate: cur === 'USD' ? 2.717 : cur === 'GBP' ? 3.4 : cur === 'TTD' ? 0.4 : 1, acks: {}, overrides: {}, documents: [], procedure: proc, items };
}

// assess a single draft and check the invariants that must always hold
function checkEntry(d, regime, label, stats) {
  let p = gl.prepare(d);
  for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true;
  p = gl.prepare(d);
  // every non-ok check must be resolvable (a fix, a place to go, or an ack) — never a dead end
  for (const c of p.checks) if (c.level !== 'ok' && !c.fix && !c.go && !c.ack) fail('check with no way to resolve it', `${label}: ${c.msg.slice(0, 70)}`);
  if (!p.ready) { stats.notReady++; return; }
  const a = p.assessment;
  // duty conserved: due + relieved + suspended ≥ 0 and consistent with the regime
  const full = r2(a.totalDue + (a.totalRelieved || 0) + (a.totalSuspended || 0));
  if (full < 0) fail('negative full duty', `${label}: ${full}`);
  if (regime === 'im7') {
    if (!a.suspended || a.totalDue !== 0) fail('IM7 not suspended', `${label}: due ${a.totalDue} suspended ${a.suspended}`);
    if (!(a.totalSuspended > 0)) fail('IM7 nothing at risk', label);
    if (!/<Extended_customs_procedure>7000</.test(p.xml)) fail('IM7 XML missing 7000', label);
    stats.dutySuspended += a.totalSuspended || 0; stats.im7++;
  } else if (regime === 'wh4') {
    if (a.suspended || !(a.totalDue > 0)) fail('WH4 should be assessed', `${label}: due ${a.totalDue}`);
    if (!/<Extended_customs_procedure>4070</.test(p.xml)) fail('WH4 XML missing 4070', label);
    if (!/<Previous_document_reference>/.test(p.xml)) fail('WH4 XML missing previous document', label);
    stats.dutyAssessed += a.totalDue; stats.wh4++;
  } else {
    if (a.suspended) fail('IM4 should not be suspended', label);
    stats.dutyAssessed += a.totalDue; stats.im4++;
  }
  // the SAD round-trips through the parser without crashing
  try { const node = OE.parseXml(p.xml); if (!node || !node.tag) fail('SAD XML did not parse', label); } catch (e) { fail('SAD XML parse threw', `${label}: ${e.message}`); }
  stats.entries++;
}

function makeHouses(n, voyage) {
  return Array.from({ length: n }, (_, i) => {
    const veh = chance(0.08);
    return { bol_reference: `${voyage}-H${i + 1}`, line_number: i + 1, consignee: `${pick(NAMES)} ${int(1, 999)}`, consignee_code: chance(0.6) ? '' : 'T' + int(1000000, 9999999),
      exporter: pick(['MIAMI FREIGHT FORWARD', 'MIAMI SHIPPER', 'GLOBAL CARGO']), departure: pick(PORTS), package_code: pick(['BX', 'CT', 'PK', 'PLT']), packages: int(1, 40), gross_kg: int(5, 1500),
      marks: 'MARKS', description: pick(['ELECTRONICS', 'FOODSTUFF, CLOTHING', 'HARDWARE', 'AUTO PARTS']), freight: int(50, 1200), freight_currency: 'USD', location_code: 'KTNCPA', kind: chance(0.3) ? 'awb' : 'bl',
      ...(veh ? { vehicle: { chassis: 'CHS' + int(10000, 99999), engine: 'ENG' + int(100, 999), cc: int(1000, 3500), odometer: int(0, 200000), make: pick(['TOYOTA', 'HONDA', 'NISSAN']), model: pick(['RAV4', 'FIT', 'XTRAIL']), year: int(2008, 2024), color: 'SILVER', condition: 'USED' } } : {}) };
  });
}

const S = { days: DAYS, consolidations: 0, standalone: 0, entries: 0, im4: 0, im7: 0, wh4: 0, notReady: 0, degroupages: 0, degroupageValid: 0, vehicles: 0, dutyAssessed: 0, dutySuspended: 0, houses: 0 };
const openBonds = [];   // IM7s created earlier in the month that WH4s can draw from later

for (let day = 1; day <= DAYS; day++) {
  // a few standalone home-use entries each day (walk-in importers)
  for (let i = 0; i < int(2, 8); i++) {
    S.standalone++;
    const h = makeHouses(1, `D${day}S${i}`)[0];
    checkEntry(draftFor(h, 'im4', {}), 'im4', `day${day} standalone ${i}`, S);
  }
  // some days bring a consolidated shipment
  if (chance(0.6)) {
    S.consolidations++;
    const voyage = `FX${day}${int(100, 999)}`, nHouses = int(3, 40);
    const houses = makeHouses(nHouses, voyage); S.houses += nHouses; S.vehicles += houses.filter(h => h.vehicle).length;
    const bond = { warehouse: 'PW' + String(int(1, 9)).padStart(3, '0'), im7Ref: `VCKTN 2026 C ${int(1000, 9999)}` };
    const date = new Date(Date.UTC(2026, 0, 1) + (day - 1) * 86400000).toISOString().slice(0, 10);   // a real date, day 1..N across the calendar
    const master = { office: 'VCKTN', voyage, date, reference: `MASTER-${voyage}`, loading: houses[0].departure, unloading: 'VCKTN' };

    // 1. generate the degroupage, validate against Customs' XSD, and re-import it
    const deg = MB.buildDegroupage(master, houses);
    if (deg.error) { fail('degroupage build error', JSON.stringify(deg.error).slice(0, 120)); }
    else {
      S.degroupages++;
      if (haveXmllint) { if (xsdValidates(deg.xml)) S.degroupageValid++; else fail('degroupage fails the XSD', voyage); }
      const reparsed = MX.parse(deg.xml);
      if (!reparsed.ok || reparsed.houses.length !== nHouses) fail('degroupage did not re-import', `${voyage}: ${reparsed.houses && reparsed.houses.length}/${nHouses}`);
    }

    // 2. the consolidation is mixed: each house goes into bond (IM7), clears direct (IM4), or (if an earlier bond exists) comes out (WH4)
    for (const h of houses) {
      const roll = rnd();
      let regime = 'im4';
      if (roll < 0.4) { regime = 'im7'; }                                   // into bond now
      else if (roll < 0.55 && openBonds.length) { regime = 'wh4'; }          // drawing from an earlier bond
      const useBond = regime === 'wh4' ? pick(openBonds) : bond;
      checkEntry(draftFor(h, regime, useBond), regime, `${voyage} ${h.bol_reference} ${regime}`, S);
      if (regime === 'im7') openBonds.push({ warehouse: bond.warehouse, im7Ref: `VCKTN 2026 C ${int(1000, 9999)}` });
    }
  }
}

console.log(`\nAccelerated month: ${S.days} working days`);
console.log(`  shipments: ${S.consolidations} consolidations (${S.houses} house waybills), ${S.standalone} standalone entries`);
console.log(`  entries assessed: ${S.entries}  (IM4 ${S.im4}, IM7 ${S.im7}, WH4 ${S.wh4}; ${S.notReady} needed more input)`);
console.log(`  degroupage files generated: ${S.degroupages}${haveXmllint ? `, XSD-valid ${S.degroupageValid}` : ' (xmllint absent — XSD check skipped)'}`);
console.log(`  vehicles: ${S.vehicles}`);
console.log(`  duty assessed (home use + ex-warehouse): EC$${S.dutyAssessed.toLocaleString(undefined, { maximumFractionDigits: 0 })}`);
console.log(`  duty suspended in bond (IM7):            EC$${S.dutySuspended.toLocaleString(undefined, { maximumFractionDigits: 0 })}`);
console.log(fails ? `\n${fails} INVARIANT FAILURE(S)` : '\nALL INVARIANTS HELD');
process.exit(fails ? 1 : 0);
