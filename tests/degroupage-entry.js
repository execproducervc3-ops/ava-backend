// Degroupage safety: splitting a consolidated manifest into house entries must never make two entries for one
// waybill. If a second tab / a double-submit creates a fresh entry for a house that already has one, the server
// adopts the existing entry instead of spawning a duplicate (which would orphan work and confuse the batch).
// Batches are enterprise; enterprise isn't credit-based, so this is about entries, not charges. Run: node tests/degroupage-entry.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'degroupage-entry-test';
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
const draft = n => ({ invoice: { number: n, lines: [{ description: 'x', hs: '1000', qty: 1, value: 10 }] } });

(async () => {
  const O = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, O, { name: 'Consolidator', plan: 'enterprise' });
  const u = await A.createUser(st, O, { org: 'consolidator', email: 'c@c.test', name: 'c', role: 'admin' });
  let t = (await call('signin', { email: 'c@c.test', password: u.tempPassword }, {}, {})).token;
  await call('password', { old: u.tempPassword, new: 'pw-consol-1!' }, {}, { 'x-gl-session': t });
  t = (await call('signin', { email: 'c@c.test', password: 'pw-consol-1!' }, {}, {})).token;
  const H = { 'x-gl-session': t };

  const bs = await call('batchSave', { batch: { name: 'CONSOL', houses: ['H1', 'H2'].map(k => ({ key: k, bol_reference: k, consignee: 'C' + k })) } }, {}, H);
  const bid = bs.id; ok('batch saved', !!bid, JSON.stringify(bs));
  const houseEntry = async k => (await call('batchGet', null, { id: bid }, H)).houses.find(h => h.key === k).entryId;
  const entryCount = async () => { const r = await call('list', null, {}, H); return r.total != null ? r.total : (r.entries || []).length; };

  // first start of H1 creates its entry
  const r1 = await call('save', { entry: { draft: draft('INV-A'), batch: { id: bid, key: 'H1' } } }, {}, H);
  ok('first save creates the entry', r1.ok && r1.id, JSON.stringify(r1));
  ok('the house now points at it', await houseEntry('H1') === r1.id);

  // a second tab submits ANOTHER fresh entry for the same house (no id) -> adopts the existing one, no duplicate
  const r2 = await call('save', { entry: { draft: draft('INV-A-again'), batch: { id: bid, key: 'H1' } } }, {}, H);
  ok('second fresh save adopts the same entry id', r2.id === r1.id, JSON.stringify({ r1: r1.id, r2: r2.id }));
  ok('the house still points at the one entry', await houseEntry('H1') === r1.id);

  // no orphan: still just one entry in the account
  ok('exactly one entry exists (no orphan)', await entryCount() === 1, String(await entryCount()));

  // a normal save of an existing entry (id supplied) still updates in place
  const r3 = await call('save', { entry: { id: r1.id, draft: draft('INV-A-edited'), batch: { id: bid, key: 'H1' } } }, {}, H);
  ok('editing the existing entry stays the same entry', r3.id === r1.id && await entryCount() === 1);

  // a different house gets its own, separate entry
  const r4 = await call('save', { entry: { draft: draft('INV-B'), batch: { id: bid, key: 'H2' } } }, {}, H);
  ok('a different house gets its own entry', r4.id && r4.id !== r1.id && await houseEntry('H2') === r4.id);

  // after deleting the entry, the house is free to start a genuinely new one
  await call('deleteEntry', { id: r1.id }, {}, H);
  ok('deleting clears the house', !(await houseEntry('H1')));
  const r5 = await call('save', { entry: { draft: draft('INV-A-new'), batch: { id: bid, key: 'H1' } } }, {}, H);
  ok('after delete a fresh entry is created (not the dead id)', r5.id && r5.id !== r1.id, JSON.stringify(r5));

  // ---- audit: a second tab "creating" the house's entry must not overwrite it while another tab has it OPEN for work
  await call('entryOpen', { entryId: r5.id, opid: 'tab-1' }, {}, H);
  await call('save', { opid: 'tab-1', entry: { id: r5.id, draft: draft('INV-TAB1-WORK'), batch: { id: bid, key: 'H1' } } }, {}, H);
  const tab2 = await call('save', { opid: 'tab-2', entry: { draft: draft('INV-TAB2-NEW'), batch: { id: bid, key: 'H1' } } }, {}, H);
  ok('a fresh save that would adopt an entry open elsewhere is refused', tab2.status === 409 && tab2.busy, JSON.stringify(tab2));
  ok('the open entry keeps tab 1\'s work', (await call('get', null, { id: r5.id }, H)).draft.invoice.number === 'INV-TAB1-WORK');
  await call('entryRelease', { entryId: r5.id, opid: 'tab-1' }, {}, H);
  const tab2b = await call('save', { opid: 'tab-2', entry: { draft: draft('INV-TAB2-AFTER'), batch: { id: bid, key: 'H1' } } }, {}, H);
  ok('once nobody has it open, the fresh save adopts it as before', tab2b.ok && tab2b.id === r5.id, JSON.stringify(tab2b));

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
