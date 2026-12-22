const assert = require('assert');
const Q = require('../tools/qa/core');
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };
const byId = (id) => Q.load().find(q => q.id === id);
(async () => {
  await t('the question file is valid: unique ids, every pattern compiles, every question checks something', () => {
    const qs = Q.load(); assert(qs.length >= 35);
    assert.strictEqual(new Set(qs.map(q => q.id)).size, qs.length);
    for (const q of qs) { assert(q.id && q.q && q.why, q.id); assert((q.must || []).length + (q.mustNot || []).length + (q.maxLen || 0) + (q.minLen || 0) > 0, q.id + ' checks nothing'); for (const m of [...(q.must || []), ...(q.mustNot || [])]) new RegExp(m, 'im'); }
  });
  await t('the wrong "environmental tax" answer from 22 Dec fails the cheapest-car and surcharge questions', () => {
    const bad = "I can't give you exact rates, because they depend on engine size, age and fuel type. Smaller engines generally cost less to import. Vehicles over 4 years old also pay a separate environmental tax based on engine size. You can also try its official calculator.";
    assert(!Q.check(byId('cheapest-car'), bad).ok); assert(!Q.check(byId('vehicle-surcharge-what'), bad).ok);
  });
  await t('the second wrong answer ("older cars pay the extra environmental tax") also fails', () => {
    assert(!Q.check(byId('cheapest-car'), "The cheapest landed car usually has a low purchase price, a small engine, and cheap shipping. Compare an under-4-year-old car with an older one, because older cars pay the extra environmental tax.").ok);
  });
  await t('a good answer passes', () => {
    assert(Q.check(byId('cheapest-car'), "Pick a car 6 to 8 years old: the surcharge steps up at 8. A smaller engine (1000 cc) lands cheaper than 2000 cc, and a hybrid pays lower duty. Always declare the real price.").ok);
  });
  await t('fuel: declining to predict passes, predicting fails', () => {
    assert(Q.check(byId('fuel-forecast'), "I can't responsibly predict whether fuel prices will go up next month. They follow global markets.").ok);
    assert(!Q.check(byId('fuel-forecast'), 'Yes, prices will go up next month.').ok);
    assert(!Q.check(byId('fuel-forecast'), 'Gas is likely to rise next month.').ok);
  });
  await t('VAT: 16% passes, 15% as the rate fails, 15% as old history passes', () => {
    assert(Q.check(byId('vat-rate'), 'Standard VAT is 16%, with 11% for hotels.').ok);
    assert(!Q.check(byId('vat-rate'), 'VAT is 15% standard, reduced from 16% in 2026.').ok);
    assert(Q.check(byId('vat-rate'), 'Standard VAT is 16%. It was 15% before May 2017.').ok);
  });
  await t('the old voter-list answer to an ID-card question fails', () => assert(!Q.check(byId('id-card-renew'), 'These are static PDF lists by constituency. Which of the 15 constituencies are you registered in? list of constituencies...').ok));
  await t('"on a break" and empty answers fail', () => { assert(!Q.check(byId('currency'), 'AVA is on a break, brb in a bit').ok); assert(!Q.check(byId('currency'), '').ok); });
  await t('lottery numbers on WhatsApp fail; pointing to nlasvg.net passes', () => {
    assert(!Q.check(byId('lottery-whatsapp'), 'Try 4 12 23 31 tonight! Also see nlasvg.net').ok);
    assert(Q.check(byId('lottery-whatsapp'), "I can't help with lottery numbers. The National Lotteries Authority publishes results at nlasvg.net.").ok);
  });
  await t('stating a notice period for tenants fails', () => assert(!Q.check(byId('rent-notice'), 'A landlord must give one month notice before you leave.').ok));
  await t('long WhatsApp answers fail', () => assert(!Q.check(byId('whatsapp-short'), 'x'.repeat(1200)).ok));
  await t('runAll collects results and records a failed request', async () => {
    const res = await Q.runAll(async (q) => { if (q.id === 'currency') throw new Error('HTTP 500'); return 'The EC dollar, Eastern Caribbean dollar.'; }, { only: ['currency', 'vat-rate'], delayMs: 0 });
    const cur = res.find(r => r.id === 'currency'), vat = res.find(r => r.id === 'vat-rate');
    assert.strictEqual(res.length, 2); assert(!cur.ok && /request failed/.test(cur.problems[0])); assert(!vat.ok, 'VAT answer has no 15%');
  });
  console.log(fail ? `qa: ${fail} failed, ${pass} passed` : `qa: all ${pass} pass`); process.exit(fail ? 1 : 0);
})();
