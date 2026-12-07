// Entry-open lock: an entry can be open for work in only one place at a time — any tab, device or broker. Keyed by a
// per-open id, so even two tabs of the SAME account collide (that's the case single-session can't catch). Short TTL +
// heartbeat frees it on close/crash; a busy entry can be taken over. Run: node tests/entry-lock.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'entry-lock-test';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map(), etags = new Map();
const fakeStore = () => ({
  get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null,
  getWithMetadata: async k => mem.has(k) ? { data: JSON.parse(mem.get(k)), etag: etags.get(k) || 'e0' } : null,
  setJSON: async (k, v, opt) => {
    if (opt && opt.onlyIfNew && mem.has(k)) return { modified: false };
    if (opt && opt.onlyIfMatch && (etags.get(k) || 'e0') !== opt.onlyIfMatch) return { modified: false };
    mem.set(k, JSON.stringify(v)); etags.set(k, 'e' + ((parseInt((etags.get(k) || 'e0').slice(1), 10)) + 1)); return { modified: true };
  },
  delete: async k => { mem.delete(k); etags.delete(k); },
  list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }),
});
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js');
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}, h = {}) => { const r = await handler({ httpMethod: body === null ? 'GET' : 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const st = gl.store(fakeStore);
const lockKey = (id) => `entrylock/acme/${id}`;

(async () => {
  const O = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, O, { name: 'Acme', plan: 'per-entry' });
  const u = await A.createUser(st, O, { org: 'acme', email: 'a@acme.test', name: 'a', role: 'admin' });
  let t = (await call('signin', { email: 'a@acme.test', password: u.tempPassword }, {}, {})).token;
  await call('password', { old: u.tempPassword, new: 'pw-acme-1!' }, {}, { 'x-gl-session': t });
  t = (await call('signin', { email: 'a@acme.test', password: 'pw-acme-1!' }, {}, {})).token;
  const H = { 'x-gl-session': t };
  // a second broker in the same company
  const u2 = await A.createUser(st, O, { org: 'acme', email: 'b@acme.test', name: 'b', role: 'admin' });
  let t2 = (await call('signin', { email: 'b@acme.test', password: u2.tempPassword }, {}, {})).token;
  await call('password', { old: u2.tempPassword, new: 'pw-acme-2!' }, {}, { 'x-gl-session': t2 });
  t2 = (await call('signin', { email: 'b@acme.test', password: 'pw-acme-2!' }, {}, {})).token;
  const H2 = { 'x-gl-session': t2 };

  const E = 'entry123';
  // ---- first open wins
  ok('first open succeeds', (await call('entryOpen', { entryId: E, opid: 'op-A' }, {}, H)).ok === true);
  // ---- SAME broker, different tab (same email, different opid) is blocked — the case single-session can't catch
  const second = await call('entryOpen', { entryId: E, opid: 'op-B' }, {}, H);
  ok('same account second tab is blocked', second.busy === true && !second.ok, JSON.stringify(second));
  ok('block names who holds it', second.by === 'a@acme.test', JSON.stringify(second));
  // ---- another broker is blocked too
  const other = await call('entryOpen', { entryId: E, opid: 'op-C' }, {}, H2);
  ok('another broker is blocked', other.busy === true, JSON.stringify(other));
  // ---- the holder re-opening with the same opid is fine (refresh, not a block)
  ok('same opid re-open is allowed', (await call('entryOpen', { entryId: E, opid: 'op-A' }, {}, H)).ok === true);

  // ---- heartbeat: holder keeps it; a non-holder ping reports lost
  ok('holder ping keeps the lock', (await call('entryPing', { entryId: E, opid: 'op-A' }, {}, H)).ok === true);
  ok('non-holder ping is told it lost', (await call('entryPing', { entryId: E, opid: 'op-B' }, {}, H)).lost === true);

  // ---- takeover: another tab forces it, and the old holder learns it on next heartbeat
  ok('takeover succeeds', (await call('entryTakeover', { entryId: E, opid: 'op-B' }, {}, H)).ok === true);
  ok('old holder now loses on heartbeat', (await call('entryPing', { entryId: E, opid: 'op-A' }, {}, H)).lost === true);
  ok('new holder pings fine', (await call('entryPing', { entryId: E, opid: 'op-B' }, {}, H)).ok === true);

  // ---- release frees it
  await call('entryRelease', { entryId: E, opid: 'op-B' }, {}, H);
  ok('after release, a fresh open succeeds', (await call('entryOpen', { entryId: E, opid: 'op-D' }, {}, H2)).ok === true);

  // ---- a stale lock frees automatically (age it past the TTL)
  const E2 = 'entry456';
  await call('entryOpen', { entryId: E2, opid: 'op-X' }, {}, H);
  mem.set(lockKey(E2), JSON.stringify({ opid: 'op-X', by: 'a@acme.test', at: new Date(Date.now() - 3 * 60000).toISOString() }));
  ok('a stale lock lets a new open through (no takeover needed)', (await call('entryOpen', { entryId: E2, opid: 'op-Y' }, {}, H2)).ok === true);

  // ---- different entries are independent
  ok('a different entry opens freely while E is held', (await call('entryOpen', { entryId: 'entry789', opid: 'op-Z' }, {}, H)).ok === true);

  // ---- deleting an entry clears its lock
  const r = await call('save', { entry: { draft: { invoice: { number: 'INV-1', lines: [] } } } }, {}, H);
  await call('entryOpen', { entryId: r.id, opid: 'op-K' }, {}, H);
  ok('entry has an open-lock before delete', mem.has(lockKey(r.id)));
  await call('deleteEntry', { id: r.id }, {}, H);
  ok('delete clears the open-lock', !mem.has(lockKey(r.id)));

  // ---- concurrency: ten simultaneous opens (different opids) on one entry -> exactly one wins
  const E3 = 'race-entry';
  const many = await Promise.all(Array.from({ length: 10 }, (_, i) => call('entryOpen', { entryId: E3, opid: 'r' + i }, {}, H)));
  ok('ten simultaneous opens: exactly one wins', many.filter(x => x.ok).length === 1 && many.filter(x => x.busy).length === 9, JSON.stringify(many.map(x => x.ok ? 'ok' : 'busy')));

  // ---- save is refused from a session that doesn't hold the lock (defense in depth, even if the client misses it)
  const se = await call('save', { entry: { draft: { invoice: { number: 'INV-S', lines: [] } } } }, {}, H);
  await call('entryOpen', { entryId: se.id, opid: 'hold-1' }, {}, H);
  const blocked = await call('save', { opid: 'someone-else', entry: { id: se.id, draft: { invoice: { number: 'INV-S2', lines: [] } } } }, {}, H2);
  ok('save from a non-holder is refused (409)', blocked.status === 409 && blocked.busy, JSON.stringify(blocked));
  const okSave = await call('save', { opid: 'hold-1', entry: { id: se.id, draft: { invoice: { number: 'INV-S3', lines: [] } } } }, {}, H);
  ok('save from the holder is allowed', okSave.ok === true, JSON.stringify(okSave));
  // a save with NO open-id (a background batch-grid edit) is not blocked by this lock, even while held
  ok('save without an open-id is allowed (batch-grid edits)', (await call('save', { entry: { id: se.id, draft: { invoice: { number: 'INV-S3b', lines: [] } } } }, {}, H2)).ok === true);
  await call('entryRelease', { entryId: se.id, opid: 'hold-1' }, {}, H);
  ok('save with no lock held is allowed', (await call('save', { entry: { id: se.id, draft: { invoice: { number: 'INV-S4', lines: [] } } } }, {}, H)).ok === true);

  // ---- audit: a taker that RELEASES must not let the old tab silently re-take the entry and overwrite the taker's work
  const tr = await call('save', { entry: { draft: { invoice: { number: 'INV-T', lines: [] } } } }, {}, H);
  await call('entryOpen', { entryId: tr.id, opid: 'old-tab' }, {}, H);
  await call('entryTakeover', { entryId: tr.id, opid: 'taker' }, {}, H2);
  await call('save', { opid: 'taker', entry: { id: tr.id, draft: { invoice: { number: 'INV-TAKER', lines: [] } } } }, {}, H2);
  await call('entryRelease', { entryId: tr.id, opid: 'taker' }, {}, H2);   // taker finishes and leaves (between the old tab's heartbeats)
  ok('old tab learns it lost the entry even after the taker released', (await call('entryPing', { entryId: tr.id, opid: 'old-tab' }, {}, H)).lost === true);
  const stale = await call('save', { opid: 'old-tab', entry: { id: tr.id, draft: { invoice: { number: 'INV-OLD', lines: [] } } } }, {}, H);
  ok('old tab cannot overwrite the taker\'s saved work', stale.status === 409, JSON.stringify(stale));
  const kept = await call('get', null, { id: tr.id }, H);
  ok('the taker\'s version is what\'s kept', kept.draft && kept.draft.invoice.number === 'INV-TAKER', JSON.stringify(kept.draft && kept.draft.invoice));
  ok('a released entry can still be opened fresh by anyone', (await call('entryOpen', { entryId: tr.id, opid: 'fresh' }, {}, H)).ok === true);

  // ---- audit: a lost/erroring heartbeat must not falsely report "lost" when the lock was simply never written (fail-open open)
  ok('ping on a never-written lock re-takes it instead of saying lost', (await call('entryPing', { entryId: 'never-opened', opid: 'p1' }, {}, H)).ok === true);

  // ---- bad requests
  ok('missing opid is rejected', (await call('entryOpen', { entryId: E }, {}, H)).status === 400);

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
