// Green Lane spreadsheet intake: size cap, type sniffing, row limit, normal files still read. No network.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost'; process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const XLSX = require('xlsx'); const core = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const fails = [];
const ok = (n, c, i = '') => { c ? pass++ : (fail++, fails.push(n + (i ? ' — ' + i : ''))); };
const b64 = b => Buffer.from(b).toString('base64');
const throwsMsg = f => { try { f(); return null; } catch (e) { return e.message; } };
const mk = rows => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Inv'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
const big = []; for (let i = 0; i < 5000; i++) big.push(['item' + i, i, 'x']);
const ch = core.sheetChunks({ data: b64(mk([['Desc', 'Qty'], ['Rice', 5], ['Flour', 2]])), name: 'a.xlsx' });
ok('normal xlsx reads', ch.length && /Rice/.test(JSON.stringify(ch)));
ok('csv text reads', /Rice/.test(JSON.stringify(core.sheetChunks({ data: b64('Desc,Qty\nRice,5\n'), name: 'a.csv' }))));
ok('empty refused', /empty/.test(throwsMsg(() => core.sheetChunks({ data: '', name: 'a.xlsx' }))));
ok('9 MB refused', /too large/.test(throwsMsg(() => core.sheetChunks({ data: b64(Buffer.alloc(9 * 1024 * 1024, 65)), name: 'a.xlsx' }))));
ok('binary junk refused', /does not look like/.test(throwsMsg(() => core.sheetChunks({ data: b64(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 0])), name: 'a.xlsx' }))));
const rows = JSON.stringify(core.sheetChunks({ data: b64(mk(big)), name: 'big.xlsx' }));
ok('row limit applied (row 4000 not read)', !/item4000/.test(rows) && /item10\b/.test(rows));
const t0 = Date.now(); core.sheetChunks({ data: b64(mk(big)), name: 'big.xlsx' }); ok('5000-row file reads fast', Date.now() - t0 < 3000);
ok('Object.prototype untouched', Object.getOwnPropertyNames(Object.prototype).length === Object.getOwnPropertyNames(Object.prototype).filter(k => !['polluted', 'isAdmin'].includes(k)).length);
const evil = mk([['__proto__', 'polluted'], ['constructor', 'isAdmin']]); try { core.sheetChunks({ data: b64(evil), name: 'e.xlsx' }); } catch (e) {}
ok('__proto__-style cells do not pollute', ({}).polluted === undefined && ({}).isAdmin === undefined);
console.log(`${pass} passed, ${fail} failed`); if (fail) { console.log(fails.join('\n')); process.exit(1); }
