// Each cost in its own currency, as ASYCUDA records it (real SVG entries, Dec 2026: a TT$ invoice with freight in US$ at
// 2.717 and the 1% insurance in EC$ at rate 1). Run: node tests/cost-currency.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const base = (extra = {}) => { const d = { invoice: { number: 'T1', date: '2026-10-09', currency: 'TTD', incoterm: 'FOB', seller: { name: 'S', country: 'TT' }, buyer: { name: 'B' }, charges: {},
    lines: [{ description: 'Cream cheese', quantity: 10, unit: 'EA', amount: 2228, origin: 'TT', net_kg: 20 }] },
  transport: { kind: 'bl', number: 'B1', from: 'Port of Spain', gross_kg: 25, freight: 80, freight_currency: 'USD' }, manifest: { manifest_ref: '2026 1155', bol_reference: 'B1', packages: 1, package_code: 'PK', gross_kg: 25, location_code: 'KTNWH', marks: 'AS ADDR.' },
  consigneeCode: 'C0000001', exchangeRate: 0.4313, acks: {}, overrides: {}, items: [{ code: '04061000000', source: 'broker', confidence: 1 }], ...extra };
  let p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true; return d; };
const tag = (xml, t) => (xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1] || '';
const val = (blk, t) => (blk.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1];

let p = gl.prepare(base());
ok('entry ready', p.ready, p.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' / '));
ok('freight from the waybill stays in US$ at 2.717', p.costs.currency.externalFreight === 'USD' && p.costs.rate.externalFreight === 2.717 && p.costs.externalFreight === 80);
ok('the 1% insurance is in EC$ at rate 1', p.costs.currency.insurance === 'XCD' && p.costs.rate.insurance === 1);
const v = p.assessment.items[0].assessment;
ok('customs value: TT$2,228 × 0.4313 + US$80 × 2.717 + insurance', Math.abs(v.customsValue - (2228 * 0.4313 + 80 * 2.717 + p.costs.insurance)) < 0.02, v.customsValue);
ok('insurance: 1% of the EC$ C&F value, cut to the cent', p.costs.insurance === Math.floor((2228 * 0.4313 + 80 * 2.717) + 1e-9) / 100, p.costs.insurance);
const gf = tag(p.xml, 'Gs_external_freight'), gi = tag(p.xml, 'Gs_insurance'), ginv = tag(p.xml, 'Gs_Invoice');
ok('entry file: freight written as US$80 at 2.717', val(gf, 'Currency_code') === 'USD' && val(gf, 'Amount_foreign_currency') === '80.00' && val(gf, 'Currency_rate') === '2.717' && val(gf, 'Amount_national_currency') === '217.36', gf.replace(/\s+/g, ' '));
ok('entry file: insurance written in EC$ at rate 1', val(gi, 'Currency_code') === 'XCD' && val(gi, 'Currency_rate') === '1', gi.replace(/\s+/g, ' '));
ok('entry file: the invoice stays in TT$ at 0.4313', val(ginv, 'Currency_code') === 'TTD' && val(ginv, 'Currency_rate') === '0.4313');
// header totals in EC$ add up the items' own costs, each at its own currency's rate (not the invoice's TT$ rate)
{ const val2 = t => Number((p.xml.match(new RegExp(`<Valuation>[\\s\\S]*?<${t}>([^<]*)</${t}>`)) || [])[1]);
  const k = v.costsXCD, costX = Math.round(((k.externalFreight || 0) + (k.internalFreight || 0) + (k.insurance || 0) + (k.otherCost || 0) - (k.deduction || 0)) * 100) / 100;
  ok('entry file: Total_cost is the EC$ freight and insurance (US$80 at 2.717 + EC$ insurance)', Math.abs(val2('Total_cost') - costX) < 0.011 && Math.abs(costX - (217.36 + p.costs.insurance)) < 0.011, `${val2('Total_cost')} vs ${costX}`);
  ok('entry file: Total_CIF is the customs value', Math.abs(val2('Total_CIF') - v.customsValue) < 0.011, `${val2('Total_CIF')} vs ${v.customsValue}`);
  ok('entry file: Value_details matches Total_cost', Math.abs(Number(val(p.xml, 'Value_details')) - costX) < 0.011, val(p.xml, 'Value_details')); }
// an entry opened from ASYCUDA keeps each line's own gross weight when they add up to the manifest's
{ const d2 = base(); d2.invoice.lines = [{ description: 'A', quantity: 1, amount: 1000, origin: 'TT', net_kg: 10, gross_kg: 16 }, { description: 'B', quantity: 1, amount: 1228, origin: 'TT', net_kg: 5.82, gross_kg: 9 }];
  d2.items = [{ code: '04061000000', source: 'broker', confidence: 1 }, { code: '04061000000', source: 'broker', confidence: 1 }];
  const w = gl.prepare(d2).assessment.items.map(i => i.grossKg);
  ok("each line's own gross weight kept (16 + 9 = the manifest's 25)", w[0] === 16 && w[1] === 9, JSON.stringify(w));
  d2.invoice.lines[1].gross_kg = 3;   // doesn't add up: shared out by net weight as before
  const w2 = gl.prepare(d2).assessment.items.map(i => i.grossKg);
  ok('gross weights that don\'t add up to the manifest are shared out by net weight', Math.abs(w2[0] + w2[1] - 25) < 0.01 && w2[0] !== 16, JSON.stringify(w2)); }
const itf = tag(p.xml, 'item_external_freight');
ok('item freight in US$ too', val(itf, 'Currency_code') === 'USD' && val(itf, 'Currency_rate') === '2.717');
// another currency needs its rate
p = gl.prepare(base({ transport: { kind: 'bl', number: 'B1', from: 'Port of Spain', gross_kg: 25, freight: 300, freight_currency: 'BBD' } }));
ok('freight in BB$ with no BB$ rate: stopped, with a box for the rate', p.checks.some(c => c.level === 'stop' && /BBD rate to EC\$/.test(c.msg) && c.fix && c.fix.path === 'rates.BBD'));
p = gl.prepare(base({ transport: { kind: 'bl', number: 'B1', from: 'Port of Spain', gross_kg: 25, freight: 300, freight_currency: 'BBD' }, rates: { BBD: 1.3568 } }));
ok('... and with the rate entered, BB$300 × 1.3568', p.ready && p.costs.rate.externalFreight === 1.3568 && /<Currency_code>BBD<\/Currency_code>/.test(tag(p.xml, 'Gs_external_freight')));
// the broker can say freight on the invoice is in another currency
const d2 = base({ transport: { kind: 'bl', number: 'B1', from: 'Port of Spain', gross_kg: 25 } }); d2.invoice.charges.external_freight = 80; d2.costCurrency = { external_freight: 'USD' };
p = gl.prepare(d2);
ok('freight on the invoice marked as US$ by the broker', p.costs.currency.externalFreight === 'USD' && p.costs.externalFreight === 80);
// unchanged when everything is in one currency
const d3 = base({ invoice: { number: 'U1', currency: 'USD', incoterm: 'FOB', seller: { name: 'S', country: 'US' }, buyer: { name: 'B' }, charges: { external_freight: 50 }, lines: [{ description: 'x', quantity: 1, unit: 'EA', amount: 500, origin: 'US', net_kg: 5 }] }, exchangeRate: 2.717, transport: { kind: 'bl', number: 'B1', from: 'Miami', gross_kg: 6 } });
p = gl.prepare(d3);
ok('all in US$: freight in US$, the 1% insurance in EC$ (5.50 × 2.717 → 14.94)', p.costs.currency.externalFreight === 'USD' && p.costs.insurance === Math.floor(550 * 2.717 + 1e-9) / 100);
console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
