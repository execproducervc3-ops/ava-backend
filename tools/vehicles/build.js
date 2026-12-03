// Builds netlify/functions/greenlane-data/svg-vehicles.json from readings of Customs' vehicle calculator
// (customs.gov.vc/vehicle-calculator), taken in the browser for every vehicle type it offers and, per class, every age band
// against every value band. Input: tools/vehicles/calculator-readings.json
//   { types: { code: { cat, desc, duty, excise, csc, sur } }   (each type at 2 years old, EC$30,000)
//     grid:  { cls: { rep, readings: [[age, valueXcd, surcharge], ...] } },
//     boundary: [[age, valueXcd, surcharge], ...]                (cars, ages 2/4/6/8, to fix which band a boundary age is in)
//     prohibited: [[code, age], ...] }
// Run: node tools/vehicles/build.js
//
// The surcharge is EC$1,000 × age factor × size factor × value factor. Only the product can be read off the calculator,
// so the age factors and one size factor per class are taken from the Act (Act No. 21 of 2022, Seventh Schedule), and the
// value factors and every other size factor are worked out from the readings. The result gives the calculator's figure
// for every reading; each band is checked against all the readings that fall in it.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '../..');
const IN = JSON.parse(fs.readFileSync(path.join(__dirname, 'calculator-readings.json'), 'utf8'));

// classes: which types belong, the age bands (upper limits, years) and age factors from the Act, the type whose size factor
// anchors the class, and that factor
const CLASSES = {
  car:      { name: 'Cars and SUVs (petrol, diesel, hybrid)', match: (c, cat) => cat === '2', ageBands: [2, 4, 6, 8], ageFactors: [1, 2, 3, 3.75, 5.5], anchor: '87032340000', anchorSize: 0.75, size: 'engine' },
  electric: { name: 'Electric cars', match: (c, cat) => cat === '3' && c !== '87039000000', ageBands: [2, 4, 6, 8], ageFactors: [1, 2, 3, 4, 5], anchor: '87038000300', anchorSize: 0.75, size: 'battery' },
  other8703:{ name: 'Other passenger vehicles (8703.90)', match: (c) => c === '87039000000', ageBands: [2, 4, 6, 8], ageFactors: [1, 2, 3, 4, 5], anchor: '87039000000', anchorSize: 0.85, size: 'fixed' },   // the Act says 0.75; the calculator charges as 0.85
  bus:      { name: 'Buses and minibuses', match: (c, cat) => cat === '1', ageBands: [2, 4, 6, 10], ageFactors: [1, 2, 3, 4, 5], anchor: '87029021000', anchorSize: 0.75, size: 'seats' },
  goods:    { name: 'Goods vehicles', match: (c, cat) => cat === '4', ageBands: [2, 4, 6, 10], ageFactors: [1, 2, 3, 4, 5], anchor: '87042190100', anchorSize: 1.0, size: 'weight', valueEdges: [13000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 55000, 60000, 65000] },   // the calculator has three more bands above EC$50,000
  special:  { name: 'Special purpose vehicles', match: (c, cat) => cat === '5', ageBands: [2, 4, 6, 8], ageFactors: [1, 2, 3, 4, 5], anchor: '87059000000', anchorSize: 1.0, size: 'fixed' },
  tractor:  { name: 'Road tractors for semi-trailers', match: (c, cat) => cat === '6', noSurcharge: true },
};
const VALUE_EDGES = [13000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000];
const band = (limits, x) => { for (let i = 0; i < limits.length; i++) if (x <= limits[i]) return i; return limits.length; };
const money = (n) => n.toLocaleString('en-US');
const labels = (limits, unit) => [...limits.map((u, i) => i === 0 ? `up to ${unit}${money(u)}` : `${unit}${money(limits[i - 1] + (unit ? 1 : 0))}–${unit}${money(u)}`.replace(/^(\d+)–/, (m, a) => `${a}–`)), `over ${unit}${money(limits[limits.length - 1])}`];
const ageLabels = (b) => [...b.map((u, i) => i === 0 ? `up to ${u} years` : `${b[i - 1]}–${u} years`), `over ${b[b.length - 1]} years`];
const problems = [];

const out = { _source: 'Read off Customs\' vehicle calculator (customs.gov.vc/vehicle-calculator) for every type and every age and value band, ' + (IN.readAt || '') + '; age factors and one size factor per class from Act No. 21 of 2022 (Seventh Schedule). surcharge = base × age factor × size factor × value factor (value in EC$).',
  base: 1000, maxAge: 12, classes: {}, types: {} };

for (const [cls, C] of Object.entries(CLASSES)) {
  if (C.noSurcharge) { out.classes[cls] = { name: C.name, noSurcharge: true }; continue; }
  const G = IN.grid[cls]; if (!G) { problems.push(`${cls}: no grid readings`); continue; }
  const anchorSize = C.anchorSize;
  const EDGES = C.valueEdges || VALUE_EDGES, nA = C.ageBands.length + 1, nV = EDGES.length + 1;
  const cells = Array.from({ length: nV }, () => Array(nA).fill(null));
  const seen = Array.from({ length: nV }, () => Array.from({ length: nA }, () => []));
  for (const [age, val, sur] of G.readings) {
    const ai = band(C.ageBands, age), vi = band(EDGES, val);
    const f = Math.round(sur / (out.base * C.ageFactors[ai] * anchorSize) * 10000) / 10000;   // factors are printed to 4 places; a reading is already rounded to the cent
    seen[vi][ai].push([age, val, sur, f]);
    if (cells[vi][ai] === null) cells[vi][ai] = f;
    else if (Math.abs(cells[vi][ai] - f) > 0.0001) problems.push(`${cls}: readings in one band disagree (value band ${vi}, age band ${ai}): ${JSON.stringify(seen[vi][ai])}`);
  }
  // bands the readings never reached copy the nearest lower value band (the top bands repeat in the Act)
  for (let vi = 0; vi < nV; vi++) for (let ai = 0; ai < nA; ai++) if (cells[vi][ai] === null) { problems.push(`${cls}: no reading for value band ${vi}, age band ${ai}`); }
  out.classes[cls] = { name: C.name, size: C.size, ageBands: C.ageBands, ageFactors: C.ageFactors, ageLabels: ageLabels(C.ageBands), valueBands: EDGES, valueLabels: labels(EDGES, 'EC$'), matrix: cells };
}

// each type: its rates and size factor (its surcharge against its class anchor's, at the same age and value)
for (const [code, t] of Object.entries(IN.types)) {
  const cls = Object.keys(CLASSES).find(k => CLASSES[k].match(code, t.cat)); if (!cls) { problems.push(`${code}: no class`); continue; }
  const C = CLASSES[cls], a = IN.types[C.anchor];
  const d = t.desc || '';
  const cc = (() => { let m = d.match(/(\d+)cc\s*-\s*(\d+)cc/i); if (m) return [Number(m[1]), Number(m[2])]; m = d.match(/under (\d+)cc/i); if (m) return [0, Number(m[1])]; m = d.match(/over (\d+)cc/i); if (m) return [Number(m[1]) + 1, 99999]; return null; })();
  const fuel = (d.match(/^\[([^\]]+)\]/) || [])[1] || null;
  const T = { cls, label: d.replace(/\s+/g, ' ').trim(), duty: t.duty, excise: t.excise || 0, csc: t.csc };
  if (cc) T.cc = cc;
  if (fuel && !/other/i.test(fuel)) T.fuel = fuel.replace(/^Gas$/i, 'gasoline').replace(/^Gas-/i, 'gasoline-').toLowerCase();
  if (C.noSurcharge) T.noSurcharge = true;
  else if (a && a.sur > 0) T.size = Math.round(t.sur / a.sur * C.anchorSize * 10000) / 10000;
  else problems.push(`${code}: its class anchor has no surcharge to compare with`);
  if (!C.noSurcharge && t.sur === 0) T.noSurcharge = true;
  out.types[code] = T;
}

// check: every reading is reproduced
const V = { data: () => out };
const sur = (code, age, val) => { const t = out.types[code], c = out.classes[t.cls]; if (t.noSurcharge || c.noSurcharge) return 0; const ai = band(c.ageBands, age), vi = band(c.valueBands, val); return Math.round(out.base * c.ageFactors[ai] * t.size * c.matrix[vi][ai] * 100) / 100; };
let checked = 0, wrong = 0;
for (const [cls, G] of Object.entries(IN.grid)) for (const [age, val, s] of G.readings) { checked++; const got = sur(G.rep, age, val); if (Math.abs(got - s) > 0.01) { wrong++; problems.push(`grid ${cls} age ${age} EC$${val}: calculator ${s}, tables ${got}`); } }
for (const [code, t] of Object.entries(IN.types)) { if (!out.types[code]) continue; checked++; const got = sur(code, 2, 30000); if (Math.abs(got - t.sur) > 0.01) { wrong++; problems.push(`type ${code}: calculator ${t.sur}, tables ${got}`); } }
for (const [age, val, s] of IN.boundary || []) { checked++; const got = sur('87032340000', age, val); if (Math.abs(got - s) > 0.01) { wrong++; problems.push(`boundary age ${age}: calculator ${s}, tables ${got}`); } }
for (const [cls, age, val, s] of IN.edges || []) { checked++; const got = sur(IN.grid[cls].rep, age, val); if (Math.abs(got - s) > 0.01) { wrong++; problems.push(`band edge ${cls} age ${age} EC$${val}: calculator ${s}, tables ${got}`); } }
for (const [code, age] of IN.prohibited || []) if (age <= out.maxAge) problems.push(`${code} refused at age ${age}, inside the ${out.maxAge}-year limit`);

fs.writeFileSync(path.join(root, 'netlify/functions/greenlane-data/svg-vehicles.json'), JSON.stringify(out) + '\n');
console.log(`svg-vehicles.json: ${Object.keys(out.types).length} types, ${Object.keys(out.classes).length} classes; ${checked} calculator readings checked, ${wrong} not reproduced`);
if (problems.length) { console.log('\nPROBLEMS:\n' + problems.join('\n')); process.exitCode = 1; }
