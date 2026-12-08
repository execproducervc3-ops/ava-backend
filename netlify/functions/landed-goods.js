// Landed: any goods (a Shein / Amazon / Temu order, a pallet from Miami...). The items' tariff lines come from Green
// Lane's SVG tariff; the taxes from Green Lane's own assessment, so the figures are the ones a broker's entry would show.
//   customs value per item = its price + its share of freight and insurance (shared by value, as Customs does)
//   duty, excise (% of value, or per litre), CSC 6%, VAT on value + duty + CSC + excise, bottle levy outside VAT
// Local costs (forwarder's handling, clearing, delivery) are added after the taxes, shared by value too.
// No price control here: the seller picks a markup on landed cost. (Motor vehicles: landed-core.js.)
const gl = require('./greenlane-core');
const { assessEntry, r2 } = require('./greenlane-calc');
const FW = require('./landed-forwarders');

const FX = { USD: 2.7, XCD: 1 };

// plural to stem, matched as a word start: batteries -> batter(y), dresses -> dress, shoes -> shoe, glass stays
const stemWord = (w) => (/ies$/.test(w) && w.length > 4 ? w.slice(0, -3) : /sses$/.test(w) ? w.slice(0, -2) : /ss$/.test(w) ? w : /s$/.test(w) && w.length > 3 ? w.slice(0, -1) : w);

// Words in the tariff text, matched at the start of a word ("tyre" finds tyres, not styrene; "rum" isn't durum).
function tariffSearch(q, max = 25) {
  const s = String(q || '').toLowerCase().trim();
  const digits = s.replace(/[^0-9]/g, '');
  const words = s.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 2 && !/^\d+$/.test(w)).map(stemWord);
  if (!words.length && digits.length < 4) return [];
  const res = [];
  const T = gl.tariff();
  const res4 = words.map((w) => new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  for (const code of Object.keys(T)) {
    if (words.length) {
      const h = gl.hsDesc(code);
      const d = `${T[code].desc || ''} ${h.subheading} ${h.heading}`.toLowerCase();
      if (!res4.every((re) => re.test(d))) continue;
    } else if (!code.startsWith(digits)) continue;
    const L = gl.line(code);
    if (L && !L.subLines) res.push(pick(L));
    if (res.length >= max) break;
  }
  return res;
}

const pick = (L) => ({ code: L.code, desc: L.desc, hs: L.hs, duty: L.duty, excise: L.excise, exciseKind: L.exciseKind, exciseUnit: L.exciseUnit, csc: L.csc, vat: L.vat, dbl: L.dbl, suspect: L.suspect });
const lineOf = (code) => { const L = gl.line(String(code || '').replace(/\D/g, '')); return L && !L.subLines ? pick(L) : null; };

// order = { currency: 'USD'|'XCD', freight, insurance (in that currency), localXcd, items: [{ code, desc, unitPrice, qty, litres, containers }] }
function goodsCost(order) {
  // US$ and EC$ are fixed; other currencies at the rate Customs uses, when the caller has it (order.rateXcd)
  const want = String(order.currency || 'USD').toUpperCase();
  const cur = FX[want] || Number(order.rateXcd) > 0 ? want : 'USD';
  const rate = FX[cur] || Number(order.rateXcd);
  const items = [], problems = [];
  for (const [i, it] of (order.items || []).entries()) {
    const T = lineOf(it.code);
    const qty = Math.max(1, Number(it.qty) || 1), unit = Number(it.unitPrice) || 0;
    if (!T) { problems.push({ i, why: 'pick a tariff line for this item' }); continue; }
    if (!(unit > 0)) { problems.push({ i, why: 'enter a price' }); continue; }
    if (T.exciseKind === 'per' && !(Number(it.litres) > 0)) problems.push({ i, why: `excise on this item is per litre: enter the total litres`, soft: true });
    items.push({ i, T, qty, unit, it });
  }
  if (!items.length) return { items: [], problems, totals: null };

  // freight: a forwarder's published rate for the weight (US$), or a figure typed in the order's currency;
  // shipping the store charges (to the forwarder's Miami address, or to SVG) is added in the order's currency
  let costs = { externalFreight: Number(order.freight) || 0, insurance: Number(order.insurance) || 0, internalFreight: Number(order.storeShipping) || 0 };
  let ship = null;
  if (order.forwarder) {
    const goodsUsd = items.reduce((s, x) => s + x.unit * x.qty, 0) * rate / FX.USD;
    ship = FW.quote(order.forwarder, order.weightLb, goodsUsd, { ratePerLb: order.ratePerLb });
    costs = { externalFreight: ship.freightUsd, insurance: ship.insuranceUsd, internalFreight: costs.internalFreight, rate: { externalFreight: FX.USD, insurance: FX.USD } };
  }
  const entry = {
    exchangeRate: rate,
    costs,
    items: items.map(({ T, qty, unit, it }) => ({
      price: r2(unit * qty),
      dutyRate: (T.suspect ? 0 : T.duty || 0) / 100,
      exciseRate: T.exciseKind === 'pct' && T.excise ? T.excise / 100 : undefined,
      exciseSpecific: T.exciseKind === 'per' && Number(it.litres) > 0 ? { rate: T.excise, qty: Number(it.litres), unit: 'LTR' } : undefined,
      bottleLevy: T.dbl && Number(it.containers) > 0 ? { rate: T.dbl, qty: Number(it.containers) } : undefined,
      cscRate: (T.csc ?? 6) / 100, vatRate: (T.vat ?? 16) / 100,
    })),
  };
  const a = assessEntry(entry);
  const totalValue = a.items.reduce((s, x) => s + x.assessment.customsValue, 0) || 1;
  const local = Number(order.localXcd) || 0;
  const out = a.items.map((x, k) => {
    const { i, T, qty, unit, it } = items[k];
    const as = x.assessment;
    const tax = Object.fromEntries(as.taxes.map((t) => [t.type, t.amount]));
    const localShare = r2(local * as.customsValue / totalValue);
    const landed = r2(as.customsValue + as.total + localShare);
    return {
      i, code: T.code, tariff: T.desc, desc: it.desc || '', qty, unitPrice: unit,
      priceXcd: as.priceXCD, freightXcd: r2(as.costsXCD.externalFreight + as.costsXCD.internalFreight + as.costsXCD.insurance), valueXcd: as.customsValue,
      duty: tax.ICD || 0, excise: tax.EXT || 0, csc: tax.CSC || 0, vat: tax.VAT || 0, levy: tax.DBL || 0,
      rates: { duty: T.duty, excise: T.excise, exciseKind: T.exciseKind, csc: T.csc, vat: T.vat },
      taxes: as.total, localXcd: localShare, landed, perUnit: r2(landed / qty),
      landedPctOfPrice: as.priceXCD ? r2((landed / as.priceXCD - 1) * 100) : null,
    };
  });
  const sum = (k) => r2(out.reduce((s, x) => s + x[k], 0));
  return {
    currency: cur, rate, items: out, problems, shipping: ship,
    totals: { priceXcd: sum('priceXcd'), freightXcd: sum('freightXcd'), valueXcd: sum('valueXcd'), duty: sum('duty'), excise: sum('excise'), csc: sum('csc'), vat: sum('vat'), levy: sum('levy'), taxes: sum('taxes'), localXcd: r2(local), landed: sum('landed') },
  };
}

module.exports = { FX, tariffSearch, lineOf, goodsCost };
