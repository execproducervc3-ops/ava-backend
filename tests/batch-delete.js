// Deleting a batch deletes the entries made from it, and nothing else.
// Run: node tests/batch-delete.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'bdel-test';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const draft = n => ({ invoice: { number: 'INV-' + n, lines: [{ description: 'shoes', amount: 50, quantity: 1 }] }, transport: { kind: 'awb', number: 'H' + n } });
const has = async id => !!(await call('get', null, { id })).draft;
const listed = async () => ((await call('list', {})).entries || []).map(e => e.id);

(async () => {
  const b = await call('batchSave', { batch: { name: 'Flight test', houses: [{ key: 'H1' }, { key: 'H2' }, { key: 'H3' }] } });
  ok('batch saved', b.ok && b.id, JSON.stringify(b));
  const e1 = await call('save', { entry: { draft: draft(1), batch: { id: b.id, key: 'H1', name: 'Flight test' } } });
  const e2 = await call('save', { entry: { draft: draft(2), batch: { id: b.id, key: 'H2', name: 'Flight test' } } });
  const other = await call('save', { entry: { draft: draft(9) } });
  // an entry that claims a house in this batch but was moved to another batch is not this batch's to delete
  const moved = await call('save', { entry: { draft: draft(7), batch: { id: 'someotherbatch', key: 'H3' } } });
  await call('batchSave', { batch: { ...b.batch, houses: [{ key: 'H1', entryId: e1.id }, { key: 'H2', entryId: e2.id }, { key: 'H3', entryId: moved.id }] } });
  ok('entries listed before delete', (await listed()).filter(x => [e1.id, e2.id, other.id].includes(x)).length === 3, JSON.stringify(await listed()));

  const d = await call('batchDelete', { id: b.id });
  ok('delete reports 2 entries', d.ok && d.entries === 2, JSON.stringify(d));
  ok('batch gone', !(await call('batchGet', null, { id: b.id })).houses);
  ok('first entry deleted', !(await has(e1.id)));
  ok('second entry deleted', !(await has(e2.id)));
  ok("batch's entries gone from the Entries list", !(await listed()).some(x => x === e1.id || x === e2.id), JSON.stringify(await listed()));
  ok('unrelated entry kept', await has(other.id) && (await listed()).includes(other.id));
  ok("entry belonging to another batch kept", await has(moved.id));
  const d2 = await call('batchDelete', { id: 'nosuchbatch' });
  ok('deleting a missing batch is harmless', d2.ok && d2.entries === 0, JSON.stringify(d2));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
