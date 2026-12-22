// "What is the VAT on this?" for AVA.
//   * the standard rate is one number (greenlane-calc RATES.VAT, 16%): a price with VAT added or taken out
//   * whether a kind of item is zero-rated comes from Customs' own tariff (the VAT column on each tariff line)
// The tariff's VAT is the VAT on IMPORTS. Local sales follow the VAT Act, so the answer says which it is.
const { RATES } = require('./greenlane-calc');
const goods = require('./landed-goods');

const STD = Math.round(RATES.VAT * 1000) / 10; // 16
const r2 = (n) => Math.round(n * 100) / 100;
const num = (x) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : 0; };

function priceBreakdown(price, includesVat, ratePct) {
  const rate = ratePct / 100;
  if (includesVat) { const net = r2(price / (1 + rate)); return { net, vat: r2(price - net), gross: r2(price) }; }
  const vat = r2(price * rate); return { net: r2(price), vat, gross: r2(price + vat) };
}

// everyday words that Customs' tariff spells differently
const ALIASES = { laptop: 'portable automatic data processing', notebook: 'portable automatic data processing', 'cell phone': 'telephones for cellular', cellphone: 'telephones for cellular', phone: 'telephone', smartphone: 'telephones for cellular', tv: 'television', fridge: 'refrigerator', nappies: 'diaper', nappy: 'diaper', 'pick-up': 'pick-up' };

function check(input) {
  const item = String(input && input.item || '').trim();
  const price = num(input && input.price);
  const includes = !!(input && input.price_includes_vat);
  const out = { standard_rate_percent: STD, hotel_and_marina_rate_percent: 11 };

  if (item) {
    const lines = goods.tariffSearch(ALIASES[item.toLowerCase()] || item, 60).filter((l) => l.vat !== undefined);
    const known = lines.filter((l) => l.vat !== null && l.vat !== undefined);
    const rates = [...new Set(known.map((l) => l.vat))].sort((a, b) => a - b);
    out.item = item;
    out.matches = lines.length;
    if (!known.length) out.result = 'no_match';
    else if (rates.length === 1) { out.result = rates[0] === 0 ? 'zero_rated' : 'single_rate'; out.rate_percent = rates[0]; }
    else out.result = 'mixed';
    out.examples = known.slice(0, 10).map((l) => ({ desc: l.desc, vat_percent: l.vat }));
    if (out.result === 'mixed') out.rates_found = rates;
    if (out.result === 'single_rate' || out.result === 'zero_rated') out.price_rate = out.rate_percent;
  }
  const rate = out.price_rate !== undefined ? out.price_rate : STD;
  if (price) { out.price = { ...priceBreakdown(price, includes, rate), rate_percent: rate, price_includes_vat: includes, currency: 'EC$ unless the person said otherwise' }; if (out.result === 'mixed') out.price.note = 'worked at the standard rate; the item matches lines with different rates'; }
  return out;
}

function describeForModel(r) {
  const L = [];
  L.push(`Standard VAT in St Vincent and the Grenadines is ${r.standard_rate_percent}% (hotel accommodation and marina berthing 11%). Zero-rated items carry 0%.`);
  if (r.item) {
    if (r.result === 'no_match') L.push(`No tariff line matched "${r.item}". Say you could not match it, ask what it is in plain words, and do not guess the rate.`);
    else if (r.result === 'zero_rated') L.push(`On Customs' tariff, every line matching "${r.item}" (${r.matches}) is zero-rated: 0% VAT when imported. Examples: ${r.examples.map((e) => e.desc || 'line').join('; ')}.`);
    else if (r.result === 'single_rate') L.push(`On Customs' tariff, every line matching "${r.item}" (${r.matches}) carries ${r.rate_percent}% VAT when imported.`);
    else L.push(`"${r.item}" matches tariff lines with different VAT rates (${r.rates_found.join('%, ')}%): it depends on the exact product. Lines found: ${r.examples.map((e) => `${e.desc || 'line'} ${e.vat_percent}%`).join('; ')}. The search is loose, so ignore lines that are not really the item; if the lines that fit it agree, give that rate, otherwise ask which one they mean.`);
    L.push("This comes from Customs' tariff (read 30 November 2026) and is the VAT on imports. Whether a shop charges VAT on a local sale follows the VAT Act and the shop's registration, so say rates can change (for example after a Budget) and that the Inland Revenue Department has the final word.");
  }
  if (r.price) {
    const p = r.price;
    L.push(`Price ${p.price_includes_vat ? 'with VAT included' : 'before VAT'}: at ${p.rate_percent}% the price without VAT is ${p.net.toFixed(2)}, the VAT is ${p.vat.toFixed(2)} and the price with VAT is ${p.gross.toFixed(2)}.${p.note ? ' ' + p.note + '.' : ''}`);
    L.push('When someone is IMPORTING, VAT is charged on the value plus duty, CSC and excise, not on the price alone: use estimate_landed_cost for the real figure.');
  }
  return L.join('\n');
}

module.exports = { check, describeForModel, priceBreakdown, STD };
