// Tariff accuracy check: runs Green Lane's own classifier (the same two AI stages the entry screen uses, with no
// remembered lines) on items a licensed broker already classified in real ASYCUDA entries, and compares.
// Not part of the Green Lane app. Needs ANTHROPIC_API_KEY in the environment (never pasted in chat).
//   ANTHROPIC_API_KEY=... node tools/tariff-accuracy/run.js [--limit 20] [--set groceries] [--stub]
// --stub uses a fake classifier to check the scoring only (no AI, no cost).
// Writes tools/tariff-accuracy/results-<date>.json and prints the summary.
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const fs = require('fs'), path = require('path');
const gl = require('../../netlify/functions/greenlane-core.js');
const arg = k => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };
const STUB = process.argv.includes('--stub');
let items = require('../../tests/fixtures/broker-classified.json').items;
if (arg('set')) items = items.filter(x => x.set === arg('set'));
if (arg('limit')) items = items.slice(0, Number(arg('limit')));

if (STUB) {   // a fake classifier: right on 2 of 3 items, one digit off on the rest, to check the arithmetic
  let n = 0;
  gl.classifyA = async its => its.map(it => ({ stageA: { hs6: it._code.slice(0, 6), reason: 'stub', facts_needed: [], candidates: [{ code: it._code }] } }));
  gl.classifyB = async its => its.map(it => { const right = n++ % 3 !== 2, c = it._code; return { code: right ? c : c.slice(0, 8) + (c[8] === '9' ? '0' : '9') + c.slice(9), confidence: right ? 0.9 : 0.6, alternative: right ? null : c, source: 'suggested' }; });
}

(async () => {
  const rows = [], t0 = Date.now();
  for (let i = 0; i < items.length; i += 10) {
    const part = items.slice(i, i + 10).map(x => ({ description: x.description, origin: x.origin, fresh: true, ...(STUB ? { _code: x.broker_code } : {}) }));
    let a, b;
    try {
      a = await gl.classifyA(part, async () => null);
      const forB = part.map((p, k) => (a[k] && a[k].stageA ? { ...p, stageA: a[k].stageA } : null));
      const live = forB.filter(Boolean); const got = live.length ? await gl.classifyB(live) : [];
      b = forB.map(x => (x ? got.shift() : null));
    } catch (e) { console.log('AI call failed at item', i + 1, '-', e.message); process.exit(1); }
    part.forEach((p, k) => {
      const want = items[i + k].broker_code, r = (b && b[k]) || (a[k] && a[k].final) || {}, code = r.code || '';
      const cands = ((a[k] && a[k].stageA && a[k].stageA.candidates) || []).map(c => c.code);
      rows.push({ description: p.description, set: items[i + k].set, broker: want, greenLane: code, confidence: r.confidence ?? null, alternative: r.alternative || null,
        exact: code === want, sub8: code.slice(0, 8) === want.slice(0, 8), hs6: code.slice(0, 6) === want.slice(0, 6), heading: code.slice(0, 4) === want.slice(0, 4),
        altMatches: r.alternative === want, inCandidates: cands.includes(want), knownLine: !!gl.line(want), reason: r.reason || '' });
    });
    process.stdout.write(`  ${Math.min(i + 10, items.length)} / ${items.length}\r`);
  }
  const n = rows.length, pct = x => (100 * x / Math.max(1, n)).toFixed(1) + '%', avg = a => a.length ? (100 * a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) + '%' : '—';
  const conf = rows.filter(r => r.confidence != null), right = conf.filter(r => r.exact), wrong = conf.filter(r => !r.exact);
  const S = {
    items: n, seconds: Math.round((Date.now() - t0) / 1000),
    averageConfidence: avg(conf.map(r => r.confidence)),
    exactMatch: pct(rows.filter(r => r.exact).length), sameHS6: pct(rows.filter(r => r.hs6).length), sameHeading: pct(rows.filter(r => r.heading).length),
    exactOrAlternative: pct(rows.filter(r => r.exact || r.altMatches).length),
    confidenceWhenRight: avg(right.map(r => r.confidence)), confidenceWhenWrong: avg(wrong.map(r => r.confidence)),
    wrongButFlaggedLow: `${wrong.filter(r => r.confidence < 0.7).length} of ${wrong.length}`,
    brokerLineAmongCandidates: pct(rows.filter(r => r.inCandidates).length),
  };
  const bySet = {}; for (const r of rows) { const s = bySet[r.set] ||= { n: 0, exact: 0, hs6: 0 }; s.n++; s.exact += r.exact; s.hs6 += r.hs6; }
  console.log('\nTariff accuracy' + (STUB ? ' (STUB: scoring check only, not Green Lane)' : '') + '\n', S);
  console.log('By kind of goods:', Object.fromEntries(Object.entries(bySet).map(([k, v]) => [k, `${v.exact}/${v.n} exact, ${v.hs6}/${v.n} same HS6`])));
  console.log('\nDisagreements:'); for (const r of rows.filter(r => !r.exact)) console.log(`  ${r.description.slice(0, 40).padEnd(40)} broker ${r.broker}  Green Lane ${r.greenLane || '—'} (${r.confidence != null ? Math.round(r.confidence * 100) + '%' : '?'})${r.altMatches ? ' [broker line was its alternative]' : ''}`);
  if (!STUB) fs.writeFileSync(path.join(__dirname, `results-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify({ summary: S, bySet, rows }, null, 1));
})();
