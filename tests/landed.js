// Landed: BE FORWARD stock list parsing and the St Vincent landed cost / price-control ceiling.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const L = require('../netlify/functions/landed-core');
const { search } = require('../netlify/functions/landed-api');

let pass = 0, fail = 0;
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

console.log(`landed: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
