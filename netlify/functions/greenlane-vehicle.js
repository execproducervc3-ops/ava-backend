// Motor vehicles (Dec 2026): the vehicle surcharge, the rates Customs' own vehicle calculator applies, and the age limit.
//
//   surcharge = EC$1,000 × age factor × size factor × value factor        (Customs Duties (Amendment) Act No. 21 of 2022,
//   size: engine cc (cars), battery kWh (electric), seats (buses),          Seventh Schedule; value factor read by age band
//         g.v.w. (goods vehicles), a fixed factor (special purpose)         and the vehicle's customs value in EC$)
//   VAT base = value + import duty + excise + service charge + surcharge
//   no motor vehicle over 12 years old may be imported
//
// The tables in greenlane-data/svg-vehicles.json were read off Customs' vehicle calculator (customs.gov.vc/vehicle-calculator)
// for every vehicle type it offers and every age and value band (tools/vehicles/build.js), so Green Lane gives the
// calculator's answer. Where the published Act and the calculator differ, the calculator's figure is kept.
const fs = require('fs');
const path = require('path');

let V = null;
function data() {
  if (V) return V;
  for (const f of [path.join(__dirname, 'greenlane-data', 'svg-vehicles.json'), path.join(process.env.LAMBDA_TASK_ROOT || '', 'netlify/functions/greenlane-data/svg-vehicles.json')]) {
    try { V = JSON.parse(fs.readFileSync(f, 'utf8')); return V; } catch (e) {}
  }
  V = { types: {}, classes: {}, maxAge: 12, base: 1000 };
  return V;
}

const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const vehicle = (code) => data().types[String(code || '')] || null;

// age as Customs counts it: the year of the entry less the year of manufacture
function ageOf(year, when) {
  const y = Number(year); if (!(y > 1900)) return null;
  const now = when ? new Date(when) : new Date();
  return now.getUTCFullYear() - y;
}

// which band a figure falls in: bands are upper limits (inclusive), the last one open-ended
const band = (limits, x) => { for (let i = 0; i < limits.length; i++) if (x <= limits[i]) return i; return limits.length; };

// The surcharge for one vehicle: amount and how it was worked out
function surcharge(code, age, valueXcd) {
  const t = vehicle(code); if (!t || age == null || !(valueXcd >= 0)) return null;
  const c = data().classes[t.cls]; if (!c) return null;
  if (t.noSurcharge) return { amount: 0, why: 'no surcharge on this type' };
  const ai = band(c.ageBands, age), vi = band(c.valueBands, valueXcd);
  const ageF = c.ageFactors[ai], valF = (c.matrix[vi] || [])[ai], sizeF = t.size;
  if (ageF == null || valF == null || sizeF == null) return null;
  return { amount: r2(data().base * ageF * sizeF * valF), base: data().base, ageFactor: ageF, sizeFactor: sizeF, valueFactor: valF, ageBand: c.ageLabels[ai], valueBand: c.valueLabels[vi] };
}

module.exports = { data, vehicle, ageOf, surcharge, maxAge: () => data().maxAge };
