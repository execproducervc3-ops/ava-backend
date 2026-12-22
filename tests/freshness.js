const assert = require('assert');
const F = require('../netlify/functions/freshness-core');
let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };
const at = (s) => Date.parse(s + 'T12:00:00Z');
const by = (r, id) => r.find(a => a.id === id);
t('every area says what it is, when it was checked and how to refresh it', () => { for (const a of F.check(at('2026-12-22'))) assert(a.id && a.label && a.reason && a.how, JSON.stringify(a)); });
t('the electoral schedule is stale once it has ended or ends within a week', () => {
  const a = by(F.check(at('2026-12-22')), 'electoral'); assert(a.stale && /ended 2026-12-16/.test(a.reason), a.reason);
  assert(by(F.check(at('2026-12-12')), 'electoral').stale, 'ends in 4 days');
  assert(!by(F.check(at('2026-10-20')), 'electoral').stale, 'plenty left in October');
});
t('legal draft guides awaiting review are reported as information, not as stale', () => { const a = by(F.check(at('2026-12-22')), 'legal-review'); assert(a && a.info && !a.stale && /draft guide/.test(a.reason)); });
t('tariff and vehicle tables go stale after their window', () => {
  assert(!by(F.check(at('2026-12-22')), 'tariff').stale); assert(by(F.check(at('2027-06-01')), 'tariff').stale);
  assert(!by(F.check(at('2027-03-01')), 'vehicle-surcharge').stale); assert(by(F.check(at('2027-07-01')), 'vehicle-surcharge').stale);
});
t('stale() returns only the stale ones', () => { const s = F.stale(at('2026-12-22')); assert(s.length >= 1 && s.every(a => a.stale)); });
console.log(fail ? `freshness: ${fail} failed, ${pass} passed` : `freshness: all ${pass} pass`); process.exit(fail ? 1 : 0);
