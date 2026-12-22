// Ask the live AVA every question in questions.json and report which answers are wrong.
//   node tools/qa/run.js                                  (askvincy.com)
//   node tools/qa/run.js --url https://deploy-preview-12--askvincy.netlify.app/.netlify/functions/ava-chat
//   node tools/qa/run.js --only cheapest-car,id-card-renew
// Each question is a real model call, so a full run costs a few cents and takes several minutes. Exit code 1 if any fail.
const Q = require('./core');
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : null; };
(async () => {
  const url = arg('url') || 'https://askvincy.com/.netlify/functions/ava-chat';
  const only = arg('only') ? arg('only').split(',') : null;
  const res = await Q.runAll(Q.askOverHttp(url), { only });
  for (const r of res) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.id}${r.ok ? '' : '\n       ' + r.problems.join('\n       ') + '\n       said: ' + r.text.replace(/\s+/g, ' ').slice(0, 260)}`);
  const bad = res.filter(r => !r.ok);
  console.log(`\n${res.length - bad.length}/${res.length} passed`);
  process.exit(bad.length ? 1 : 0);
})();
