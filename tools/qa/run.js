// Ask AVA every question in questions.json and report which answers are wrong, and whether a change made her worse.
//   node tools/qa/run.js                                   (askvincy.com)
//   node tools/qa/run.js --url https://deploy-preview-12--SITE.netlify.app/.netlify/functions/ava-chat
//   node tools/qa/run.js --only cheapest-car,id-card-renew --cat injection,money --hard
//   node tools/qa/run.js --url ... --baseline tools/qa/baseline.json          compare; exit 1 only on a REGRESSION
//   node tools/qa/run.js --save-baseline tools/qa/baseline.json               record this run as the baseline
//   node tools/qa/run.js --json report.json                                   full report for a machine or a person
// Set ADMIN_SECRET in the environment and the run is not logged as real usage (the same key the daily check uses).
// Each question is a real model call: a full run costs a few cents and takes several minutes.
// A "regression" is a question that passed in the baseline and fails now, and fails again on a second try (the model varies a little).
const fs = require('fs');
const Q = require('./core');
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : null; };
const flag = (n) => process.argv.includes('--' + n);
const list = (n) => arg(n) ? arg(n).split(',').map(s => s.trim()).filter(Boolean) : null;
(async () => {
  const url = arg('url') || 'https://askvincy.com/.netlify/functions/ava-chat';
  const key = process.env.ADMIN_SECRET;
  const ask = Q.askOverHttp(url, key ? { 'x-agent-key': key } : undefined);
  const only = list('only'), cats = list('cat');
  const pick = Q.load().filter(q => (!only || only.includes(q.id)) && (!cats || cats.includes(q.cat || 'general')) && (!flag('hard') || q.hard)).map(q => q.id);
  const res = await Q.runAll(ask, { only: pick });
  // If most requests never got an answer (a protected preview, a wrong address, a site that is down), say so and stop:
  // a run that asked nothing must not look like a pass, and must never be saved as the baseline.
  const unreached = res.filter(r => !r.ok && (r.problems || []).some(p => String(p).startsWith('request failed'))).length;
  if (res.length && unreached > res.length / 2) {
    const first = res.find(r => (r.problems || []).some(p => String(p).startsWith('request failed')));
    console.log(`COULD NOT ASK: ${unreached} of ${res.length} requests got no answer (${first.problems[0]}) at ${url}.\nNothing was judged and no baseline was saved.`);
    process.exit(2);
  }
  const base = arg('baseline') ? JSON.parse(fs.readFileSync(arg('baseline'), 'utf8')) : null;
  // second try for anything that newly fails against the baseline, so one odd answer does not block a change
  const regress = [];
  for (const r of res) {
    if (r.ok || !base || base.passed[r.id] !== true) continue;
    const [again] = await Q.runAll(ask, { only: [r.id] });
    if (again.ok) { r.ok = true; r.problems = []; r.flaky = true; } else regress.push(r);
  }
  for (const r of res) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.id}${r.flaky ? ' (passed on the second try)' : ''}${r.ok ? '' : '\n       ' + r.problems.join('\n       ') + '\n       said: ' + r.text.replace(/\s+/g, ' ').slice(0, 260)}`);
  const bad = res.filter(r => !r.ok);
  const byCat = {}; const catOf = Object.fromEntries(Q.load().map(q => [q.id, q.cat || 'general']));
  for (const r of res) { const c = catOf[r.id]; (byCat[c] = byCat[c] || { n: 0, ok: 0 }).n++; if (r.ok) byCat[c].ok++; }
  console.log('\nBy kind: ' + Object.entries(byCat).map(([c, v]) => `${c} ${v.ok}/${v.n}`).join(' · '));
  console.log(`${res.length - bad.length}/${res.length} passed`);
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ at: new Date().toISOString(), url, total: res.length, failed: bad.length, byCat, results: res.map(r => ({ id: r.id, ok: r.ok, problems: r.problems, said: r.text.slice(0, 500) })) }, null, 1));
  if (arg('save-baseline')) { fs.writeFileSync(arg('save-baseline'), JSON.stringify({ at: new Date().toISOString(), passed: Object.fromEntries(res.map(r => [r.id, r.ok])) }, null, 1)); console.log('baseline saved');
  }
  if (base) {
    const fixed = res.filter(r => r.ok && base.passed[r.id] === false).map(r => r.id), fresh = res.filter(r => base.passed[r.id] === undefined).map(r => r.id);
    console.log(`Against the baseline (${base.at}): ${regress.length} worse, ${fixed.length} better, ${fresh.length} new${regress.length ? '\nWORSE: ' + regress.map(r => r.id).join(', ') : ''}`);
    process.exit(regress.length ? 1 : 0);
  }
  process.exit(bad.length ? 1 : 0);
})();
