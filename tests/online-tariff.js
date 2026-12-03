// Customs' online tariff (customs.gov.vc/integrated-tariff-search, read 2 Dec 2026) applied over the published PDF:
// the rates it changes, the national lines it adds, and the lines it no longer has.
// Run: node tests/online-tariff.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const L = gl.line;
ok('vehicle lamps (8512.20): 25% duty, as the online tariff says (PDF said 10%)', L('85122000000').duty === 25 && L('85122000000').online.was.import_duty === 10);
ok('drones (8806): 20% (PDF said 5%)', L('88062100000').duty === 20);
ok('ceramic tiles (6907.21–23): 10% (PDF said 15%)', ['69072100000', '69072210000', '69072390000'].every(c => L(c).duty === 10));
ok('sardines and tuna: VAT 0 (PDF said 16%)', L('16041310000').vat === 0 && L('16041410000').vat === 0);
ok('durum wheat: VAT 0', L('10011900000').vat === 0);
ok('travel bags (4202): VAT 16 where the PDF had none', L('42029210000').vat === 16);
ok('new national lines added: other waters in bottles/cans vs other containers', L('22021090100') && L('22021090900') && /bottles or cans/.test(L('22021090100').desc));
ok('... the bottle/can line carries the bottle deposit levy', L('22021090100').dbl === 0.5 && !L('22021090900').dbl);
ok('the old other-waters line now has lines under it (so it is stopped if used)', (L('22021090000').subLines || []).includes('22021090100'));
ok('cellular phones have their own line', /Cellular phones/.test(L('85171410100').desc));
ok('the PDF\'s stray vitamin C lines are gone', !L('21069090100') && !L('21069090900'));
ok('lines the online tariff agrees on are untouched', L('39269090900').duty === 20 && !L('39269090900').online);
const d = { invoice: { number: 'L1', currency: 'USD', incoterm: 'FOB', seller: { name: 'AUTO PARTS', country: 'US' }, buyer: { name: 'B' }, charges: {}, lines: [{ description: 'Camera drone 249 g', quantity: 2, unit: 'EA', unit_price: 50, amount: 100, origin: 'CN', net_kg: 0.5 }] }, transport: { kind: 'awb', number: 'A1', gross_kg: 3, freight: 20 }, exchangeRate: 2.717, items: [{ code: '88062100000', source: 'broker', confidence: 1 }], acks: {} };
const p = gl.prepare(d);
ok('the entry says the online tariff was used, and what the PDF said', p.checks.some(c => /online tariff gives 88062100000 20% duty; the published tariff PDF says 5% duty/.test(c.msg)), p.checks.map(c => c.msg).filter(m => /online/.test(m)).join(' / '));
console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
