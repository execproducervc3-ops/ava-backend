// Batch-level WH4 setter: marking a whole batch as ex-warehouse removals stamps procedure 4070 (drawing from one IM7)
// onto every entry built from a house. Exercises the page's houseDraft + applyPrefill. Run: node tests/warehouse-batch.js
const fs = require('fs'), path = require('path');
const page = fs.readFileSync(path.join(__dirname, '../public/greenlane/index.html'), 'utf8');
const hdSrc = page.match(/function houseDraft\(h\) \{[\s\S]*?\n\}\n/)[0];
const apSrc = page.match(/function applyPrefill\(d, pf\) \{[\s\S]*?\n\}\n/)[0];
// houseDraft closes over the module-scope B (the open batch); inject it as a parameter
const make = new Function('B', hdSrc + ';return houseDraft');
const applyPrefill = new Function(apSrc + ';return applyPrefill')();
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const house = { bol_reference: 'DEGRP1', consignee: 'SHOPPER ONE', consignee_code: '', packages: 4, gross_kg: 400, freight: 400, kind: 'bl' };

// batch set as WH4 removals from an IM7
const bWh4 = { manifestRef: '2026 42', flight: 'V1', carrier: 'TSGL', nationality: 'US', warehouse: 'PW001', im7Ref: 'VCKTN 2026 C 1234' };
const d1 = make(bWh4)(house);
ok('WH4 batch: house draft carries procedure 4070 000', d1.procedure && d1.procedure.cpc === '4070' && d1.procedure.add === '000', JSON.stringify(d1.procedure));
ok('WH4 batch: procedure carries the warehouse and the IM7 reference', d1.procedure.warehouse === 'PW001' && d1.procedure.previousDoc === 'VCKTN 2026 C 1234');

// batch with no IM7 set → ordinary home-use entry, no procedure forced
const bPlain = { manifestRef: '2026 42', flight: 'V1', carrier: 'TSGL', nationality: 'US', warehouse: '', im7Ref: '' };
const d2 = make(bPlain)(house);
ok('plain batch: no procedure forced (stays IM4)', !d2.procedure);

// applyPrefill carries the batch WH4 procedure onto an entry that has none…
const e1 = { invoice: { buyer: {} }, manifest: {}, transport: {} };
applyPrefill(e1, make(bWh4)(house));
ok('applyPrefill: sets the WH4 procedure on an entry with none', e1.procedure && e1.procedure.cpc === '4070' && e1.procedure.previousDoc === 'VCKTN 2026 C 1234');

// …but does not override a procedure the broker already set on the entry
const e2 = { invoice: { buyer: {} }, manifest: {}, transport: {}, procedure: { cpc: '4300', add: 'A03', ref: 'CAB-1' } };
applyPrefill(e2, make(bWh4)(house));
ok('applyPrefill: keeps a procedure the broker already set', e2.procedure.cpc === '4300' && e2.procedure.add === 'A03');

console.log(out.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
