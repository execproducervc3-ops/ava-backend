// Landed (Dec 2026): Japanese used cars with their true cost landed in St Vincent and the legal resale ceiling.
//
// Listings: BE FORWARD's own stock list, priced "CIF to Kingstown (RoRo)" with insurance on and BF Warranty, inspection
// and certificate off, so Total Price = FOB + freight + insurance = the customs value in US$.
// Taxes: Green Lane's own assessment (greenlane-calc assessItem + the vehicle surcharge read off Customs' calculator).
// Resale ceiling: Price Control (Motor Vehicles) Order (SRO 43 of 1978, as amended): the price may not exceed CIF plus
// bank and other charges plus 30% of CIF, i.e. landed cost + 30% of CIF (Soso v Da Silva's Motors, SVG High Court, 2000).
//
// NOT PUBLIC until BE FORWARD gives written permission to use their listings (their terms, clause 5).
const { assessItem, r2 } = require('./greenlane-calc');
const VEH = require('./greenlane-vehicle');

const FX = 2.7;            // EC$ per US$ (fixed peg)
const MARKUP = 0.30;       // of CIF, Price Control (Motor Vehicles) Order
const SHIP_WEEKS = 7;      // RoRo Japan -> Kingstown is about 5-7 weeks; age is counted when the car clears
const BF = 'https://www.beforward.jp';
const JAPAN = '47';        // BE FORWARD's stock-area icon for Japan (i-47)

// Passenger body types only (all HS 8703). Vans, trucks, pick-ups and buses are goods or passenger-transport vehicles
// whose tariff turns on g.v.w. or seats, which the stock list doesn't give reliably.
const BODIES = { 4: 'Sedan', 3: 'Hatchback', 6: 'SUV', 15: 'Mini Van', 5: 'Wagon', 1: 'Coupe', 2: 'Convertible', 18: 'Mini Vehicle' };

function listUrl({ body, page = 1, yearFrom, perPage = 100 }) {
  const parts = [
    yearFrom ? `mfg_year_from=${yearFrom}` : null,
    body ? `veh_type=${body}` : null,
    `view_cnt=${perPage}`, `page=${page}`, 'sortkey=n',
    'tp_country_id=82', 'alt_port_id=80', 'shipping_method=1',
    'insurance=1', 'protection=0', 'inspection=0', 'certificate=0', 'city_delivery_flg=0',
  ].filter(Boolean);
  return `${BF}/stocklist/${parts.join('/')}/`;
}

const strip = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const num = (s) => { const n = Number(String(s || '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) && String(s || '').match(/\d/) ? n : null; };
const grab = (html, re) => { const m = html.match(re); return m ? m[1] : null; };
// value cell of the detailed spec table that follows a header cell, e.g. 'Fuel' -> 'Petrol'
const spec = (html, label) => strip(grab(html, new RegExp(`>\\s*${label}\\s*</td>(?:\\s*<!--[\\s\\S]*?-->)?\\s*<td[^>]*>([\\s\\S]*?)</td>`, 'i')));

function parseRow(row) {
  const ref = grab(row, /Ref No\.\s*([A-Z]{2}\d{4,})/);
  if (!ref) return null;
  const path = grab(row, /href="(\/[^"?#]+\/id\/\d+\/)/);
  const yr = strip(grab(row, /class="[^"]*\byear\b[^"]*"[\s\S]*?class="val">([\s\S]*?)<\/p>/));
  const ym = yr.match(/(\d{4})(?:\/(\d{1,2}))?/);
  const area = row.match(/class="i-(\d+)"><\/i>\s*<span>([^<]*)<\/span>/);
  const fob = num(grab(row, /class="price\s*">([^<]*)</));
  const total = num(grab(row, /class="total-price">[\s\S]*?<span class="">([^<]*)</) || grab(row, /total-price[\s\S]*?\$([\d,]+)/));
  const port = strip(grab(row, /class="destination-port">([\s\S]*?)<\/p>/));
  const img = grab(row, /<img src="(\/\/image-cdn\.beforward\.jp\/[^"]+)"/);
  return {
    ref,
    title: strip(grab(row, /class="make-model">([\s\S]*?)<\/p>/)),
    url: path ? BF + path : null,
    img: img ? 'https:' + img.replace(/\?w=\d+$/, '') : null,
    year: ym ? Number(ym[1]) : null,
    month: ym && ym[2] ? Number(ym[2]) : null,
    mileageKm: num(strip(grab(row, /class="[^"]*\bmileage\b[^"]*"[\s\S]*?class="val">([\s\S]*?)<\/p>/))),
    cc: num(strip(grab(row, /class="[^"]*\bengine\b[^"]*"[\s\S]*?class="val">([\s\S]*?)<\/p>/))),
    trans: strip(grab(row, /class="[^"]*\btrans\b[^"]*"[\s\S]*?class="val">([\s\S]*?)<\/p>/)) || null,
    stockArea: area ? area[1] : null,
    location: area ? strip(area[2]) : null,
    modelCode: spec(row, 'Model code') || null,
    steering: spec(row, 'Steering') || null,
    fuel: spec(row, 'Fuel') || null,
    seats: num(spec(row, 'Seats')),
    drive: spec(row, 'Drive') || null,
    fobUsd: fob,
    cifUsd: total,
    port: port || null,
    wasUsd: num(grab(row, /class="original-vehicle-price">([^<]*)</)),
  };
}

function parseList(html) {
  const total = num(grab(html, /([\d,]+)\s*items match the criteria/));
  // each chunk runs from one car row to the next (rows hold nested tables, so no splitting on </tr>)
  const rows = String(html || '').split(/<tr class="stocklist-row"/).slice(1).map(parseRow);
  return { total, cars: rows.filter(Boolean) };
}

const FUEL = { 'petrol': 'gasoline', 'diesel': 'diesel', 'hybrid(petrol)': 'hybrid-gas', 'hybrid(diesel)': 'hybrid-diesel' };

// The tariff line Customs would use. Hybrids from Japan are ordinary (not plug-in) hybrids: the "not chargeable" lines.
// Trucks, vans and pick-ups (HS 8704) go by fuel and gross vehicle weight in tonnes, read off the tariff line's wording
// ("under 3.5 tonnes", "3.6 to 5 tonnes", "6 to 20 tonnes", "over 5 tonnes").
function gvwRange(label) {
  const m = String(label);
  let x;
  if ((x = /under ([\d.]+) tonnes/.exec(m))) return [0, Number(x[1])];
  if ((x = /([\d.]+) to ([\d.]+) tonnes/.exec(m))) return [Number(x[1]), Number(x[2])];
  if ((x = /over ([\d.]+) to ([\d.]+) tonnes/.exec(m))) return [Number(x[1]), Number(x[2])];
  if ((x = /over ([\d.]+) tonnes/.exec(m))) return [Number(x[1]), 999];
  return null;
}
function classifyGoodsVehicle(car) {
  const fuel = FUEL[String(car.fuel || '').toLowerCase()];
  if (!fuel) return { why: car.fuel === 'Electric' ? 'electric trucks are not covered here' : `fuel not covered (${car.fuel || 'unknown'})` };
  if (!(car.gvwT > 0)) return { why: 'gross vehicle weight missing' };
  const types = VEH.data().types;
  const all = Object.entries(types).filter(([, t]) => t.cls === 'goods' && t.fuel === fuel && !/dumper/i.test(t.label)).map(([code, t]) => ({ code, t, r: gvwRange(t.label) })).filter((h) => h.r);
  let hits = all.filter((h) => (h.r[0] === 0 ? car.gvwT > 0 : car.gvwT >= h.r[0]) && car.gvwT <= h.r[1]);   // "under 3.5" is up to 3.5, "3.6 to 5" is 3.6 up to 5 ...
  if (!hits.length) hits = all.filter((h) => h.r[0] > car.gvwT && h.r[0] - car.gvwT <= 1);   // a weight in the gap between two lines (3.5 to 3.6, or 5 to 6) takes the heavier line
  if (!hits.length) return { why: 'no tariff line for this weight' };
  const { code, t } = hits[0];
  return { code, label: t.label, duty: t.duty, excise: t.excise };
}

function classify(car) {
  if (car.gvwT > 0 || car.goodsVehicle) return classifyGoodsVehicle(car);
  const fuel = FUEL[String(car.fuel || '').toLowerCase()];
  if (!fuel) return { why: car.fuel === 'Electric' ? 'electric: battery size needed' : `fuel not covered (${car.fuel || 'unknown'})` };
  if (!(car.cc > 0)) return { why: 'engine size missing' };
  if (car.seats >= 10) return { why: '10+ seats: a bus' };
  const types = VEH.data().types;
  const hits = Object.entries(types).filter(([, t]) => t.cls === 'car' && t.fuel === fuel && t.cc && car.cc >= t.cc[0] && car.cc <= t.cc[1]
    && (!/hybrid/.test(fuel) || / not chargeable/.test(t.label)));
  if (!hits.length) return { why: 'no tariff line' };
  const [code, t] = hits[0];
  return { code, label: t.label, duty: t.duty, excise: t.excise };
}

function clearsOn(now) { const d = new Date(now || Date.now()); d.setUTCDate(d.getUTCDate() + SHIP_WEEKS * 7); return d; }

// Everything the page shows for one listed car. Amounts in EC$ to the cent.
function assess(car, now) {
  const out = { ...car, eligible: false };
  if (car.steering && car.steering !== 'Right') return { ...out, why: 'left-hand drive' };
  if (car.stockArea && car.stockArea !== JAPAN) return { ...out, why: 'not in stock in Japan' };
  if (!(car.fobUsd > 0) || !(car.cifUsd >= car.fobUsd) || !/kingstown/i.test(car.port || '')) return { ...out, why: 'no Kingstown price' };
  return { ...out, ...vehicleCost(car, now) };
}

// One vehicle from its figures: { fobUsd, cifUsd (or freightUsd), year, cc, fuel, seats }, as typed or as listed.
function vehicleCost(car, now) {
  const n = (v) => (v === '' || v == null ? null : Number(v));
  car = { ...car, fobUsd: n(car.fobUsd), cifUsd: n(car.cifUsd), cc: n(car.cc), year: n(car.year), seats: n(car.seats), gvwT: n(car.gvwT) };
  if (car.cifUsd == null && n(car.freightUsd) != null) car.cifUsd = car.fobUsd + n(car.freightUsd);
  const cls = classify(car);
  if (!cls.code) return { eligible: false, why: cls.why };
  if (!(car.fobUsd > 0) || !(car.cifUsd >= car.fobUsd)) return { eligible: false, why: 'enter the price and freight' };
  const out = { eligible: false };
  const clear = clearsOn(now);
  const age = VEH.ageOf(car.year, clear);
  if (age == null) return { ...out, why: 'year missing' };
  if (age > VEH.maxAge()) return { ...out, why: `over ${VEH.maxAge()} years old when it lands` };

  const fobXcd = r2(car.fobUsd * FX), freightXcd = r2((car.cifUsd - car.fobUsd) * FX);
  const a = assessItem({ exchangeRate: FX }, {
    priceXCD: fobXcd, costsXCD: { externalFreight: freightXcd },
    dutyRate: cls.duty / 100, exciseRate: cls.excise / 100, vehicle: { code: cls.code, age },
  });
  const tax = Object.fromEntries(a.taxes.map((t) => [t.type, t.amount]));
  // local charges (port, clearing, transport) count among the "bank and other charges" the Order lets the seller recover
  const localXcd = r2(Number(car.localXcd) || 0);
  const cif = a.customsValue, taxes = a.total, landed = r2(cif + taxes + localXcd), markup = r2(cif * MARKUP), max = r2(landed + markup);
  return {
    ...out, eligible: true, tariff: cls.code, tariffLabel: cls.label, age, clears: clear.toISOString().slice(0, 10),
    fobXcd, freightXcd, cifXcd: cif,
    duty: tax.ICD || 0, excise: tax.EXT || 0, csc: tax.CSC || 0, surcharge: tax.VSUR || 0, vat: tax.VAT || 0,
    dutyRate: cls.duty, exciseRate: cls.excise,
    taxes, localXcd, landed, markup, maxPrice: max, returnPct: r2(markup / landed * 100),
  };
}

module.exports = { FX, MARKUP, BF, BODIES, JAPAN, listUrl, parseList, parseRow, classify, assess, vehicleCost, clearsOn };
