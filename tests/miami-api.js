// The Miami register through the real Green Lane API handler: receive, search, book, and plan gating.
// Run: node tests/miami-api.js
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
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: body ? JSON.stringify(body) : null }); return { code: r.statusCode, j: JSON.parse(r.body) }; };

(async () => {
  const rs = await call('miamiRulesSet', { rules: { prefix: 'TEST', next: 100, airMaxKg: 30 } });
  ok('rules saved through the API', rs.code === 200 && rs.j.rules.prefix === 'TEST', JSON.stringify(rs.j));
  const pre = await call('miamiPrealert', { suite: 'SPX 1', tracking: 'TRK-0001', lines: [{ desc: 'Shoes', qty: 1, value: 40 }] });
  ok('pre-alert through the API', pre.code === 200 && pre.j.prealert, JSON.stringify(pre.j));
  const r1 = await call('miamiReceive', { tracking: 'TRK-0001', suite: 'SPX 1', name: 'John Smith', kg: 1 });
  ok('receive through the API, matched', r1.code === 200 && r1.j.pkg.prealertId, JSON.stringify(r1.j));
  const bad = await handler({ httpMethod: 'POST', queryStringParameters: { action: 'miamiReceive' }, headers: { 'x-gl-pass': 'owner-test' }, body: '{not json' });
  ok('a broken request body is refused cleanly', bad.statusCode === 400);
  const s = await call('miamiSearch', null, { q: 'smith' });
  ok('search through the API', s.code === 200 && s.j.rows.length === 1);
  const g = await call('miamiGet', null, { id: r1.j.pkg.label });
  ok('open by scanned label', g.code === 200 && g.j.pkg.id === r1.j.pkg.id);
  const bk = await call('miamiBook', { ids: [r1.j.pkg.id], mode: 'air', master: '999-12345675', voyage: 'T1' });
  ok('book through the API', bk.code === 200 && bk.j.houses[0].bol_reference === 'TEST00100', JSON.stringify(bk.j).slice(0, 200));
  const sv = await call('batchSave', { batch: { name: 'T1', houses: bk.j.houses } });
  ok('the booked waybills save as a batch', sv.code === 200 && sv.j.id);
  const ln = await call('miamiLinked', { batchId: sv.j.id, ids: [r1.j.pkg.id], bookingId: bk.j.bookingId });
  ok('linked back to the batch', ln.code === 200 && ln.j.linked === 1);
  const bg = await call('batchGet', null, { id: sv.j.id });
  ok('the batch holds the house waybill and its declared value', bg.code === 200 && bg.j.houses[0].value === 40 && bg.j.houses[0].miami.id === r1.j.pkg.id);
  const bv = await call('miamiBooking', null, { id: bk.j.bookingId });
  ok("the booking's manifest is read from the broker's batch", bv.code === 200 && bv.j.booking.from === 'batch' && bv.j.booking.houses.length === 1, JSON.stringify(bv.j).slice(0, 200));
  const bl = await call('miamiBookings');
  ok('bookings list through the API', bl.code === 200 && bl.j.rows[0].bt === sv.j.id);
  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
