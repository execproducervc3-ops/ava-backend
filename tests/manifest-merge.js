// Putting a manifest back together after its pages were read one by one (public/greenlane/manifest-merge.js),
// and the spreadsheet chunking used to read manifest spreadsheets. Run: node tests/manifest-merge.js
const M = require('../public/greenlane/manifest-merge.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
const row = (n, extra = {}) => ({ n, b: `SPX${String(1000 + n)}`, c: `Customer ${n}`, p: 2, pc: 'PK', kg: 10.5, ...extra });
const rows = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => row(a + i));

// 1. three clean pages, totals on the last page
{
  const r = M.merge([
    { header: { manifest_ref: '2026 1301', voyage_or_flight: 'SPX 412' }, rows: rows(1, 20) },
    { header: { manifest_ref: '2026 1301' }, rows: rows(21, 40) },
    { header: {}, rows: rows(41, 47), totals: { waybills: 47, packages: 94, gross_kg: 493.5 } },
  ]);
  ok(r.houses.length === 47, 'clean: 47 houses');
  ok(r.agrees === true && r.notes.length === 0, 'clean: agrees with totals ' + JSON.stringify(r.notes));
  ok(r.header.manifest_ref === '2026 1301' && r.header.voyage_or_flight === 'SPX 412', 'clean: header kept');
  ok(r.houses.every(h => h.manifest_ref === '2026 1301'), 'clean: manifest ref on every house');
  ok(r.doubtful === 0, 'clean: nothing to check');
  ok(r.houses[46].pages[0] === 3, 'clean: page noted');
}
// 2. a row cut by the page break is joined
{
  const r = M.merge([
    { rows: [...rows(1, 9), { n: 10, b: 'SPX1010', c: 'Customer 10', d: 'Household' }], last_continues: true },
    { rows: [{ p: 3, pc: 'BX', kg: 22, d: 'goods and food' }, ...rows(11, 12)], first_continues: true, totals: { waybills: 12 } },
  ]);
  const h = r.houses.find(x => x.bol_reference === 'SPX1010');
  ok(r.houses.length === 12, 'split: 12 houses, not 13 (' + r.houses.length + ')');
  ok(h && h.packages === 3 && h.gross_kg === 22 && h.package_code === 'BX', 'split: second half fills the row');
  ok(h && h.description === 'Household goods and food', 'split: goods text joined');
  ok(r.agrees === true, 'split: agrees');
}
// a cut row on the next page is NOT joined unless the previous page said its last row continued
{
  const r = M.merge([{ rows: rows(1, 3) }, { rows: [{ p: 3 }, ...rows(4, 5)], first_continues: true }]);
  ok(r.houses.filter(h => h.bol_reference).length === 5 && r.houses.length === 6 && /no waybill number/.test(r.houses[3].doubt), 'no join without last_continues: the stray part stays apart, flagged, and the page leaves it out');
}
// 3. the same page photographed twice
{
  const p = { rows: rows(1, 10) };
  const r = M.merge([p, p, { rows: rows(11, 15), totals: { waybills: 15 } }]);
  ok(r.houses.length === 15 && r.agrees === true, 'duplicate page: counted once');
  ok(r.doubtful === 0, 'duplicate page: identical rows are not doubtful');
}
// same waybill with different figures on two pages -> doubtful
{
  const r = M.merge([{ rows: rows(1, 5) }, { rows: [row(3, { p: 4 })] }]);
  const h = r.houses.find(x => x.bol_reference === 'SPX1003');
  ok(r.houses.length === 5 && h.doubt && /different packages/.test(h.doubt), 'conflicting duplicate flagged: ' + (h && h.doubt));
}
// waybill written with spaces/dashes the second time counts as the same
{
  const r = M.merge([{ rows: [row(1, { b: 'SPX-1001' })] }, { rows: [row(1, { b: 'spx 1001' })] }]);
  ok(r.houses.length === 1, 'waybill matched ignoring spaces, dashes and case');
}
// 4. a missed row: line numbers jump, totals disagree
{
  const r = M.merge([{ rows: [...rows(1, 6), ...rows(8, 12)], totals: { waybills: 12, packages: 24, gross_kg: 126 } }]);
  ok(r.houses.length === 11, 'missed row: 11 read');
  ok(r.agrees === false, 'missed row: disagrees with totals');
  ok(r.notes.some(n => /line 7 not read/i.test(n)), 'missed row: line 7 named ' + JSON.stringify(r.notes));
  ok(r.notes.some(n => /Read 11 waybills; the manifest's total says 12/.test(n)), 'missed row: count note');
  ok(r.notes.some(n => /Packages add up to 22/.test(n)), 'missed row: packages note');
}
// weight within rounding is fine, outside is not
{
  const a = M.merge([{ rows: rows(1, 4), totals: { gross_kg: 42.2 } }]);   // 42.0 read
  ok(a.agrees === true, 'weight within 1 kg agrees');
  const b = M.merge([{ rows: rows(1, 4), totals: { gross_kg: 60 } }]);
  ok(b.agrees === false && /Weights add up to 42 kg/.test(b.notes.join()), 'weight off is noted');
}
// page subtotals ("carried forward") don't count as the grand total
{
  const r = M.merge([{ rows: rows(1, 10), totals: { waybills: 10 } }, { rows: rows(11, 20), totals: { waybills: 20 } }]);
  ok(r.agrees === true && r.totals.waybills === 20, 'largest total kept');
}
// 5. reader unsure of values, missing pieces
{
  const r = M.merge([{ rows: [row(1, { u: ['b', 'kg'] }), row(2, { c: '' }), row(3, { b: 'X1' }), { n: 4, c: 'No number' }] }]);
  const [h1, h2, h3, h4] = r.houses;
  ok(/not sure of the waybill number, weight/.test(h1.doubt || ''), 'unsure fields named: ' + h1.doubt);
  ok(/no consignee read/.test(h2.doubt || ''), 'missing consignee flagged');
  ok(/looks too short/.test(h3.doubt || ''), 'short waybill flagged');
  ok(h4 && !h4.bol_reference && /no waybill number/.test(h4.doubt), 'row without a number kept and flagged (the page leaves it out)');
  ok(r.doubtful === 4, 'four to check');
  ok(r.agrees === null && r.notes.length === 0, 'no totals, no notes');
}
// numbers as printed: commas, currency signs
{
  const r = M.merge([{ rows: [row(1, { kg: '1,250.50', f: 'US$ 85.00', fc: 'usd' })] }]);
  ok(r.houses[0].gross_kg === 1250.5 && r.houses[0].freight === 85 && r.houses[0].freight_currency === 'USD', 'numbers cleaned');
}
// a single ASYCUDA waybill photo per page (the old way) still works
{
  const r = M.merge([{ rows: [row(5)] }, { rows: [row(9)] }, { rows: [row(2)] }]);
  ok(r.houses.length === 3, 'single waybill pages');
  ok(r.notes.some(n => /Manifest lines 3, 4, 6, 7, 8 not read/.test(n)), 'gaps between single waybills are pointed out ' + JSON.stringify(r.notes));
}
// empty / failed pages
{
  const r = M.merge([null, { rows: [] }, { rows: rows(1, 2) }]);
  ok(r.houses.length === 2, 'empty and failed pages skipped');
}

// 6. spreadsheet chunking: heading row repeated with each part, nothing lost
{
  process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
  const gl = require('../netlify/functions/greenlane-core');
  const XLSX = require('xlsx');
  const aoa = [['SWIFT PAC CONSOLIDATED MANIFEST'], ['Manifest', '2026 1301', 'Flight', 'SPX 412'], [], ['Line', 'HAWB', 'Consignee', 'Pcs', 'Kg']];
  for (let i = 1; i <= 130; i++) aoa.push([i, `SPX${1000 + i}`, `Customer ${i}`, 2, 10.5]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Manifest');
  const data = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
  const ch = gl.sheetChunks({ name: 'm.xlsx', data });
  ok(ch.length === 3, 'spreadsheet: 130 rows in 3 parts (' + ch.length + ')');
  ok(ch.every(c => c.includes('Line,HAWB,Consignee,Pcs,Kg') && c.includes('2026 1301')), 'spreadsheet: heading and manifest number in every part');
  const all = ch.join('\n'); ok(Array.from({ length: 130 }, (_, i) => `SPX${1001 + i}`).every(b => all.includes(b + ',')), 'spreadsheet: every row in some part');
  ok(/last part/.test(ch[2]) && /more rows follow/.test(ch[0]), 'spreadsheet: parts say whether more follow');
}

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
