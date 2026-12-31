// Entry API connection keys through the real Green Lane handler: make, list, withdraw, who may, and identifying a caller by key.
// Run: node tests/apikeys.js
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
const A = require('../netlify/functions/greenlane-auth.js');
const KEYS = require('../netlify/functions/greenlane-apikeys.js');
const st = gl.store(require('@netlify/blobs').getStore);
const call = async (action, body, q = {}, headers = { 'x-gl-pass': 'owner-test' }) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers, body: body ? JSON.stringify(body) : null }); return { code: r.statusCode, j: JSON.parse(r.body) }; };

(async () => {
  // two companies, each with an admin and a broker
  for (const id of ['swiftpac', 'other']) await st.set('auth/org/' + id, { id, name: id, plan: 'enterprise', active: true });
  const mk = async (email, org, role) => { await st.set('auth/user/' + email, { email, org, role, name: email, active: true, tokenVersion: 0, sid: null }); return { 'x-gl-session': A.makeToken({ email, org, role, name: email, tokenVersion: 0, sid: null }) }; };
  const spAdmin = await mk('admin@sp.test', 'swiftpac', 'admin'), spBroker = await mk('broker@sp.test', 'swiftpac', 'broker'), otherAdmin = await mk('admin@other.test', 'other', 'admin');

  const c1 = await call('adminApiKeyCreate', { org: 'swiftpac', label: 'Cargotrack', scopes: ['send', 'read'] });
  ok('owner makes a key for a company', c1.code === 200 && c1.j.key && c1.j.key.startsWith('gl_live_') && c1.j.shown === 'once', JSON.stringify(c1.j));
  ok('the key is long and random', c1.j.key.length >= 40);
  const raw = c1.j.key;
  ok('the store never holds the key itself', ![...mem.values()].some(v => String(v).includes(raw)));
  const l1 = await call('adminApiKeys', null, { org: 'swiftpac' });
  ok('the list shows the key by name and its start only', l1.code === 200 && l1.j.keys.length === 1 && l1.j.keys[0].label === 'Cargotrack' && !JSON.stringify(l1.j).includes(raw) && raw.startsWith(l1.j.keys[0].prefix), JSON.stringify(l1.j));
  ok('the list never shows the hash', !JSON.stringify(l1.j).includes('hash'));

  // identifying a caller by key
  const id1 = await KEYS.identifyKey({ headers: { Authorization: 'Bearer ' + raw } }, st);
  ok('a Bearer key identifies the company and what it may do', id1 && id1.org === 'swiftpac' && id1.scopes.join() === 'send,read', JSON.stringify(id1));
  const id2 = await KEYS.identifyKey({ headers: { 'x-gl-key': raw } }, st);
  const pk = await call('adminApiKeyCreate', { org: 'swiftpac', label: 'Pickup Pal', scopes: ['read', 'collect'] });
  ok('a pickup counter key can read and mark collected, not send', pk.code === 200 && pk.j.scopes.join() === 'read,collect', JSON.stringify(pk.j));
  await call('adminApiKeyRevoke', { org: 'swiftpac', id: pk.j.id });
  ok('the X-GL-Key header works too', id2 && id2.org === 'swiftpac');
  ok('a wrong key is nobody', (await KEYS.identifyKey({ headers: { authorization: 'Bearer gl_live_' + 'x'.repeat(32) } }, st)) === null);
  ok('no key is nobody', (await KEYS.identifyKey({ headers: {} }, st)) === null);
  ok('a key in another format is ignored', (await KEYS.identifyKey({ headers: { authorization: 'Bearer ' + raw.slice(8) } }, st)) === null);

  // a key doesn't sign anyone in to the entry pages
  const asSession = await call('adminMonitor', null, {}, { authorization: 'Bearer ' + raw });
  ok('a key cannot reach the entry pages or the Monitor', asSession.code === 401 || asSession.code === 403, String(asSession.code));

  // company admins: their own company only
  const c2 = await call('adminApiKeyCreate', { label: 'Our warehouse', scopes: 'read' }, {}, spAdmin);
  ok('a company admin makes a key for their own company', c2.code === 200 && c2.j.org === 'swiftpac' && c2.j.scopes.join() === 'read', JSON.stringify(c2.j));
  const c3 = await call('adminApiKeyCreate', { org: 'other', label: 'Sneaky', scopes: 'send' }, {}, spAdmin);
  ok('a company admin cannot make a key for another company', c3.code === 403, JSON.stringify(c3.j));
  const l3 = await call('adminApiKeys', null, { org: 'swiftpac' }, otherAdmin);
  ok('another company admin cannot list them', l3.code === 403, JSON.stringify(l3.j));
  const c4 = await call('adminApiKeyCreate', { label: 'x', scopes: 'send' }, {}, spBroker);
  ok('a broker cannot make keys', c4.code === 403, JSON.stringify(c4.j));
  const r4 = await call('adminApiKeyRevoke', { org: 'swiftpac', id: c1.j.id }, {}, otherAdmin);
  ok('another company cannot withdraw them', r4.code === 403 && !!(await KEYS.identifyKey({ headers: { authorization: 'Bearer ' + raw } }, st)));

  // checks on what's asked
  ok('a key needs a name', (await call('adminApiKeyCreate', { org: 'swiftpac', label: '  ', scopes: 'send' })).code === 400);
  ok('a key needs at least one permission', (await call('adminApiKeyCreate', { org: 'swiftpac', label: 'a', scopes: [] })).code === 400);
  ok('unknown permissions are refused', (await call('adminApiKeyCreate', { org: 'swiftpac', label: 'a', scopes: ['send', 'admin'] })).code === 400);
  ok('no keys for a company that does not exist', (await call('adminApiKeyCreate', { org: 'nobody', label: 'a', scopes: 'send' })).code === 404);
  for (let i = 0; i < 8; i++) await call('adminApiKeyCreate', { org: 'swiftpac', label: 'k' + i, scopes: 'read' });
  const over = await call('adminApiKeyCreate', { org: 'swiftpac', label: 'one too many', scopes: 'read' });
  ok('at most 10 keys a company', over.code === 400 && /up to 10/.test(over.j.error), JSON.stringify(over.j));

  // withdrawing
  const r1 = await call('adminApiKeyRevoke', { org: 'swiftpac', id: c1.j.id });
  ok('withdrawing a key', r1.code === 200);
  ok('a withdrawn key stops working at once', (await KEYS.identifyKey({ headers: { authorization: 'Bearer ' + raw } }, st)) === null);
  ok('and is gone from the list', !(await call('adminApiKeys', null, { org: 'swiftpac' })).j.keys.some(k => k.id === c1.j.id));
  ok('withdrawing it twice says so', (await call('adminApiKeyRevoke', { org: 'swiftpac', id: c1.j.id })).code === 404);

  // a switched-off company's keys stop working
  const k5 = (await call('adminApiKeyCreate', { org: 'other', label: 'Theirs', scopes: 'send' })).j.key;
  ok('another company key works while it is active', (await KEYS.identifyKey({ headers: { authorization: 'Bearer ' + k5 } }, st)).org === 'other');
  await call('adminOrgUpdate', { id: 'other', active: false });
  ok('a suspended company key stops working', (await KEYS.identifyKey({ headers: { authorization: 'Bearer ' + k5 } }, st)) === null);

  // two keys made at the same moment both land in the list
  await st.set('auth/org/race', { id: 'race', name: 'race', plan: 'enterprise', active: true });
  const both = await Promise.all([call('adminApiKeyCreate', { org: 'race', label: 'A', scopes: 'send' }), call('adminApiKeyCreate', { org: 'race', label: 'B', scopes: 'read' })]);
  const lr = await call('adminApiKeys', null, { org: 'race' });
  ok('two keys made at once are both kept', both.every(x => x.code === 200) && lr.j.keys.length === 2, JSON.stringify(lr.j));

  // the activity log records it
  const logs = [...mem.keys()].filter(k => k.startsWith('log/') && k.includes('~admin~'));
  ok('making and withdrawing keys is in the activity log', logs.length >= 3, String(logs.length));

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
