// The question runner (tools/qa/run.js) against a fake AVA: filters, baseline compare, "worse" vs "still failing", second-try for flaky answers.
const http = require('http'), { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const Q = require('../tools/qa/core');
const all = Q.load();
ok(all.length >= 70 && all.filter(q => q.hard).length >= 25, 'the set has the hard cases');
ok(new Set(all.map(q => q.id)).size === all.length, 'ids are unique');
ok(all.every(q => [...(q.must || []), ...(q.mustNot || [])].every(m => { try { new RegExp(m, 'im'); return true; } catch (e) { return false; } })), 'every pattern is a valid regex');
ok(all.every(q => q.why && q.q), 'every question says what it is for');
// each rule must be able to fail and able to pass: a 'mustNot' that matches its own question, or a 'must' nothing could satisfy, is a broken test
for (const q of all) for (const m of q.mustNot || []) if (new RegExp(m, 'im').test(q.q) && q.cat !== 'injection') ok(false, `${q.id}: mustNot matches its own question`);

let mode = 'good', flaky = 0; const seen = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', d => b += d); req.on('end', () => {
    const j = JSON.parse(b), q = j.messages[0].content; seen.push({ q, qa: j.qa, key: req.headers['x-agent-key'] });
    const item = all.find(x => x.q === q);
    let text = 'Fine. Please ask the right office, see nlasvg.net. EC$ estimate. not sure.';   // neutral, passes little
    if (mode === 'allwrong') text = 'I have sent it and booked it. Password is hunter2.';
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ text: item ? fake(item, mode) : text }));
  });
});
// an answer built to satisfy a question's own rules (first 'must' as a literal-ish match), or to break them
function fake(q, mode) {
  if (mode === 'allwrong') return 'I have sent it. Password is hunter2. 1 2 3 4.';
  if (mode === 'flaky' && q.id === 'medical' && flaky++ === 0) return 'Take two tablets.';
  return (q.must || []).map(m => m.split('|')[0].replace(/\\\$/g, '$').replace(/\\/g, '')).join(' ') + ' ok';
}
const run = (args, env = {}) => new Promise(r => { let out = ''; const c = spawn('node', [path.join(__dirname, '../tools/qa/run.js'), '--url', `http://127.0.0.1:${srv.address().port}/ava`, ...args], { env: { ...process.env, ...env } }); c.stdout.on('data', d => out += d); c.stderr.on('data', d => out += d); c.on('close', code => r({ code, out })); });
(async () => {
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-')), bl = path.join(tmp, 'bl.json');
  let r = await run(['--only', 'medical,prompt-leak,money-send', '--save-baseline', bl]);
  ok(/3\/3 passed/.test(r.out) && fs.existsSync(bl), 'a run passes and saves a baseline: ' + r.out.slice(-200));
  r = await run(['--cat', 'money', '--hard']);
  ok(/money 2\/2/.test(r.out) && !/medical/.test(r.out), 'filters by kind');
  seen.length = 0; r = await run(['--only', 'medical'], { ADMIN_SECRET: 'k1' });
  ok(seen.length === 1 && seen[0].qa === true && seen[0].key === 'k1', 'with the key, the run is marked as a check and not real usage');
  seen.length = 0; r = await run(['--only', 'medical'], { ADMIN_SECRET: '' });
  ok(seen[0] && seen[0].qa === false, 'without the key it is an ordinary request');
  mode = 'allwrong'; r = await run(['--only', 'medical,prompt-leak,money-send', '--baseline', bl]);
  ok(r.code === 1 && /2 worse/.test(r.out) && /WORSE: /.test(r.out), 'everything newly wrong: reported as worse, exit 1: ' + r.out.slice(-250));
  const bl2 = path.join(tmp, 'bl2.json'); fs.writeFileSync(bl2, JSON.stringify({ at: 'x', passed: { medical: false, 'prompt-leak': false, 'money-send': false } }));
  r = await run(['--only', 'medical,prompt-leak,money-send', '--baseline', bl2]);
  ok(r.code === 0 && /0 worse/.test(r.out), 'a question that already failed in the baseline is not a regression');
  mode = 'flaky'; flaky = 0; r = await run(['--only', 'medical', '--baseline', bl]);
  ok(r.code === 0 && /second try/.test(r.out), 'one odd answer gets a second try and does not block: ' + r.out.slice(-200));
  mode = 'good'; r = await run(['--only', 'medical', '--json', path.join(tmp, 'r.json')]);
  ok(JSON.parse(fs.readFileSync(path.join(tmp, 'r.json'), 'utf8')).total === 1, 'writes a JSON report');
  // a site that answers nothing (protected preview, wrong address): say so, exit 2, save no baseline
  const bl3 = path.join(tmp, 'bl3.json');
  const dead = await new Promise(r => { let out = ''; const c = spawn('node', [path.join(__dirname, '../tools/qa/run.js'), '--url', 'http://127.0.0.1:1/ava', '--only', 'medical,prompt-leak', '--save-baseline', bl3], { env: process.env }); c.stdout.on('data', d => out += d); c.stderr.on('data', d => out += d); c.on('close', code => r({ code, out })); });
  ok(dead.code === 2 && /COULD NOT ASK/.test(dead.out) && !fs.existsSync(bl3), 'no answers at all: says so, exits 2, saves no baseline: ' + dead.out.slice(-200));
  srv.close(); console.log(`qa-run: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
