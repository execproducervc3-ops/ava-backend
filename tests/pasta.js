// Pasta under S.R.&O. No. 14 of 2026 (Article 164, local pasta industry; customs.gov.vc/public-notice-article-164):
// pre-cut macaroni, elbows, ziti, fusilli, noodles, shells and penne of 100% durum wheat are 100% from third countries,
// 50% from CARICOM MDCs and 0% from CARICOM LDCs (certificate of origin, LDC/MDC in box 36); other pasta stays 20% (CARICOM 0%).
// Run: node tests/pasta.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const draft = (code, origin, cert = false) => {
  const d = { invoice: { number: 'P1', date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'FOOD EXPORTS', country: origin }, buyer: { name: 'KINGSTOWN WHOLESALE' }, charges: {},
    lines: [{ description: 'Penne rigate 100% durum wheat 500 g', quantity: 200, unit: 'EA', unit_price: 1, amount: 200, origin, net_kg: 100 }] },
    transport: { kind: 'bl', number: 'BL9', from: 'Port of Spain', pieces: 10, gross_kg: 110, freight: 50 }, manifest: { manifest_ref: '2026 91', bol_reference: 'BL9', packages: 10, package_code: 'CT', gross_kg: 110, location_code: 'KTNWH', bol_nature: '23' },
    consigneeCode: 'C0000006', exchangeRate: 2.717, acks: cert ? { pref0: true } : {}, overrides: {}, items: [{ code, source: 'broker', confidence: 1 }] };
  const p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack && !/^ccl|^pref/.test(c.id || '')) d.acks[c.id] = true;
  return d;
};
const run = (code, origin, cert) => gl.prepare(draft(code, origin, cert));
const duty = p => p.ready ? p.assessment.items[0].assessment.taxes.find(t => t.type === 'ICD') : null;
const stop = (p, re) => p.checks.some(c => c.level === 'stop' && re.test(c.msg));
const check = (p, re) => p.checks.some(c => c.level === 'check' && re.test(c.msg));

ok('the six new lines are in the tariff', ['19021100100', '19021100200', '19021100900', '19021900100', '19021900200', '19021900900'].every(c => gl.line(c)));
ok('the old 1902.19.00.000 line now has the new lines under it, so it is stopped', (gl.line('19021900000').subLines || []).length === 3 && stop(run('19021900000', 'US'), /more specific|lines under|specific line|1902190010/i), JSON.stringify(run('19021900000', 'US').checks.filter(c => c.level === 'stop').map(c => c.msg)));
ok('the classifier is offered the new lines, not the old one', gl.linesUnder('190219').map(l => l.code).join() === '19021900100,19021900200,19021900900');

let p = run('19021900900', 'US');
ok('US penne: 100% duty', p.ready && duty(p).rate === 100, p.ready ? duty(p).rate : p.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' / '));
p = run('19021900900', 'IT');
ok('Italian penne: 100% (the EPA rate does not apply here)', p.ready && duty(p).rate === 100);
p = run('19021900200', 'TT', true);
ok('Trinidad penne with a certificate: 50% (CARICOM MDC)', p.ready && duty(p).rate === 50, p.ready ? duty(p).rate : '');
ok('... with MDC in box 36 of the entry file', p.ready && /<Preference_code>MDC<\/Preference_code>/.test(p.xml));
p = run('19021900200', 'GD', true);
ok('Grenada penne with a certificate: 0% (CARICOM LDC), LDC in box 36', p.ready && duty(p).rate === 0 && /<Preference_code>LDC<\/Preference_code>/.test(p.xml));
p = run('19021900200', 'TT', false);
ok('Trinidad penne without a certificate: stopped — it goes on the third-country line at 100%', stop(p, /Without a certificate it goes on 19021900900 at 100%/));
p = run('19021900200', 'US', true);
ok('US penne on the CARICOM line: stopped', stop(p, /Goods from outside CARICOM go on 19021900900/));
p = run('19021900900', 'JM');
ok('Jamaican penne on the third-country line: pointed to the CARICOM line', check(p, /goes on 19021900200 \(50%/));
p = run('19021100100', 'US');
ok('other egg pasta from the US: 20%', p.ready && duty(p).rate === 20);
p = run('19021100100', 'TT', true);
ok('other egg pasta from Trinidad with a certificate: 0%, CCM in box 36', p.ready && duty(p).rate === 0 && /<Preference_code>CCM<\/Preference_code>/.test(p.xml));
ok('the order is named on the line', /S\.R\.&O\. No\. 14 of 2026/.test(JSON.stringify(gl.line('19021900900'))));

console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
