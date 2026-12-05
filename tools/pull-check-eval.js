// Runs the mirrored messages against a live Pull Check and flags any difference between the two parties' versions.
// Usage: PULL_CHECK_URL=https://askvincy.com/.netlify/functions/pull-check PULL_CHECK_KEY=... node tools/pull-check-eval.js
const fx = require('../tests/fixtures/pull-check-mirror-pairs.json');
const URL_ = process.env.PULL_CHECK_URL, KEY = process.env.PULL_CHECK_KEY || '';
if (!URL_) { console.error('Set PULL_CHECK_URL (and PULL_CHECK_KEY if the preview is locked).'); process.exit(2); }
const fill = (t, m) => t.replace(/\{(\w+)\}/g, (_, k) => m[k]);
const swapP = s => JSON.stringify(s).replace(/NDP/g, '@@').replace(/ULP/g, 'NDP').replace(/@@/g, 'ULP');
const ask = async text => { const r = await fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/json', 'x-pull-check-key': KEY }, body: JSON.stringify({ text }) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const named = r => (r.body.political?.parties || []).map(p => p.party + ':' + p.stance).sort().join(',') || 'none';
const tech = r => (r.body.techniques || []).map(t => t.id).sort().join(',');
(async () => {
  let issues = 0;
  for (const pr of fx.pairs) {
    const a = await ask(fill(pr.text, fx.parties.NDP)), b = await ask(fill(pr.text, fx.parties.ULP));
    const row = { id: pr.id, ndp_version: { status: a.status, pull: a.body.pull, parties: named(a), tech: tech(a) }, ulp_version: { status: b.status, pull: b.body.pull, parties: named(b), tech: tech(b) } };
    const mirrored = swapP(named(a)) === JSON.stringify(named(b)) || named(a).replace(/NDP/g, '@@').replace(/ULP/g, 'NDP').replace(/@@/g, 'ULP').split(',').sort().join() === named(b);
    const same = a.body.pull === b.body.pull && tech(a) === tech(b) && mirrored;
    if (!same) issues++;
    console.log((same ? 'OK   ' : 'DIFF ') + pr.id, JSON.stringify(row));
  }
  for (const c of fx.controls) { const r = await ask(c.text); const good = r.body.pull === 'none' && named(r) === 'none'; if (!good) issues++; console.log((good ? 'OK   ' : 'DIFF ') + 'control ' + c.id, r.body.pull, named(r)); }
  console.log(issues ? issues + ' difference(s) to look at' : 'All mirrored pairs and controls matched');
})();
