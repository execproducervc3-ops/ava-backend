// Weight check: a line whose value per kg, or weight per piece, doesn't fit the goods of its tariff line is flagged
// for the broker to confirm or correct. Run: node tests/weight-check.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
const { weightCheck, CHAPTER } = require('../netlify/functions/greenlane-weight.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const L = (d, q, a, kg, u = 'EA') => ({ description: d, quantity: q, unit: u, amount: a, origin: 'US', ...(kg !== undefined ? { net_kg: kg } : {}) });
const entry = (lines, codes, cur = 'USD', rate = 2.717) => ({ consigneeCode: 'T1', invoice: { number: 'W', currency: cur, incoterm: 'FOB', seller: { name: 'S', country: 'US' }, buyer: { name: 'B' }, charges: { external_freight: 50 }, lines },
  transport: { kind: 'awb', number: 'X', from: 'Miami', pieces: 1, gross_kg: 500 }, manifest: { manifest_ref: '1', bol_reference: 'X', packages: 1, gross_kg: 500, location_code: 'AIACS', bol_nature: '23' }, exchangeRate: rate, acks: {}, overrides: {}, items: codes.map(code => ({ code })) });
const flags = d => gl.prepare(d).checks.filter(c => /^wt/.test(c.id || ''));

// goods under the wrong tariff line
let f = flags(entry([L('Mobile phones', 20, 6000, 4)], ['39241090000']));
ok('phones entered as plastic kitchenware are flagged', f.length === 1 && /US\$1,500 a kilo/.test(f[0].msg) && /Tableware, kitchenware/.test(f[0].msg), f.map(c => c.msg).join(' | '));
ok('the notice can be confirmed, corrected, or taken to the line', f[0].ack === 'Weight and tariff line are right' && f[0].fix.path === 'invoice.lines.0.net_kg' && f[0].fix.value === 4 && f[0].go === 'line0');
ok('the same phones under 8517 are fine', flags(entry([L('Mobile phones', 20, 6000, 4)], ['85171300000'])).length === 0);
// a wrong weight or quantity
ok('25 kg a phone is flagged as weight per piece', /25\.00 kg each/.test((flags(entry([L('Smartphone', 10, 8000, 250)], ['85171300000']))[0] || {}).msg || ''));
ok('pieces only judged when counted (not boxes)', flags(entry([L('Smartphones', 2, 8000, 25, 'box')], ['85171300000'])).length === 0);
// Swift Pac's training sample really is impossible
ok("Swift Pac's sample: bread at 7 cents a kilo flagged", flags(entry([L('Bread', 1, 24.43, 321)], ['19059090000'])).length === 1);
ok("Swift Pac's sample: apples at US$44 a kilo flagged", flags(entry([L('Apples', 5, 319, 7.21)], ['08081000000'])).length === 1);
// ordinary goods pass
const fine = [[L('Paint (5 gls)', 34, 654.5, 321), '32091010000'], [L('Claw hammer', 48, 565.44, 200), '82052000000'], [L('T-shirts', 100, 600, 18), '61091010000'], [L('Rice 25kg bags', 40, 900, 1000), '10063041000'],
  [L('Beer 24 x 330ml', 50, 1100, 450), '22030010200'], [L('Laptops', 5, 3500, 12), '84713000000'], [L('Frozen chicken', 1, 2400, 1000), '02071400000'], [L('Plastic containers', 6, 24, 3), '39241090000']];
for (const [l, code] of fine) ok(`no flag for ordinary ${l.description}`, flags(entry([l], [code])).length === 0, flags(entry([l], [code])).map(c => c.msg).join(' | '));
// only weights from the documents are judged
ok('no weight on the invoice: nothing judged', flags(entry([L('Mobile phones', 20, 6000)], ['39241090000'])).length === 0);
ok('a pack size in the description counts as weight ("24 x 500g")', flags(entry([L('Pasta 24 x 500g', 10, 5000)], ['19021900000'])).length === 1);
// other currencies are converted
ok('TT$ prices converted before judging', flags(entry([L('Beer', 48, 190, 1)], ['22030010200'], 'TTD', 0.4313)).length === 1 && flags(entry([L('Beer', 48, 190, 17)], ['22030010200'], 'TTD', 0.4313)).length === 0);
// confirming clears it; correcting the weight clears it
const d = entry([L('Mobile phones', 20, 6000, 4)], ['39241090000']); d.acks.wt0 = true;
ok('confirmed by the broker: no longer asks', gl.prepare(d).checks.find(c => c.id === 'wt0').level !== 'check' || gl.prepare(d).checks.find(c => c.id === 'wt0').acked);
// every chapter has a sensible range
ok('every chapter range is low below high', Object.values(CHAPTER).every(([a, b]) => a > 0 && b > a));
ok('weightCheck ignores lines without a code or weight', weightCheck({ code: '', kg: 1, amount: 1, rate: 1 }) === null && weightCheck({ code: '85171300000', kg: 0, amount: 1, rate: 1 }) === null);

console.log(out.join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
