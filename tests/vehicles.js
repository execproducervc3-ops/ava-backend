// Motor vehicles: Green Lane's estimate against Customs' own vehicle calculator (customs.gov.vc/vehicle-calculator),
// figures read off the calculator on 2 Dec 2026 (US$ at 2.717, insurance 1% of invoice + shipping), the 12-year limit,
// and the checks for year, engine size and fuel.
// Run: node tests/vehicles.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
const VEH = require('../netlify/functions/greenlane-vehicle.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const draft = ({ code, year, price, freight, cc, fuel }) => {
  const d = { entryDate: '2026-12-02', invoice: { number: 'V1', date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'AUTO EXPORTS LLC', country: 'US' }, buyer: { name: 'JOHN SMITH' }, charges: {},
    lines: [{ description: 'Motor vehicle', quantity: 1, unit: 'EA', unit_price: price, amount: price, origin: 'JP', year, engine_cc: cc ?? null, fuel: fuel ?? null }] },
    transport: { kind: 'bl', number: 'BL123', from: 'Miami', pieces: 1, gross_kg: 1400, freight }, manifest: { manifest_ref: '2026 90', bol_reference: 'BL123', packages: 1, package_code: 'UN', gross_kg: 1400, location_code: 'KTNWH', bol_nature: '23' },
    consigneeCode: 'C0000006', exchangeRate: 2.717, acks: {}, overrides: {}, items: [{ code, source: 'broker', confidence: 1 }] };
  const p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true;
  return d;
};
const tax = (p, k) => (p.assessment.items[0].assessment.taxes.find(t => t.type === k) || {}).amount || 0;

// [what, code, year, invoice US$, shipping US$, calculator: value, duty, excise, CSC, surcharge, VAT, total] (EC$)
const CALC = [
  ['2018 petrol car 1801–2000cc', '87032340000', 2018, 10000, 1500, 31557.96, 9467.39, 9467.39, 1893.48, 703.13, 8494.29, 30025.67],
  ['2025 petrol car 1001–1500cc (cheap and new: surcharge)', '87032290000', 2025, 8000, 1200, 25246.36, 6311.59, 6311.59, 1514.78, 3300.00, 6829.49, 24267.46],
  ['2016 petrol car over 3000cc', '87032490000', 2016, 9000, 1200, 27990.53, 8397.16, 8397.16, 1679.43, 28050.00, 11922.29, 58446.04],
  ['2020 petrol hybrid 1801–2000cc', '87036000500', 2020, 12000, 1200, 36223.04, 7244.61, 7244.61, 2173.38, 562.50, 8551.70, 25776.80],
  ['2019 diesel pickup under 3.5 t', '87042190100', 2019, 15000, 2000, 46650.89, 4665.09, 27990.53, 2799.05, 3200.00, 13648.89, 52303.57],
  ['2023 electric car 51–65 kWh', '87038000300', 2023, 20000, 2000, 60371.74, 12074.35, 12074.35, 3622.30, 450.00, 14174.84, 42395.84],
  ['2026 petrol car 1801–2000cc (dear and new: no surcharge)', '87032340000', 2026, 30000, 2000, 87813.44, 26344.03, 26344.03, 5268.81, 0, 23323.25, 81280.12],
];
for (const [what, code, year, price, freight, val, duty, exc, csc, sur, vat, total] of CALC) {
  const p = gl.prepare(draft({ code, year, price, freight }));
  if (!p.ready) { ok(what + ': entry ready', false, p.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' / ')); continue; }
  const a = p.assessment.items[0].assessment;
  const near = (x, y, t = 0.011) => Math.abs(x - y) <= t;
  ok(`${what}: value ${val}`, near(a.customsValue, val), a.customsValue);
  ok(`${what}: duty, excise, service charge`, near(tax(p, 'ICD'), duty) && near(tax(p, 'EXT'), exc) && near(tax(p, 'CSC'), csc), [tax(p, 'ICD'), tax(p, 'EXT'), tax(p, 'CSC')].join(', '));
  ok(`${what}: vehicle surcharge ${sur}`, near(tax(p, 'VSUR'), sur), tax(p, 'VSUR'));
  // the calculator adds unrounded figures for the VAT base; ASYCUDA (and Green Lane) add the rounded ones: a cent either way
  ok(`${what}: VAT (surcharge in its base)`, near(tax(p, 'VAT'), vat, 0.021), tax(p, 'VAT'));
  ok(`${what}: total ${total}`, near(a.total, total, 0.03), a.total);
}

// the 12-year limit, and the year
let p = gl.prepare(draft({ code: '87032490000', year: 2012, price: 5000, freight: 1200 }));
ok('a 14-year-old vehicle is stopped: over 12 years may not be imported', p.checks.some(c => c.level === 'stop' && /over 12 years old may not be imported/.test(c.msg)));
p = gl.prepare(draft({ code: '87032490000', year: 2014, price: 5000, freight: 1200 }));
ok('a 12-year-old vehicle is allowed', !p.checks.some(c => /may not be imported/.test(c.msg)) && p.ready);
p = gl.prepare(draft({ code: '87032340000', year: null, price: 10000, freight: 1500 }));
ok('no year: stopped, with a box to enter it', p.checks.some(c => c.level === 'stop' && /year of manufacture/.test(c.msg) && c.fix && /year$/.test(c.fix.path)));
p = gl.prepare(draft({ code: '87032340000', year: 2030, price: 10000, freight: 1500 }));
ok('a year in the future is stopped', p.checks.some(c => c.level === 'stop' && /isn't a possible year/.test(c.msg)));

// engine size and fuel against the tariff line
p = gl.prepare(draft({ code: '87032340000', year: 2018, price: 10000, freight: 1500, cc: 2400 }));
ok('a 2400cc engine on the 1801–2000cc line is stopped', p.checks.some(c => c.level === 'stop' && /2400cc engine doesn't fit/.test(c.msg)));
p = gl.prepare(draft({ code: '87032340000', year: 2018, price: 10000, freight: 1500, cc: 1998 }));
ok('a 1998cc engine on that line is fine', !p.checks.some(c => /doesn't fit/.test(c.msg)));
p = gl.prepare(draft({ code: '87032340000', year: 2018, price: 10000, freight: 1500, fuel: 'diesel' }));
ok('a diesel invoice on a petrol line is flagged', p.checks.some(c => /says diesel/.test(c.msg)));
p = gl.prepare(draft({ code: '87033223000', year: 2018, price: 10000, freight: 1500, fuel: 'Diesel' }));
ok('diesel on a diesel line is fine', !p.checks.some(c => /says Diesel/i.test(c.msg)));

// coverage: every type in Customs' calculator is known
const types = Object.keys(VEH.data().types);
ok('every vehicle type in the calculator is in the tables (106 codes)', types.length >= 106, types.length);
ok('every type has its rates', types.every(c => { const t = VEH.vehicle(c); return t.duty != null && t.csc != null && (t.noSurcharge || t.size != null); }));
ok('diesel cars, buses, trucks and road tractors are covered', ['87033223000', '87021021000', '87042190100', '87012100000'].every(c => VEH.vehicle(c)));
ok('road tractors pay no surcharge', VEH.surcharge('87012100000', 7, 30000).amount === 0);
ok('vehicle parts (8708) are not treated as vehicles', !VEH.vehicle('87089190000'));

console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
