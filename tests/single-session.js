// One live session per account: each sign-in invalidates the previous token (newest wins), the booted session is
// told it signed in elsewhere (not a silent failure), and deactivate / password-reset still end every session.
// Applies to every plan. The owner (admin password) path is unaffected. Run: node tests/single-session.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'single-session-test';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map(), etags = new Map();
let hook = null;   // test hook: runs once just before the next write to a given key (to inject a racing write)
const fakeStore = () => ({
  get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null,
  getWithMetadata: async k => mem.has(k) ? { data: JSON.parse(mem.get(k)), etag: etags.get(k) || 'e0' } : null,
  setJSON: async (k, v, opt) => {
    if (hook && hook.key === k) { const f = hook.fn; hook = null; await f(); }
    if (opt && opt.onlyIfNew && mem.has(k)) return { modified: false };
    if (opt && opt.onlyIfMatch && (etags.get(k) || 'e0') !== opt.onlyIfMatch) return { modified: false };
    mem.set(k, JSON.stringify(v)); etags.set(k, 'e' + ((parseInt((etags.get(k) || 'e0').slice(1), 10)) + 1)); return { modified: true };
  },
  delete: async k => { mem.delete(k); etags.delete(k); },
  list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }),
});
const rawSet = (k, v) => { mem.set(k, JSON.stringify(v)); etags.set(k, 'e' + ((parseInt((etags.get(k) || 'e0').slice(1), 10)) + 1)); };
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js');
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}, h = {}) => { const r = await handler({ httpMethod: body === null ? 'GET' : 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const st = gl.store(fakeStore);
const sess = t => ({ 'x-gl-session': t });
const signin = async (email, password) => (await call('signin', { email, password }, {}, {})).token;

async function makeUser(org, email, role) {
  const u = await A.createUser(st, { email: 'owner', org: 'main', role: 'owner' }, { org, email, name: email.split('@')[0], role });
  const t = await signin(email, u.tempPassword);
  await call('password', { old: u.tempPassword, new: 'pw-' + email.replace(/\W/g, '') + '-1' }, {}, sess(t));
  return 'pw-' + email.replace(/\W/g, '') + '-1';
}

(async () => {
  const O = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, O, { name: 'Solo Broker', plan: 'per-entry' });
  await A.createOrg(st, O, { name: 'Big Forwarder', plan: 'enterprise' });
  const soloPw = await makeUser('solo-broker', 'solo@s.test', 'admin');       // single-entry account
  const entPw = await makeUser('big-forwarder', 'ent@b.test', 'broker');      // enterprise account

  // ---- two logins to the same account: newest wins, the older is booted
  const t1 = await signin('solo@s.test', soloPw);
  ok('first login works', (await call('login', null, {}, sess(t1))).status === 200);
  const t2 = await signin('solo@s.test', soloPw);
  ok('second login works', (await call('login', null, {}, sess(t2))).status === 200);
  const booted = await call('login', null, {}, sess(t1));
  ok('first session is booted after the second login', booted.status === 401, JSON.stringify(booted));
  ok('booted session is told it signed in elsewhere', booted.ended === 'elsewhere' && /another device/i.test(booted.error || ''), JSON.stringify(booted));
  ok('newest session still works', (await call('login', null, {}, sess(t2))).status === 200);

  // a third login boots the second
  const t3 = await signin('solo@s.test', soloPw);
  ok('third login boots the second', (await call('login', null, {}, sess(t2))).status === 401);
  ok('third session works', (await call('login', null, {}, sess(t3))).status === 200);

  // ---- same rule on an enterprise account
  const e1 = await signin('ent@b.test', entPw), e2 = await signin('ent@b.test', entPw);
  ok('enterprise: older session booted too', (await call('login', null, {}, sess(e1))).status === 401 && (await call('login', null, {}, sess(e2))).status === 200);

  // ---- the two accounts don't interfere with each other
  ok('a different account keeps its own live session', (await call('login', null, {}, sess(t3))).status === 200 && (await call('login', null, {}, sess(e2))).status === 200);

  // ---- the owner (admin password) path is unaffected by session rules
  ok('owner via admin password always works', (await call('login', null, {}, { 'x-gl-pass': 'owner-test' })).status === 200);

  // ---- deactivate / reset still end sessions, and that reads as "sign in again", not "elsewhere"
  await A.updateUser(st, O, { email: 'solo@s.test', active: false });
  const off = await call('login', null, {}, sess(t3));
  ok('deactivating the user ends the live session', off.status === 401 && off.ended !== 'elsewhere', JSON.stringify(off));
  await A.updateUser(st, O, { email: 'solo@s.test', active: true, resetPassword: true });
  ok('reset also ends sessions', (await call('login', null, {}, sess(t3))).status === 401);

  // ---- audit: writes to the user record must not clobber each other (read → slow bcrypt → write races)
  const racePw = await makeUser('big-forwarder', 'race@b.test', 'broker');
  // (1) an admin switches the person off while their sign-in is mid-flight → the sign-in must NOT switch them back on
  hook = { key: 'auth/user/race@b.test', fn: async () => { const u = JSON.parse(mem.get('auth/user/race@b.test')); u.active = false; u.tokenVersion = (u.tokenVersion || 0) + 1; rawSet('auth/user/race@b.test', u); } };
  const raced = await call('signin', { email: 'race@b.test', password: racePw }, {}, {});
  const afterRace = JSON.parse(mem.get('auth/user/race@b.test'));
  ok('a sign-in racing a switch-off does not switch the person back on', afterRace.active === false, JSON.stringify({ active: afterRace.active }));
  ok('and that sign-in gets no working session', !raced.token || (await call('login', null, {}, sess(raced.token))).status === 401, JSON.stringify(raced));
  await A.updateUser(st, O, { email: 'race@b.test', active: true });
  // (2) an admin edit racing a fresh sign-in must not resurrect the older session id (which would boot the newest one)
  const live = await signin('race@b.test', racePw);
  const sidNow = JSON.parse(mem.get('auth/user/race@b.test')).sid;
  hook = { key: 'auth/user/race@b.test', fn: async () => { const u = JSON.parse(mem.get('auth/user/race@b.test')); u.sid = 'newer-sign-in'; rawSet('auth/user/race@b.test', u); } };
  await A.updateUser(st, O, { email: 'race@b.test', role: 'admin' });
  const afterEdit = JSON.parse(mem.get('auth/user/race@b.test'));
  ok('an admin edit keeps the newest session id', afterEdit.sid === 'newer-sign-in' && afterEdit.sid !== sidNow, JSON.stringify({ sid: afterEdit.sid }));
  ok('and the admin edit still applied', afterEdit.role === 'admin');
  // (3) a password change racing a sign-in keeps the newer session too
  const tk = await signin('race@b.test', racePw);
  hook = { key: 'auth/user/race@b.test', fn: async () => { const u = JSON.parse(mem.get('auth/user/race@b.test')); u.sid = 'even-newer'; rawSet('auth/user/race@b.test', u); } };
  const cp = await call('password', { old: racePw, new: 'pw-race-changed-1' }, {}, sess(tk));
  const afterPw = JSON.parse(mem.get('auth/user/race@b.test'));
  ok('a password change keeps the newest session id', cp.ok && afterPw.sid === 'even-newer', JSON.stringify({ cp, sid: afterPw.sid }));
  void live;

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
