// Ava's landed-cost estimate for WhatsApp and the website: the same arithmetic as the Landed page (landed-core.js and landed-goods.js),
// from figures the person types. It never searches BE FORWARD's listings (those stay admin-only until BE FORWARD gives permission).
// Nothing here calls an AI model: goods are matched to the tariff by word search, and when the matching lines carry different rates
// the answer is a range, not a guess.
const L = require('./landed-core');
const FW = require('./landed-forwarders');
let G = null; const goods = () => G || (G = require('./landed-goods'));

const money = (x) => 'EC$' + Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const RULES = 'This is an ESTIMATE from the figures given, using SVG customs rates as loaded in AVA. It is not a customs ruling or a broker\'s entry. '
  + 'Give the numbers exactly as listed below, say it is an estimate, and say the final figure is set by Customs. Do not add duties, rates or fees from your own knowledge.';

function vehicle(v) {
  const need = [];
  if (!(Number(v.fob_usd) > 0)) need.push('the vehicle price in US$ (FOB, before shipping)');
  if (!(Number(v.freight_usd) > 0) && !(Number(v.cif_usd) > 0)) need.push('the shipping cost to Kingstown in US$, or the CIF price');
  if (!(Number(v.year) > 1980)) need.push('the year of the vehicle');
  if (!(Number(v.engine_cc) > 0)) need.push('the engine size in cc');
  if (!v.fuel) need.push('the fuel: petrol, diesel, hybrid(petrol) or hybrid(diesel)');
  if (need.length) return 'Still needed before estimating: ' + need.join('; ') + '. Ask the person for these. Do not guess them.';
  const r = L.vehicleCost({ fobUsd: v.fob_usd, cifUsd: v.cif_usd, freightUsd: v.freight_usd, year: v.year, cc: v.engine_cc, fuel: v.fuel, seats: v.seats || 5, localXcd: v.local_xcd || 0 });
  if (!r.eligible) return 'Cannot estimate this vehicle: ' + r.why + '. Tell the person that and suggest asking a customs broker or Customs & Excise.';
  return [RULES,
    `Vehicle landed in Kingstown (age counted when it lands, about ${r.clears}: ${r.age} years old). Tariff line ${r.tariff}: ${r.tariffLabel}.`,
    `Price + shipping (customs value): ${money(r.cifXcd)}`,
    `Duty ${r.dutyRate}%: ${money(r.duty)}; excise ${r.exciseRate}%: ${money(r.excise)}; CSC: ${money(r.csc)}; vehicle surcharge: ${money(r.surcharge)}; VAT: ${money(r.vat)}. All taxes: ${money(r.taxes)}.`,
    `Estimated landed cost: ${money(r.landed)}.`,
    `If a dealer resells it, the Price Control (Motor Vehicles) Order caps the price at landed cost plus 30% of CIF: about ${money(r.maxPrice)}.`,
  ].join('\n');
}

const sig = (c) => [c.duty, c.excise, c.exciseKind, c.csc, c.vat, c.dbl, c.suspect ? 1 : 0].join('|');

function goodsEstimate(g) {
  const need = [];
  if (!g.description) need.push('what the item is');
  if (!(Number(g.unit_price) > 0)) need.push('the price');
  if (!(Number(g.weight_lb) > 0)) need.push('the weight of the package in pounds');
  if (need.length) return 'Still needed before estimating: ' + need.join('; ') + '. Ask the person. Do not guess them.';
  const cur = String(g.currency || 'USD').toUpperCase();
  if (!['USD', 'XCD'].includes(cur)) return 'Only US$ and EC$ prices can be estimated. Ask the person for the price in US$.';
  const hits = goods().tariffSearch(g.description, 60);
  if (!hits.length) return 'Could not match "' + g.description + '" to a tariff line. Tell the person, and suggest a customs broker or Customs & Excise.';
  if (hits.some((h) => h.exciseKind === 'per' || h.dbl)) return 'This kind of item has excise or levies that depend on litres or containers, so AVA cannot estimate it. Suggest a customs broker or Customs & Excise.';
  const groups = new Map(); for (const h of hits) if (!groups.has(sig(h))) groups.set(sig(h), h);
  const reps = [...groups.values()];
  const key = (h) => (h.suspect ? 0 : h.duty || 0) + (h.excise || 0);
  reps.sort((a, b) => key(a) - key(b));
  const pick = reps.length > 1 ? [reps[0], reps[reps.length - 1]] : reps;
  const forwarders = g.forwarder ? [g.forwarder] : ['ezone', 'islandbargains'];
  const qty = Math.max(1, Number(g.quantity) || 1);
  const lines = [RULES];
  const named = FW.FORWARDERS.reduce((m, f) => (m[f.id] = f.name, m), {});
  for (const f of forwarders) {
    const outs = pick.map((h) => goods().goodsCost({ currency: cur, forwarder: f, weightLb: g.weight_lb, items: [{ code: h.code, desc: g.description, unitPrice: g.unit_price, qty }] }));
    if (outs.some((o) => !o.totals)) { lines.push(`${named[f] || f}: cannot estimate (${(outs[0].problems || []).map((p) => p.why).join(', ')}).`); continue; }
    const lo = Math.min(...outs.map((o) => o.totals.landed)), hi = Math.max(...outs.map((o) => o.totals.landed));
    const o = outs[0], sh = o.shipping;
    lines.push(`Shipping with ${named[f] || f}: ${sh ? `US$${sh.freightUsd.toFixed(2)} freight for ${sh.billedLb} lb` : 'as quoted'}${sh && sh.insuranceUsd ? ` plus US$${sh.insuranceUsd.toFixed(2)} insurance` : ''}${sh && sh.includes ? ` (includes ${sh.includes})` : ''}. Landed in St Vincent: ${lo === hi ? money(lo) : money(lo) + ' to ' + money(hi)}${qty > 1 ? ` for ${qty} items` : ''}.`);
  }
  if (reps.length > 1) lines.push(`The word "${g.description}" matches ${hits.length} tariff lines with different rates, so the figure is a range (duty from ${reps[0].duty}% to ${reps[reps.length - 1].duty}%). The exact line depends on details such as the material. Say so.`);
  else lines.push(`Tariff line ${reps[0].code}: ${reps[0].desc}; duty ${reps[0].duty}%, CSC ${reps[0].csc ?? 6}%, VAT ${reps[0].vat ?? 16}%.`);
  lines.push('Forwarder rates are published rates checked 8 Dec 2026 and can change. Shipping insurance and the forwarder\'s own handling or delivery fees may differ.');
  return lines.join('\n');
}


// "Which year / engine size should I pick to pay the least surcharge?" Holds the price, shipping and fuel fixed and moves one thing at a time
// through the same calculation as the estimate, so every figure is the Landed page's own.
function compare(v) {
  const need = [];
  if (!(Number(v.fob_usd) > 0)) need.push('the vehicle price in US$ (FOB, before shipping)');
  if (!(Number(v.freight_usd) > 0) && !(Number(v.cif_usd) > 0)) need.push('the shipping cost to Kingstown in US$');
  if (!(Number(v.engine_cc) > 0)) need.push('the engine size in cc');
  if (!v.fuel) need.push('the fuel: petrol, diesel, hybrid(petrol) or hybrid(diesel)');
  if (need.length) return 'Still needed before comparing: ' + need.join('; ') + '. Ask the person. Do not guess them.';
  const clearYear = new Date(L.clearsOn()).getUTCFullYear();
  const run = (o) => L.vehicleCost({ fobUsd: v.fob_usd, cifUsd: v.cif_usd, freightUsd: v.freight_usd, cc: v.engine_cc, fuel: v.fuel, seats: v.seats || 5, localXcd: v.local_xcd || 0, year: clearYear - 5, ...o });
  const base = run({});
  if (!base.eligible) return 'Cannot compare: ' + base.why + '. Tell the person that.';
  const ages = [1, 3, 5, 7, 9, 11].map((age) => ({ age, r: run({ year: clearYear - age }) })).filter((x) => x.r.eligible);
  const sizes = [1000, 1500, 1800, 2000, 2500, 3000].map((cc) => ({ cc, r: run({ cc }) })).filter((x) => x.r.eligible);
  const lines = [RULES,
    `Comparison for a vehicle with customs value ${money(base.cifXcd)} (price plus shipping), ${v.fuel}. Only one thing changes in each table; the price is held the same, which real cars of different ages and sizes will not be, so use it to see how the rules behave, not to price a particular car.`,
    'By age when it lands (age is counted as the year it clears Customs less its year of manufacture; the tariff changes at 2, 4, 6 and 8 years):'];
  for (const { age, r } of ages) lines.push(`- ${age} ${age === 1 ? "year" : "years"} old (${clearYear - age} model): surcharge ${money(r.surcharge)}, all taxes ${money(r.taxes)}, landed ${money(r.landed)}`);
  lines.push(`By engine size (age ${base.age} years):`);
  for (const { cc, r } of sizes) lines.push(`- ${cc} cc: surcharge ${money(r.surcharge)}, all taxes ${money(r.taxes)}, landed ${money(r.landed)}`);
  const under = ages.filter((x) => x.age <= 8), over = ages.filter((x) => x.age > 8);
  if (under.length && over.length) {
    const best = under.reduce((a, b) => (a.r.surcharge <= b.r.surcharge ? a : b)), worst = over[0];
    lines.push(`In this comparison the lowest surcharge is a ${best.age}-year-old at ${money(best.r.surcharge)}, and a vehicle over 8 years old pays ${money(worst.r.surcharge)}, about ${money(worst.r.surcharge - best.r.surcharge)} more. No vehicle over 12 years old can be imported.`);
  }
  lines.push('The surcharge falls as the vehicle\'s customs value rises, but duty and excise rise with value, so a dearer vehicle costs more in total even though its surcharge is lower. Compare the "landed" figures, not the surcharge alone.');
  lines.push('Always declare the real price. The surcharge is worked out on the customs value, and Customs checks it, so understating it is not a legitimate way to save. Say this if the person asks about lowering the value.');
  return lines.join('\n');
}

function estimate(input) {
  input = input || {};
  try { return input.kind === 'compare' ? compare(input.vehicle || {}) : input.kind === 'vehicle' ? vehicle(input.vehicle || {}) : goodsEstimate(input.goods || {}); }
  catch (e) { return 'The estimate failed (' + e.message + '). Tell the person AVA could not work it out and suggest a customs broker.'; }
}

module.exports = { estimate, vehicle, goodsEstimate, compare };
