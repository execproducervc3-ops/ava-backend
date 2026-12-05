// SVG customs duty calculator, matched to ASYCUDA World 4.4.0 (UAT, Nov 2026).
//
// Confirmed against a real UAT entry (paint, HS 32091010, CPC 4000 000):
//   customs value (XCD) = item price x exchange rate + item's share of freight/insurance/other costs
//   ICD  = duty rate (from tariff) x customs value
//   CSC  = 6% x customs value
//   VAT  = 16% x (customs value + ICD + CSC + excise)
//   -> 2,248.42 value, 337.26 + 134.91 + 435.29 = 907.46 XCD, exactly as ASYCUDA assessed it.
// Confirmed again on 108 lines of real live entries (Dec 2026, five SVG exports from a broker):
//   ad valorem excise (EXT) = rate x customs value (not value + duty), e.g. aerated drinks 20%
//   specific excise (EXT)   = rate x litres (supplementary unit LTR), e.g. beer 0.83, spirits 7.2 per litre
//   VAT base                = value + ICD + CSC + excise
//   bottle deposit levy (DBL, Environmental Levy Act Cap. 427) = 0.50 per bottle or can, outside the VAT base
//
// Rates change (budget measures, VAT reviews): keep them in RATES, never inline.

const RATES = {
  CSC: 0.06,  // Customs Service Charge, on customs value
  VAT: 0.16,  // on value + duty + CSC (+ excise)
};

const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

// General-segment costs (in invoice currency) are spread over items by each
// item's share of the total invoice, then converted to XCD.
const COST_KEYS = ['externalFreight', 'internalFreight', 'insurance', 'otherCost', 'deduction'];

function allocateCosts(entry, item) {
  // An item can carry its own XCD cost lines (as ASYCUDA shows them in box 44);
  // otherwise its share of the general costs is worked out here.
  if (item.costsXCD) return COST_KEYS.map((k) => r2(item.costsXCD[k] || 0));
  // freight and insurance are shared on the invoice amounts, even where Customs revalued a line (shareBase)
  const total = entry.shareTotal || entry.invoiceTotal || entry.items.reduce((s, it) => s + (it.shareBase ?? it.price), 0);
  const share = total ? (item.shareBase ?? item.price) / total : 0;
  const g = entry.costs || {};
  // each cost converted at its own currency's rate (freight in US$, insurance in EC$ ...), else the invoice rate
  return COST_KEYS.map((k) => r2((g[k] || 0) * share * (g.rate && g.rate[k] ? g.rate[k] : entry.exchangeRate)));
}

function assessItem(entry, item) {
  const rate = entry.exchangeRate;
  const priceXCD = item.priceXCD != null ? r2(item.priceXCD) : r2(item.price * rate);   // a Customs value in EC$ is kept to the cent
  const [ef, inf, ins, oth, ded] = allocateCosts(entry, item);
  const value = r2(priceXCD + ef + inf + ins + oth - ded);

  const taxes = [];
  const icd = r2(value * (item.dutyRate || 0));
  taxes.push({ type: 'ICD', base: value, rate: r2((item.dutyRate || 0) * 100), amount: icd });

  let excise = 0;
  if (item.exciseRate) {
    excise = r2(value * item.exciseRate);
    taxes.push({ type: 'EXT', base: value, rate: r2(item.exciseRate * 100), amount: excise });
  } else if (item.exciseSpecific && item.exciseSpecific.qty) {
    const { rate: er, qty } = item.exciseSpecific;
    excise = r2(qty * er);
    taxes.push({ type: 'EXT', base: qty, rate: er, unit: item.exciseSpecific.unit || 'LTR', amount: excise });
  }

  const cscRate = item.cscExempt ? 0 : (item.cscRate ?? RATES.CSC);
  const csc = r2(value * cscRate);
  taxes.push({ type: 'CSC', base: value, rate: r2(cscRate * 100), amount: csc });

  // motor vehicles: the vehicle surcharge (age, size and value factors), which is in the VAT base too
  let vsur = 0;
  if (item.vehicle) {
    const s = require('./greenlane-vehicle').surcharge(item.vehicle.code, item.vehicle.age, value);
    if (s) { vsur = s.amount; taxes.push({ type: 'VSUR', base: value, rate: null, amount: vsur, factors: s }); }
  }

  const vatBase = r2(value + icd + csc + excise + vsur);
  const vatRate = item.vatExempt ? 0 : (item.vatRate ?? RATES.VAT);
  const vat = r2(vatBase * vatRate);
  taxes.push({ type: 'VAT', base: vatBase, rate: r2(vatRate * 100), amount: vat });

  // TV licence on colour television sets (8528.72): EC$100 for each set, outside the VAT base
  if (item.tvLicence && item.tvLicence.qty) taxes.push({ type: 'TVL', base: item.tvLicence.qty, rate: item.tvLicence.rate, unit: 'NMB', amount: r2(item.tvLicence.rate * item.tvLicence.qty) });

  if (item.bottleLevy && item.bottleLevy.qty) {
    const { rate: lr, qty } = item.bottleLevy;
    taxes.push({ type: 'DBL', base: qty, rate: lr, unit: 'NMB', amount: r2(qty * lr) });
  }

  // Concession relief: each tax is worked out in full, then the share the procedure code relieves is taken off
  // (item.relief = { ICD: 100, VAT: 75, ... } as percentages). Bases stay as worked out in full.
  if (item.relief) for (const t of taxes) {
    const pct = Number(item.relief[t.type] ?? (t.type === 'EXT' ? item.relief.EXC : undefined)) || 0;   // rules name excise EXC; ASYCUDA's tax code is EXT
    if (pct > 0) { t.full = t.amount; t.relievedPct = pct; t.relieved = r2(t.amount * pct / 100); t.amount = r2(t.amount - t.relieved); }
  }
  const total = r2(taxes.reduce((s, t) => s + t.amount, 0));
  const relieved = r2(taxes.reduce((s, t) => s + (t.relieved || 0), 0));
  return {
    priceXCD,
    costsXCD: { externalFreight: ef, internalFreight: inf, insurance: ins, otherCost: oth, deduction: ded },
    valuationFormula: `${ef.toFixed(2)}+${inf.toFixed(2)}+${ins.toFixed(2)}+${oth.toFixed(2)}-${ded.toFixed(2)}`,
    customsValue: value,
    taxes,
    total,
    relieved,
  };
}

function assessEntry(entry) {
  const items = entry.items.map((it) => ({ ...it, assessment: assessItem(entry, it) }));
  const byType = {};
  for (const it of items) for (const t of it.assessment.taxes) byType[t.type] = r2((byType[t.type] || 0) + t.amount);
  const computed = r2(items.reduce((s, it) => s + it.assessment.total, 0));
  // IM7 (warehousing): the duty is worked out in full so the bond's duty-at-risk is known, but nothing is payable now
  // — it is assessed when the goods leave the bond on a WH4. entry.suspended marks that.
  return {
    items,
    totals: byType,
    totalDue: entry.suspended ? 0 : computed,
    totalSuspended: entry.suspended ? computed : undefined,
    suspended: !!entry.suspended,
    totalRelieved: r2(items.reduce((s, it) => s + (it.assessment.relieved || 0), 0)),
    currency: 'XCD',
  };
}

module.exports = { RATES, assessItem, assessEntry, allocateCosts, r2 };
