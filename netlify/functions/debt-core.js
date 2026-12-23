// "Can I afford this loan?" for AVA: exact loan arithmetic and the debt-to-income ratio.
//   * AVA never gives a verdict. Lenders set their own limits, so the answer shows the numbers
//     (payment, ratio before and after, what is left each month, interest paid) and says so.
//   * Nothing is stored: the figures live only in the chat that asked.
const r2 = (n) => Math.round(n * 100) / 100;
const num = (x) => { const n = Number(String(x == null ? '' : x).replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : NaN; };

// monthly payment on a loan of `amount` at `ratePct` a year over `months` months
function payment(amount, ratePct, months) {
  const r = ratePct / 100 / 12;
  if (months <= 0) return NaN;
  if (r === 0) return amount / months;
  return amount * r / (1 - Math.pow(1 + r, -months));
}
// the biggest loan a monthly payment can carry
function loanFor(pay, ratePct, months) {
  const r = ratePct / 100 / 12;
  if (r === 0) return pay * months;
  return pay * (1 - Math.pow(1 + r, -months)) / r;
}
const pct = (a, b) => (b > 0 ? Math.round(a / b * 1000) / 10 : null);

function plan(amount, ratePct, months, income, existing) {
  const pay = r2(payment(amount, ratePct, months));
  const total = r2(pay * months);
  return {
    months, years: r2(months / 12), monthly_payment: pay, total_repaid: total, total_interest: r2(total - amount),
    ratio_after_percent: income > 0 ? pct(existing + pay, income) : null, left_each_month: income > 0 ? r2(income - existing - pay) : null,
  };
}

function check(input) {
  const i = input || {};
  const income = num(i.monthly_income);
  const existing = i.existing_monthly_debt === undefined || i.existing_monthly_debt === null || i.existing_monthly_debt === '' ? 0 : num(i.existing_monthly_debt);
  const deposit = i.deposit === undefined || i.deposit === null || i.deposit === '' ? 0 : num(i.deposit);
  const price = num(i.loan_amount);
  const rate = num(i.annual_rate_percent);
  let months = num(i.term_months);
  if (!(months > 0)) { const y = num(i.term_years); if (y > 0) months = Math.round(y * 12); }
  const target = num(i.target_ratio_percent);

  const missing = [];
  // The payment and interest need no income; only the debt ratio, what is left and the borrowing room do.
  if (!(income > 0) && target > 0) missing.push('monthly_income');
  if (!(price > 0) && !(target > 0)) missing.push('loan_amount');
  if (!Number.isFinite(rate) || rate < 0) missing.push('annual_rate_percent');
  if (!(months > 0)) missing.push('term_years');
  if (missing.length) return { result: 'needs_more', missing };
  if (existing < 0 || !Number.isFinite(existing) || deposit < 0 || !Number.isFinite(deposit) || rate > 60 || months > 600)
    return { result: 'invalid' };

  const out = { result: 'ok', income_basis: i.income_is_gross === true ? 'before tax' : (i.income_is_gross === false ? 'after tax' : 'not stated'),
    monthly_income: income > 0 ? r2(income) : null, existing_monthly_debt: r2(existing), ratio_before_percent: income > 0 ? pct(existing, income) : null };

  if (price > 0) {
    const amount = Math.max(0, price - deposit);
    out.loan_price = r2(price); out.deposit = r2(deposit); out.amount_borrowed = r2(amount); out.annual_rate_percent = rate;
    out.main = plan(amount, rate, months, income, existing);
    const alts = [];
    if (months > 60) alts.push(plan(amount, rate, months - 60, income, existing));
    alts.push(plan(amount, rate, months + 60, income, existing));
    out.other_terms = alts;
    out.if_rate_rises_1_point = plan(amount, rate + 1, months, income, existing);
    if (deposit === 0 && price >= 1000) out.if_deposit_10_percent_more = plan(Math.max(0, price - price * 0.1), rate, months, income, existing);
  }
  if (target > 0 && target < 100) {
    const room = income * target / 100 - existing;
    out.target = { ratio_percent: target, room_for_new_payment: r2(Math.max(0, room)), max_loan: room > 0 ? r2(loanFor(room, rate, months)) : 0, months, annual_rate_percent: rate };
  }
  return out;
}

function describeForModel(r) {
  if (r.result === 'needs_more') return `Cannot work it out yet. Missing: ${r.missing.join(', ')}. Ask for the missing figures one short question at a time (the amount, the yearly interest rate, how many years). Do not guess any figure.`;
  if (r.result === 'invalid') return 'Those figures do not look right (a negative amount, a rate above 60%, or a term over 50 years). Ask the person to check them. Do not guess.';
  const m = (n) => 'EC$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const L = [];
  if (r.monthly_income === null) L.push('No income was given, so only the payment and interest are worked out. Give those first. Then say that with their monthly income (and whether it is before or after tax) you can also show the debt ratio and what is left each month, and offer to do that. Do not ask for income before giving the payment.');
  else L.push(`Monthly income used: ${m(r.monthly_income)} (${r.income_basis}). Existing monthly debt payments: ${m(r.existing_monthly_debt)}. Debt ratio now (existing payments / income): ${r.ratio_before_percent}%.`);
  if (r.main) {
    const x = r.main;
    L.push(`Loan: borrowing ${m(r.amount_borrowed)}${r.deposit ? ` (price ${m(r.loan_price)} less deposit ${m(r.deposit)})` : ''} at ${r.annual_rate_percent}% a year over ${x.years} years.`);
    L.push(`Monthly payment: ${m(x.monthly_payment)}. Total repaid: ${m(x.total_repaid)}, of which interest ${m(x.total_interest)}.`);
    if (r.monthly_income !== null) L.push(`Debt ratio with this loan (all debt payments / income): ${x.ratio_after_percent}%. Left each month after debts: ${m(x.left_each_month)} (before food, rent, bills and other living costs).`);
    for (const a of r.other_terms) L.push(`Over ${a.years} years instead: payment ${m(a.monthly_payment)}, interest ${m(a.total_interest)}${a.ratio_after_percent === null ? '' : `, ratio ${a.ratio_after_percent}%`}.`);
    L.push(`If the rate were 1 point higher: payment ${m(r.if_rate_rises_1_point.monthly_payment)}${r.if_rate_rises_1_point.ratio_after_percent === null ? '' : `, ratio ${r.if_rate_rises_1_point.ratio_after_percent}%`}.`);
    if (r.if_deposit_10_percent_more) L.push(`With a deposit of 10% of the price: payment ${m(r.if_deposit_10_percent_more.monthly_payment)}${r.if_deposit_10_percent_more.ratio_after_percent === null ? '' : `, ratio ${r.if_deposit_10_percent_more.ratio_after_percent}%`}.`);
  }
  if (r.target) L.push(`If total debt payments were kept to ${r.target.ratio_percent}% of income: room for a new payment of ${m(r.target.room_for_new_payment)} a month, which carries a loan of about ${m(r.target.max_loan)} at ${r.target.annual_rate_percent}% over ${r.target.months / 12} years.`);
  L.push('How to answer: give the payment, the ratio before and after, what is left each month and the interest in a few short lines, and mention one or two of the what-ifs only if useful. Give NO verdict: do not say whether they should take the loan, whether it is affordable or good, and do not name a limit as an SVG rule. Say that each lender sets its own limit and decides on approval, so they should ask their lender. Say the figures leave out fees, insurance and any change in rate, and that this is a calculator, not financial advice. Never change a figure or calculate your own.');
  return L.join('\n');
}

module.exports = { check, describeForModel, payment, loanFor };
