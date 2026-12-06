// Batch regime setter: each house carries a regime (im4/im7/wh4) that drives its entry's procedure, so a mixed
// consolidation (some into bond, some home-use) splits per waybill. Exercises houseDraft + procForRegime + applyPrefill.
// Run: node tests/warehouse-batch.js
const fs = require('fs'), path = require('path');
const page = fs.readFileSync(path.join(__dirname, '../public/greenlane/index.html'), 'utf8');
const procSrc = page.match(/function procForRegime\(regime\) \{[\s\S]*?\n\}\n/)[0];
const hdSrc = page.match(/function houseDraft\(h\) \{[\s\S]*?\n\}\n/)[0];
const apSrc = page.match(/function applyPrefill\(d, pf\) \{[\s\S]*?\n\}\n/)[0];
// houseDraft closes over module-scope B and calls procForRegime; inject B and include procForRegime in scope
const make = new Function('B', procSrc + hdSrc + ';return houseDraft');
const applyPrefill = new Function(apSrc + ';return applyPrefill')();
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const house = (over = {}) => ({ bol_reference: 'DEGRP1', consignee: 'SHOPPER ONE', consignee_code: '', packages: 4, gross_kg: 400, freight: 400, kind: 'bl', ...over });
const B = { manifestRef: '2026 42', flight: 'V1', carrier: 'TSGL', nationality: 'US', warehouse: 'PW001', im7Ref: 'VCKTN 2026 C 1234' };

// IM7 into bond
const d7 = make(B)(house({ regime: 'im7' }));
ok('im7 house → procedure 7000 700', d7.procedure && d7.procedure.cpc === '7000' && d7.procedure.add === '700', JSON.stringify(d7.procedure));
ok('im7 carries the warehouse, no previous doc', d7.procedure.warehouse === 'PW001' && !d7.procedure.previousDoc);

// WH4 ex-bond
const d4 = make(B)(house({ regime: 'wh4' }));
ok('wh4 house → procedure 4070 000', d4.procedure && d4.procedure.cpc === '4070' && d4.procedure.add === '000');
ok('wh4 carries the warehouse and the IM7 reference', d4.procedure.warehouse === 'PW001' && d4.procedure.previousDoc === 'VCKTN 2026 C 1234');

// IM4 / no regime → no forced procedure
ok('no-regime house → no procedure (stays IM4)', !make(B)(house()).procedure);
ok('explicit im4 → no procedure', !make(B)(house({ regime: 'im4' })).procedure);

// a mixed batch: one house im7, one im4 — different procedures from the same batch
ok('mixed batch: im7 and im4 houses differ', make(B)(house({ regime: 'im7' })).procedure.cpc === '7000' && !make(B)(house({ regime: 'im4' })).procedure);

// applyPrefill carries the regime procedure onto an entry with none, but never overrides a broker-set one
const e1 = { invoice: { buyer: {} }, manifest: {}, transport: {} };
applyPrefill(e1, make(B)(house({ regime: 'wh4' })));
ok('applyPrefill: sets the WH4 procedure on an entry with none', e1.procedure && e1.procedure.cpc === '4070' && e1.procedure.previousDoc === 'VCKTN 2026 C 1234');
const e2 = { invoice: { buyer: {} }, manifest: {}, transport: {}, procedure: { cpc: '4300', add: 'A03', ref: 'CAB-1' } };
applyPrefill(e2, make(B)(house({ regime: 'im7' })));
ok('applyPrefill: keeps a procedure the broker already set', e2.procedure.cpc === '4300' && e2.procedure.add === 'A03');

console.log(out.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
