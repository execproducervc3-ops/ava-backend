// Forwarders' published rates for packages from Miami to St Vincent (US$). Keep each entry's source and date:
// rates change without notice, so check them now and then and update here.
//   tiers: the rate per lb for the whole package, by total weight (billed weight rounded up to the next lb)
//   firstLb/nextLb: a first-pound price and a price for each pound after it
//   insurancePct: a charge on the goods' value the forwarder adds (counted as insurance in the customs value)
const FORWARDERS = [
  { id: 'ezone', name: 'eZone (BMC Agencies)', mode: 'Air, daily', tiers: [[1, 5.95], [2, 5.15], [4, 4.40], [50, 4.00], [Infinity, 3.70]],
    includes: 'processing, shipping, customs clearing and delivery', source: 'https://getezone.com/locations/st-vincent', checked: '2026-12-08' },
  { id: 'islandbargains', name: 'Island Bargains (agent: Coreas Hazells)', mode: 'Air, 2-3 days', firstLb: 5.75, nextLb: 3.75, insurancePct: 1.5,
    source: 'https://islandbargains.com/shipping-rates/shipping-rates-to-st-vincent/', checked: '2026-12-08' },
  { id: 'other', name: 'Other forwarder (enter its rate per lb)', mode: '', custom: true },
  { id: 'store', name: 'The store ships to me directly', mode: '', storeShipping: true },
];

const billed = (lb) => Math.max(1, Math.ceil(Number(lb) || 0));

// freight and insurance in US$ for a package of this weight and goods value (US$)
function quote(id, weightLb, goodsUsd, opts = {}) {
  const f = FORWARDERS.find((x) => x.id === id) || FORWARDERS[0];
  const lb = billed(weightLb);
  let freight = 0;
  if (f.tiers) { const rate = f.tiers.find(([upTo]) => lb <= upTo)[1]; freight = lb * rate; }
  else if (f.firstLb != null) freight = f.firstLb + Math.max(0, lb - 1) * f.nextLb;
  else if (f.custom) freight = lb * (Number(opts.ratePerLb) || 0);
  else if (f.storeShipping) freight = Number(opts.storeShippingUsd) || 0;
  const insurance = f.insurancePct ? (Number(goodsUsd) || 0) * f.insurancePct / 100 : 0;
  const r2 = (x) => Math.round(x * 100) / 100;
  return { id: f.id, name: f.name, billedLb: f.storeShipping ? null : lb, freightUsd: r2(freight), insuranceUsd: r2(insurance), includes: f.includes || null };
}

const list = () => FORWARDERS.map(({ id, name, mode, custom, storeShipping, source, checked }) => ({ id, name, mode, custom: !!custom, storeShipping: !!storeShipping, source: source || null, checked: checked || null }));

module.exports = { FORWARDERS, quote, list, billed };
