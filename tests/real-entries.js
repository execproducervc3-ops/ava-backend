// Real SVG ASYCUDA import entries (from a broker, Dec 2026), rebuilt through Green Lane and compared line by line
// with what ASYCUDA assessed. Fixture holds codes and figures only.
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
const F = require('./fixtures/asycuda-real-entries.json');
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info ? ' — ' + info : ''}`); };
for (const e of F.entries) {
  for (const mode of ['insurance as declared', 'insurance worked out by Green Lane']) {
    const toInv = c => c.nat ? c.nat / e.rate : 0;
    const d = {
      invoice: { number: 'X', currency: e.currency, incoterm: e.terms || 'FOB', seller: { name: 'S', country: 'TT' }, buyer: { name: 'B' },
        charges: { external_freight: toInv(e.costs.Gs_external_freight), internal_freight: toInv(e.costs.Gs_internal_freight), other: toInv(e.costs.Gs_other_cost) },
        lines: e.items.map(it => ({ description: 'goods', quantity: it.nmb || 1, unit: 'EA', unit_price: r2(it.price / (it.nmb || 1)), amount: it.price, origin: it.origin, containers: it.nmb, litres: it.ltr })) },
      transport: { kind: 'bl', number: 'B1' }, exchangeRate: e.rate, acks: {},
      overrides: mode.startsWith('insurance as') ? { insurance: toInv(e.costs.Gs_insurance) } : {},
      items: e.items.map(it => ({ code: it.code, source: 'broker', confidence: 1 })),
    };
    d.invoice.lines.forEach(l => { l.unit_price = null; });
    const p = gl.prepare(d);
    if (!p.ready) { ok(`${e.label} (${mode}): ready`, false, p.checks.filter(c => c.level === 'stop').map(c => c.msg).join(' | ')); continue; }
    const got = p.assessment.totalDue;
    const lineDiffs = p.assessment.items.map((it, i) => r2(it.assessment.total - e.items[i].total)).filter(x => Math.abs(x) > 0.05);
    ok(`${e.label} (${mode}): total EC$${got.toFixed(2)} vs ASYCUDA EC$${e.totalTaxes.toFixed(2)}`, Math.abs(got - e.totalTaxes) <= Math.max(0.5, e.items.length * 0.03), `diff ${r2(got - e.totalTaxes)}${lineDiffs.length ? `; ${lineDiffs.length} lines off by more than 5 cents: ${lineDiffs.slice(0, 6).join(', ')}` : ''}`);
    if (mode.startsWith('insurance worked')) { const ins = r2(p.assessment.items.reduce((s, it) => s + it.assessment.costsXCD.insurance, 0)); ok(`${e.label}: insurance EC$${ins.toFixed(2)} vs ASYCUDA EC$${e.costs.Gs_insurance.nat.toFixed(2)}`, Math.abs(ins - e.costs.Gs_insurance.nat) <= 0.06); }
  }
}
console.log(out.join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
