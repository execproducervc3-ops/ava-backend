// A preview site (AVA_ENV=preview) must not touch live records or the live WhatsApp number; the live site must behave as before.
const path = require('path'), root = path.join(__dirname, '../netlify/functions/');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const H = require(root + 'health-core.js'), IW = require(root + 'intent-watch.js');
(async () => {
  const w = []; const st = { setJSON: async (k, v) => { w.push(k); }, get: async () => null };
  delete process.env.AVA_ENV;
  ok(await H.record(st, 'model_error', { x: 1 }) === true && w.length === 1, 'live: health events are recorded');
  process.env.AVA_ENV = 'preview';
  ok(await H.record(st, 'model_error', { x: 1 }) === false && w.length === 1, 'preview: health events are not recorded');
  ok(await IW.watch({ text: 'hi', store: st, day: 'd', fetchFn: async () => ({ ok: true, json: async () => ({ content: [{ text: 'chat' }] }) }), key: 'k' }) === null && w.length === 1, 'preview: intents are not counted');
  delete process.env.AVA_ENV;
  ok(await IW.watch({ text: 'hi', store: st, day: 'd', fetchFn: async () => ({ ok: true, json: async () => ({ content: [{ text: 'chat' }] }) }), key: 'k' }) === 'chat', 'live: intents are counted');
  const toml = require('fs').readFileSync(path.join(__dirname, '../netlify.toml'), 'utf8');
  ok(/\[context\.deploy-preview\.environment\]\s+AVA_ENV = "preview"/.test(toml) && /\[context\.branch-deploy\.environment\]\s+AVA_ENV = "preview"/.test(toml), 'previews and branch deploys are marked in netlify.toml');
  ok(!/\[context\.production\.environment\][^\[]*AVA_ENV/.test(toml), 'production is never marked as a preview');
  console.log(`preview-guard: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
