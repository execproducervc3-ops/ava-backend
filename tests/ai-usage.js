// AI usage is metered per request, recorded against the company, and shown only to Green Lane's owner.
// Run: node tests/ai-usage.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'usage-test'; process.env.ANTHROPIC_API_KEY = 'test-key';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
// a fake Claude: answers stage A with a heading, and reports usage like the real API
let aiCalls = 0;
global.fetch = async (url, opt) => { if (!String(url).includes('anthropic')) throw new Error('no network'); aiCalls++;
  const lines = JSON.parse(opt.body).messages[0].content.map(c => c.text || '').join('').match(/"n":\d+/g) || ['"n":0'];
  const text = JSON.stringify({ lines: [...new Set(lines)].map(x => ({ n: +x.split(':')[1], hs6: '640399', reason: 'footwear' })) });
  return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text }], usage: { input_tokens: 1000, output_tokens: 200 } }) }; };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js');
const { handler, runManifestJob } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}, h = { 'x-gl-pass': 'owner-test' }) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const usageKeys = () => [...mem.keys()].filter(k => k.startsWith('usage/'));

(async () => {
  const st = gl.store(fakeStore), owner = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, owner, { name: 'Usage Co', plan: 'enterprise' }); const u = await A.createUser(st, owner, { org: 'usage-co', email: 'admin@usage.test', name: 'U', role: 'admin' });
  let tok = (await call('signin', { email: 'admin@usage.test', password: u.tempPassword }, {}, {})).token;
  await call('password', { old: u.tempPassword, new: 'usage-co-password' }, {}, { 'x-gl-session': tok });
  tok = (await call('signin', { email: 'admin@usage.test', password: 'usage-co-password' }, {}, {})).token;
  const H = { 'x-gl-session': tok };

  // nothing recorded for requests that don't use the AI
  await call('list', {}, {}, H);
  ok('no usage for a request without AI', usageKeys().length === 0);

  // three lines (two AI calls of two lines each) by the company
  const items = ['leather shoes', 'canvas sneakers', 'rubber boots'].map(d => ({ description: d, fresh: true }));
  const r = await call('classifyA', { items }, {}, H);
  ok('the tariff call itself still works', r.status === 200 && (r.lines || []).length === 3, JSON.stringify(r).slice(0, 200));
  const k = usageKeys();
  ok('one usage record for the request', k.length === 1, JSON.stringify(k));
  ok('recorded against the company', k[0] && k[0].includes('/usage-co/') && k[0].includes('~classifyA~'), k[0]);
  ok('every AI call in it counted', k[0] && k[0].split('~')[2] === String(aiCalls) && k[0].split('~')[3] === String(aiCalls * 1000) && k[0].split('~')[4] === String(aiCalls * 200), k[0] + ' calls ' + aiCalls);

  // a manifest page read in the background counts for the company that sent it
  mem.set('mjob/abc123', JSON.stringify({ org: 'usage-co', image: { mediaType: 'image/jpeg', data: 'x' } }));
  const before = aiCalls; await runManifestJob(st, 'abc123');
  ok('background manifest reading recorded', usageKeys().some(x => x.includes('/usage-co/') && x.includes('~manifest~')) && aiCalls > before);

  // the owner sees the cost; a company admin is refused
  const rep = await call('adminUsage', null);
  const c = rep.companies && rep.companies['usage-co'];
  const expectUsd = (aiCalls * 1000 * 2 + aiCalls * 200 * 10) / 1e6;
  ok('owner sees the company total', c && c.calls === aiCalls && Math.abs(c.usd - expectUsd) < 1e-6, JSON.stringify(rep));
  ok('owner sees where it goes', rep.byAction && rep.byAction.classifyA && rep.byAction.manifest, JSON.stringify(rep.byAction));
  ok('price and model come with it', rep.model === 'claude-sonnet-5-5' && rep.price.in === 2 && rep.price.out === 10);
  const no = await call('adminUsage', null, {}, H);
  ok('a company admin cannot see AI cost', no.status === 403, JSON.stringify(no));
  ok('the company admin still has the normal monitor', (await call('adminMonitor', null, {}, H)).status === 200);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
