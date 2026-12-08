// Landed: BE FORWARD stock list parsing and the St Vincent landed cost / price-control ceiling.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const L = require('../netlify/functions/landed-core');
const { search } = require('../netlify/functions/landed-api');

let pass = 0, fail = 0;
const r2s = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, '-', e.message); } };

const html = fs.readFileSync(path.join(__dirname, 'fixtures/landed/stocklist-rows.html'), 'utf8');
const p = L.parseList(html);
const [cx8, camroad, fit, sonata] = p.cars;
const NOW = '2026-12-08';

t('reads the match count and every row', () => { assert.strictEqual(p.total, 411060); assert.strictEqual(p.cars.length, 4); });
t('row fields', () => {
  assert.strictEqual(cx8.ref, 'CD704106'); assert.strictEqual(cx8.fobUsd, 10360); assert.strictEqual(cx8.cifUsd, 14055);
  assert.strictEqual(cx8.cc, 2480); assert.strictEqual(cx8.year, 2019); assert.strictEqual(cx8.month, 8);
  assert.strictEqual(cx8.fuel, 'Petrol'); assert.strictEqual(cx8.steering, 'Right'); assert.strictEqual(cx8.seats, 7);
  assert.strictEqual(cx8.stockArea, '47'); assert.strictEqual(cx8.port, 'Kingstown');
  assert.strictEqual(cx8.url, 'https://www.beforward.jp/mazda/cx-8/cd704106/id/15669594/');
});
t('discounted row: sale price, not the old price', () => { assert.strictEqual(camroad.fobUsd, 48380); assert.strictEqual(camroad.wasUsd, 49370); });
t('hybrid takes the not-chargeable hybrid line', () => assert.strictEqual(L.classify(fit).code, '87034000200'));
t('petrol 2,480cc line', () => assert.strictEqual(L.classify(cx8).code, '87032350000'));
t('left-hand drive / Korea stock excluded', () => assert.strictEqual(L.assess(sonata, NOW).why, 'left-hand drive'));
t('electric needs battery size', () => assert.ok(/battery/.test(L.classify({ ...fit, fuel: 'Electric' }).why)));
t('10+ seats is a bus', () => assert.ok(/bus/.test(L.classify({ ...cx8, seats: 10 }).why)));

const a = L.assess(cx8, NOW);
t('CIF = (FOB + freight & insurance) x 2.70', () => { assert.strictEqual(a.cifXcd, 37948.5); assert.strictEqual(a.freightXcd, 9976.5); });
t('duty 30%, excise 30% of value, CSC 6%', () => { assert.strictEqual(a.duty, 11384.55); assert.strictEqual(a.excise, 11384.55); assert.strictEqual(a.csc, 2276.91); });
t('surcharge from Customs tables (age 8, EC$35-40k, 0.8)', () => assert.strictEqual(a.surcharge, 450));
t('VAT 16% on value + duty + CSC + excise + surcharge', () => assert.strictEqual(a.vat, Math.round((37948.5 + 11384.55 + 2276.91 + 11384.55 + 450) * 0.16 * 100) / 100));
t('landed = CIF + taxes', () => assert.strictEqual(a.landed, Math.round((a.cifXcd + a.taxes) * 100) / 100));
t('legal ceiling = landed + 30% of CIF', () => { assert.strictEqual(a.markup, 11384.55); assert.strictEqual(a.maxPrice, Math.round((a.landed + a.markup) * 100) / 100); });
t('age counted when the car lands (7 weeks on)', () => { assert.strictEqual(a.clears, '2027-01-26'); assert.strictEqual(a.age, 8); });
t('over 12 years when it lands is refused', () => assert.ok(/over 12/.test(L.assess({ ...cx8, year: 2014 }, NOW).why)));
t('no Kingstown price is refused', () => assert.strictEqual(L.assess({ ...cx8, port: 'Mombasa' }, NOW).why, 'no Kingstown price'));
t('list address carries Kingstown, insurance on, warranty off', () => {
  const u = L.listUrl({ body: 6, page: 2, yearFrom: 2014 });
  for (const s of ['tp_country_id=82', 'alt_port_id=80', 'insurance=1', 'protection=0', 'veh_type=6', 'page=2', 'mfg_year_from=2014']) assert.ok(u.includes(s), s);
});

const cars = p.cars.map((c) => L.assess(c, NOW)).filter((x) => x.eligible).map((x) => ({ ...x, body: 'SUV' }));
t('search: cheapest landed first by default', () => assert.strictEqual(search(cars, {}).cars[0].ref, 'AB123456'));
t('search: text and fuel filters', () => { assert.strictEqual(search(cars, { q: 'mazda' }).total, 1); assert.strictEqual(search(cars, { fuel: 'Hybrid' }).total, 1); });
t('search: landed budget', () => assert.ok(search(cars, { landedMax: 80000 }).cars.every((c) => c.landed <= 80000)));

// ---- any goods (needs the tariff; greenlane-core reads env at load)
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost'; process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const G = require('../netlify/functions/landed-goods');
t('tariff search matches word starts (tyre is not styrene, rum is not durum)', () => {
  assert.ok(G.tariffSearch('tyres').every((l) => !/styrene/i.test(l.desc)));
  assert.ok(G.tariffSearch('rum').every((l) => !/durum/i.test(l.desc)));
  assert.ok(G.tariffSearch('sunglasses').some((l) => l.code === '90041000000'));
});
t('tariff search by code digits', () => assert.ok(G.tariffSearch('9004').every((l) => l.code.startsWith('9004'))));
const basket = G.goodsCost({ currency: 'USD', freight: 40, insurance: 0, localXcd: 25, items: [
  { code: '62044200000', desc: 'cotton dresses', unitPrice: 8, qty: 10 }, { code: '90041000000', desc: 'sunglasses', unitPrice: 3, qty: 20 }] });
t('freight shared by value, as Customs does', () => { assert.strictEqual(basket.items[0].freightXcd, 61.71); assert.strictEqual(basket.items[1].freightXcd, 46.29); assert.strictEqual(basket.totals.freightXcd, 108); });
t('goods taxes: duty 20%, CSC 6%, VAT 16% on value+duty+CSC', () => { const x = basket.items[0]; assert.strictEqual(x.duty, 55.54); assert.strictEqual(x.csc, 16.66); assert.strictEqual(x.vat, Math.round((x.valueXcd + x.duty + x.csc) * 0.16 * 100) / 100); });
t('local costs shared by value and in landed', () => { assert.strictEqual(r2s(basket.items.reduce((s, x) => s + x.localXcd, 0)), 25); assert.strictEqual(basket.totals.landed, r2s(basket.totals.valueXcd + basket.totals.taxes + 25)); });
t('per unit = landed / qty', () => assert.strictEqual(basket.items[0].perUnit, Math.round(basket.items[0].landed / 10 * 100) / 100));
t('EC$ prices are not converted', () => assert.strictEqual(G.goodsCost({ currency: 'XCD', items: [{ code: '90041000000', unitPrice: 100, qty: 1 }] }).items[0].priceXcd, 100));
t('item without tariff line is reported, not priced', () => { const r = G.goodsCost({ items: [{ unitPrice: 5 }] }); assert.strictEqual(r.items.length, 0); assert.ok(/tariff/.test(r.problems[0].why)); });
t('rum: excise per litre needs litres', () => { const code = G.tariffSearch('rum').find((l) => l.exciseKind === 'per').code;
  const r = G.goodsCost({ items: [{ code, unitPrice: 20, qty: 6, litres: 4.5 }] }); assert.ok(r.items[0].excise > 0);
  assert.ok(G.goodsCost({ items: [{ code, unitPrice: 20, qty: 6 }] }).problems.some((p) => /litre/.test(p.why))); });
const FW = require('../netlify/functions/landed-forwarders');
t('eZone: whole weight at its tier rate, rounded up to the lb', () => { assert.strictEqual(FW.quote('ezone', 0.4, 10).freightUsd, 5.95); assert.strictEqual(FW.quote('ezone', 4.2, 10).freightUsd, 20); assert.strictEqual(FW.quote('ezone', 60, 10).freightUsd, 222); });
t('Island Bargains: first lb + each lb after, 1.5% of goods as insurance', () => { const q = FW.quote('islandbargains', 3, 200); assert.strictEqual(q.freightUsd, 13.25); assert.strictEqual(q.insuranceUsd, 3); });
t('other forwarder uses the typed rate', () => assert.strictEqual(FW.quote('other', 5, 0, { ratePerLb: 3.5 }).freightUsd, 17.5));
const viaFw = G.goodsCost({ currency: 'USD', forwarder: 'islandbargains', weightLb: 3, storeShipping: 5, items: [{ code: '90041000000', unitPrice: 50, qty: 4 }] });
t('forwarder freight + insurance + store shipping go into the customs value', () => { assert.strictEqual(viaFw.shipping.freightUsd, 13.25); assert.strictEqual(viaFw.items[0].freightXcd, Math.round((13.25 + 3 + 5) * 2.7 * 100) / 100); });
t('EC$ order: forwarder US$ freight converted at 2.70, not twice', () => { const r = G.goodsCost({ currency: 'XCD', forwarder: 'ezone', weightLb: 2, items: [{ code: '90041000000', unitPrice: 100, qty: 1 }] }); assert.strictEqual(r.items[0].freightXcd, Math.round(10.3 * 2.7 * 100) / 100); });

// typed-in vehicle
const v = L.vehicleCost({ fobUsd: '10360', freightUsd: '3695', year: '2019', cc: '2480', fuel: 'Petrol', seats: '7', localXcd: '500' }, NOW);
t('typed vehicle = listed vehicle, plus local costs in landed and ceiling', () => { assert.strictEqual(v.cifXcd, 37948.5); assert.strictEqual(v.landed, r2s(a.landed + 500)); assert.strictEqual(v.maxPrice, r2s(v.landed + v.markup)); });
t('typed vehicle too old', () => assert.ok(/over 12/.test(L.vehicleCost({ fobUsd: 3000, freightUsd: 3000, year: 2013, cc: 1300, fuel: 'Petrol' }, NOW).why)));

console.log(`landed: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

// thumbnails: the page's own product picture
{
  const { pageImage, pageFacts } = require('../netlify/functions/landed-read.js');
  const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exitCode = 1; } else console.log('ok -', m); };
  ok(pageImage({ 'og:image': 'https://img.ltwebstatic.com/a/b.jpg' }, '') === 'https://img.ltwebstatic.com/a/b.jpg', 'og:image used');
  ok(pageImage({ 'og:image': '//cdn.x.com/p.jpg' }, '') === 'https://cdn.x.com/p.jpg', 'protocol-relative made https');
  ok(pageImage({ 'og:image': 'http://x.com/p.jpg' }, '') === null, 'plain http refused');
  ok(pageImage({ 'og:image': 'javascript:alert(1)' }, '') === null, 'javascript: refused');
  ok(pageImage({}, '{"@type":"Product","image":["https://x.com/1.jpg"]}') === 'https://x.com/1.jpg', 'JSON-LD image array');
  ok(pageImage({}, '{"@type":"Product","image":{"@type":"ImageObject","url":"https://x.com/2.jpg"}}') === 'https://x.com/2.jpg', 'JSON-LD ImageObject');
  const f = pageFacts('<html><head><meta property="og:image" content="https://x.com/p.jpg?a=1&amp;b=2"><title>T</title></head></html>');
  ok(f.image === 'https://x.com/p.jpg?a=1&b=2', 'pageFacts carries the picture, &amp; decoded');
}

// price cards: the shop-look reader's reply is cleaned, and the picture fetch only goes to public https sites
(async () => {
  const { normaliseLook, fetchImage, LOOK_FONTS } = require('../netlify/functions/landed-read.js');
  const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exitCode = 1; } else console.log('ok -', m); };
  const L = normaliseLook({ roles: { bg: '1a1018', main: '#F06BA8', accent: 'pink', ink: '#fff' }, font: 'playfair display', logo: { box: [0.9, 0.7, 0.1, 0.2], plain_bg: true }, shop_name: "Bella's\nBoutique", handle: 'bellas', stripes: 'yes' });
  ok(L.roles.bg === '#1A1018' && L.roles.main === '#F06BA8' && L.roles.accent === null && L.roles.ink === null, 'look colours: hex only');
  ok(L.font === 'Playfair Display' && LOOK_FONTS.includes(L.font), 'look font: from the list only');
  ok(normaliseLook({ font: 'Comic Sans' }).font === null, 'look font outside the list dropped');
  ok(JSON.stringify(L.logo.box) === '[0.1,0.2,0.9,0.7]' && L.logo.plain_bg === true, 'logo box put in order');
  ok(normaliseLook({ logo: { box: [0.1, 0.1, 0.11, 0.5] } }).logo === null, 'a sliver of a logo box dropped');
  ok(L.shop_name === "Bella's Boutique" && L.handle === null && L.stripes === false, 'shop name cleaned, bad handle dropped, stripes strictly true');
  for (const u of ['http://x.com/a.jpg', 'https://localhost/a.jpg', 'https://10.0.0.2/a.jpg', 'https://192.168.1.1/a.jpg', 'https://172.20.1.1/a.jpg', 'https://169.254.169.254/latest', 'https://intranet/a.jpg', 'file:///etc/passwd'])
    ok((await fetchImage(u)).error === 'bad link', 'picture fetch refuses ' + u);
})();
