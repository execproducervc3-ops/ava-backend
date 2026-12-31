// Green Lane Entry API: push addresses. Registering through the real API handler, then the minute job posting the status feed to
// fake receivers: order, signatures, retries and back-off, pausing, and refusing private addresses.
// Run: node tests/entry-hooks.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'test-secret';
const path = require('path');
const mem = new Map(), ET = new Map(); let EV = 0;
const fakeStore = () => ({
  get: async (k, o) => mem.has(k) ? (o && o.type === 'json' ? JSON.parse(mem.get(k)) : mem.get(k)) : null,
  setJSON: async (k, v, o) => { if (o && o.onlyIfMatch && ET.get(k) !== o.onlyIfMatch) return { modified: false }; if (o && o.onlyIfNew && mem.has(k)) return { modified: false }; mem.set(k, JSON.stringify(v)); ET.set(k, 'e' + (++EV)); return { modified: true }; },
  set: async (k, v) => mem.set(k, typeof v === 'string' ? v : JSON.stringify(v)), delete: async k => mem.delete(k),
  list: async ({ prefix } = {}) => ({ blobs: [...mem.keys()].filter(k => !prefix || k.startsWith(prefix)).map(key => ({ key })) }),
  getWithMetadata: async k => mem.has(k) ? { data: JSON.parse(mem.get(k)), etag: ET.get(k), metadata: {} } : null, getMetadata: async () => null, setMetadata: async () => {},
});
const bp = require.resolve('@netlify/blobs', { paths: [path.join(__dirname, '..')] });
require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const crypto = require('crypto');
const A = require('../netlify/functions/greenlane-auth.js');
const KEYS = require('../netlify/functions/greenlane-apikeys.js');
const HOOKS = require('../netlify/functions/greenlane-hooks.js');
const API = require('../netlify/functions/greenlane-entry-api.js');
const st = gl.store(require('@netlify/blobs').getStore);
const owner = { email: 'owner', org: 'main', role: 'owner' };
const api = async (key, method, path, body) => { const r = await API.handler({ httpMethod: method, path: '/entry/v1/' + path, queryStringParameters: {}, headers: { authorization: 'Bearer ' + key }, body: body ? JSON.stringify(body) : null }); return { code: r.statusCode, j: JSON.parse(r.body || '{}') }; };
const page = async (action, sess, body, q = {}) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers: sess, body: body ? JSON.stringify(body) : null }); return { code: r.statusCode, j: JSON.parse(r.body) }; };
const house = (n) => ({ waybill: 'SPXT' + (43000 + n), consignee: 'Customer ' + n, pieces: 1, packageCode: 'BX', kg: 1, goods: 'Shoes', value: 50, currency: 'USD' });
const manifest = (id, from, count) => ({ format: 'house-manifest', version: 1, id, sentAt: '2027-01-20T18:05:00Z', mode: 'air', master: '999-' + id, carrier: '99', voyage: 'SPX 502', date: '2027-01-21', loading: 'USMIA', office: 'VCAIA', houses: Array.from({ length: count }, (_, i) => house(from + i)) });

// fake receivers: what each address answers, and everything posted to it
let clock = Date.parse('2027-01-21T10:00:00Z');
const posts = [], answer = {}, dns = { 'hooks.swiftpac.test': ['203.0.113.10'], 'pickup.test': ['203.0.113.20'], 'other.test': ['203.0.113.30'], 'sneaky.test': ['203.0.113.40'] };
const fetchFake = async (url, opt) => { posts.push({ url, opt, body: JSON.parse(opt.body) }); const a = answer[url] || 200; if (a === 'throw') throw new Error('connect ECONNREFUSED'); if (a === 'hang') { const e = new Error('aborted'); e.name = 'AbortError'; throw e; } return { status: a }; };
const lookup = async (host) => { if (!dns[host]) throw new Error('ENOTFOUND'); return dns[host].map(address => ({ address, family: 4 })); };
const deps = { fetch: fetchFake, lookup, now: () => clock };
const run = () => HOOKS.deliver(st, deps);
const verify = (p, secret) => { const ts = p.opt.headers['X-GL-Timestamp']; const want = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${p.opt.body}`).digest('hex'); return p.opt.headers['X-GL-Signature'] === want; };
const mins = (n) => { clock += n * 60e3; };

(async () => {
  for (const id of ['swiftpac', 'other']) await st.set('auth/org/' + id, { id, name: id, plan: 'enterprise', active: true });
  const key = async (org, scopes, label) => (await KEYS.create(st, owner, { org, label, scopes })).key;
  const ct = await key('swiftpac', ['send', 'read'], 'Cargotrack'), pp = await key('swiftpac', ['read', 'collect'], 'Pickup Pal'), so = await key('swiftpac', ['send'], 'Send only'), ot = await key('other', ['send', 'read'], 'Other');
  const ctK = { org: 'swiftpac', keyId: 'k-ct', label: 'Cargotrack' }, ppK = { org: 'swiftpac', keyId: 'k-pp', label: 'Pickup Pal' }, otK = { org: 'other', keyId: 'k-ot', label: 'Other' };
  await api(ct, 'POST', 'manifests', manifest('OLD', 1, 2));   // two messages before anyone registers

  // registering through the API: only public https addresses
  for (const [u, why] of [['http://203.0.113.10/hook', 'plain http'], ['https://localhost/hook', 'localhost'], ['https://10.0.0.5/hook', 'a private address'], ['https://169.254.169.254/latest', 'the cloud metadata address'], ['https://[::1]/hook', 'IPv6 loopback'], ['https://192.168.1.10/h', 'a home network'], ['https://203.0.113.10:22/h', 'an odd port'], ['https://bob:pw@203.0.113.10/h', 'a password in it'], ['not a url', 'not a web address']])
    ok(`refused: ${why}`, (await api(pp, 'POST', 'webhooks', { url: u })).code === 400);
  ok('a key that may only send cannot register', (await api(so, 'POST', 'webhooks', { url: 'https://203.0.113.10/hook' })).code === 403);
  const viaApi = await api(pp, 'POST', 'webhooks', { url: 'https://203.0.113.99/gl' });
  ok('a public https address registers (201), with its secret shown once', viaApi.code === 201 && /^whsec_/.test(viaApi.j.secret) && viaApi.j.shown === 'once', JSON.stringify(viaApi.j));
  const ls = await api(pp, 'GET', 'webhooks');
  ok('the list never shows the secret', ls.code === 200 && ls.j.webhooks.length === 1 && !JSON.stringify(ls.j).includes(viaApi.j.secret));
  ok('the same address twice is refused', (await api(pp, 'POST', 'webhooks', { url: 'https://203.0.113.99/gl' })).code === 409);
  ok('removing it', (await api(pp, 'DELETE', 'webhooks/' + viaApi.j.id)).code === 200 && (await api(pp, 'GET', 'webhooks')).j.webhooks.length === 0);
  ok('removing it twice says so', (await api(pp, 'DELETE', 'webhooks/' + viaApi.j.id)).code === 404);

  // by name, checked through DNS
  ok('a name that points at a private address is refused', (await (async () => { dns['evil.test'] = ['10.1.2.3']; return (await HOOKS.register(st, ppK, { url: 'https://evil.test/h' }, { lookup })).status === 400; })()));
  ok('a name that cannot be found is refused', (await HOOKS.register(st, ppK, { url: 'https://nowhere.test/h' }, { lookup })).status === 400);
  const hp = await HOOKS.register(st, ppK, { url: 'https://pickup.test/gl' }, { lookup });
  const hc = await HOOKS.register(st, ctK, { url: 'https://hooks.swiftpac.test/gl', since: 0 }, { lookup });
  const ho = await HOOKS.register(st, otK, { url: 'https://other.test/gl' }, { lookup });
  ok('registering by name works', hp.status === 201 && hc.status === 201 && ho.status === 201);

  // the first run
  await run();
  const pToPickup = posts.filter(p => p.url === 'https://pickup.test/gl'), pToCt = posts.filter(p => p.url === 'https://hooks.swiftpac.test/gl');
  ok('a new address starts from now: nothing old is pushed to it', pToPickup.length === 0, String(pToPickup.length));
  ok('an address registered with since=0 gets the history', pToCt.length === 1 && pToCt[0].body.messages.map(m => m.seq).join() === '1,2', JSON.stringify(pToCt.map(p => p.body.messages.map(m => m.seq))));
  ok('each post is a signed Waybill Status batch', pToCt[0].body.format === 'waybill-status-batch' && verify(pToCt[0], hc.secret) && pToCt[0].opt.headers['X-GL-Webhook'] === hc.id && pToCt[0].opt.redirect === 'manual');
  ok('a signature made with another secret does not match', !verify(pToCt[0], hp.secret));
  posts.length = 0; await run();
  ok('nothing new: nothing sent', posts.length === 0);

  // new changes reach both SwiftPac addresses, and not the other company
  await api(ct, 'POST', 'manifests', manifest('M1', 10, 3)); mins(1); await run();
  ok('new messages go to both of SwiftPac\'s addresses', posts.filter(p => p.url === 'https://pickup.test/gl').length === 1 && posts.filter(p => p.url === 'https://hooks.swiftpac.test/gl').length === 1);
  ok('in order, numbered after the old ones', posts[0].body.messages.map(m => m.seq).join() === '3,4,5');
  ok('the other company hears nothing of it', !posts.some(p => p.url === 'https://other.test/gl'));
  await api(ot, 'POST', 'manifests', manifest('O1', 1, 1)); posts.length = 0; mins(1); await run();
  ok('and gets its own', posts.length === 1 && posts[0].url === 'https://other.test/gl' && posts[0].body.messages[0].company === 'other');

  // a receiver that is down
  answer['https://pickup.test/gl'] = 500;
  await api(ct, 'POST', 'manifests', manifest('M2', 20, 2)); posts.length = 0; mins(1); await run();
  let row = async (k, id) => ((await HOOKS.list(st, k)).webhooks.find(w => w.id === id));
  let r = await row(ppK, hp.id);
  ok('a failed post keeps its place and notes the error', r.cursor === 5 && r.failures === 1 && /HTTP 500/.test(r.lastError.error), JSON.stringify(r));
  ok('the working address still gets it', (await row(ctK, hc.id)).cursor === 7);
  posts.length = 0; clock += 30e3; await run();
  ok('it is not tried again before a minute', !posts.some(p => p.url === 'https://pickup.test/gl'));
  answer['https://pickup.test/gl'] = 'throw'; mins(1); await run();
  r = await row(ppK, hp.id);
  ok('after a minute it is tried again; a refused connection counts as a failure', r.failures === 2 && /ECONNREFUSED/.test(r.lastError.error));
  answer['https://pickup.test/gl'] = 302; mins(5); await run();
  ok('a redirect is not followed and counts as a failure', (await row(ppK, hp.id)).failures === 3 && /HTTP 302/.test((await row(ppK, hp.id)).lastError.error));
  answer['https://pickup.test/gl'] = 'hang'; mins(30); await run();
  ok('no answer in time counts as a failure', /No answer/.test((await row(ppK, hp.id)).lastError.error));
  answer['https://pickup.test/gl'] = 200; posts.length = 0; mins(60); await run();
  r = await row(ppK, hp.id);
  const caught = posts.filter(p => p.url === 'https://pickup.test/gl').flatMap(p => p.body.messages.map(m => m.seq));
  ok('when it comes back it gets everything it missed, in order', caught.join() === '6,7' && r.cursor === 7 && r.failures === 0 && r.lastOk, caught.join() + ' ' + JSON.stringify(r));

  // a big batch: 100 a post, 5 posts a run
  await api(ct, 'POST', 'manifests', manifest('BIG', 100, 650)); posts.length = 0; mins(1); await run();
  const big = posts.filter(p => p.url === 'https://pickup.test/gl');
  ok('650 messages: posts of 100, at most 5 in one run', big.length === 5 && big.every(p => p.body.messages.length === 100), big.map(p => p.body.messages.length).join());
  posts.length = 0; mins(1); await run();
  const rest = posts.filter(p => p.url === 'https://pickup.test/gl');
  const allSeq = [...big, ...rest].flatMap(p => p.body.messages.map(m => m.seq));
  ok('the rest follow in the next run, none twice, none missing', rest.length === 2 && allSeq.length === 650 && new Set(allSeq).size === 650 && allSeq.every((s, i) => i === 0 || s === allSeq[i - 1] + 1), rest.map(p => p.body.messages.length).join());

  // an address that comes to point somewhere private is not posted to
  dns['pickup.test'] = ['127.0.0.1'];
  await api(ct, 'POST', 'manifests', manifest('M3', 2000, 1)); posts.length = 0; mins(1); await run();
  ok('an address that now points at a private address is not posted to', !posts.some(p => p.url === 'https://pickup.test/gl') && /public address/.test((await row(ppK, hp.id)).lastError.error));
  dns['pickup.test'] = ['203.0.113.20'];

  // a day of failures pauses it
  answer['https://pickup.test/gl'] = 503;
  for (let i = 0; i < 30; i++) { mins(61); await run(); }
  r = await row(ppK, hp.id);
  ok('after a day of failures the address is paused', r.paused === true, JSON.stringify(r));
  posts.length = 0; mins(61); await run();
  ok('a paused address is not tried', !posts.some(p => p.url === 'https://pickup.test/gl'));
  ok('its place is kept for catching up with the status feed', r.cursor < (await api(pp, 'GET', 'status?since=0')).j.messages.length + 1000);

  const before = r.cursor; answer['https://pickup.test/gl'] = 200;
  const again = await HOOKS.register(st, ppK, { url: 'https://pickup.test/gl' }, { lookup });
  const lsA = (await HOOKS.list(st, ppK)).webhooks.filter(w => w.url === 'https://pickup.test/gl');
  ok('registering a paused address again replaces it and carries on from where it stopped', again.status === 201 && lsA.length === 1 && !lsA[0].paused && lsA[0].cursor === before && again.secret !== hp.secret, JSON.stringify(lsA));
  posts.length = 0; mins(1); await run();
  ok('and it catches up', posts.some(p => p.url === 'https://pickup.test/gl' && p.body.messages[0].seq === before + 1 && verify(p, again.secret)));
  for (let i = 0; i < 4; i++) await HOOKS.register(st, ppK, { url: `https://203.0.113.${50 + i}/h` }, { lookup });
  ok('at most 5 addresses a company', (await HOOKS.register(st, ppK, { url: 'https://203.0.113.60/h' }, { lookup })).status === 409);

  // the minute job is quiet when nobody has an address
  ok('the minute job does nothing for companies without addresses', (await run()).every(x => ['swiftpac', 'other'].includes(x.org)));
  // the activity log
  ok('adding and removing addresses is in the activity log', [...mem.keys()].filter(k => k.startsWith('log/') && k.includes('~apiWebhook~')).length >= 2);

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
