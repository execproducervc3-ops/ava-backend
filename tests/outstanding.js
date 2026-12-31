// Filing: each house waybill's stage, batches that open and close by themselves, the Outstanding list across every
// shipment, and unclaimed / handed-over marks that only the server sets. Through the real handler.
// Run: node tests/outstanding.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'test-secret';
const path = require('path');
const OUT = require('../netlify/functions/greenlane-outstanding.js');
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
  // stages
  ok('no entry yet: needs invoice, open', OUT.stage({}).key === 'waiting' && !OUT.stage({}).closed);
  ok('entry started: open', OUT.stage({ entryId: 'e1', status: 'draft' }).key === 'started');
  ok('entry ready but not lodged: open', OUT.stage({ entryId: 'e1', status: 'ready' }).closed === false);
  ok('entry lodged: closed', OUT.stage({ entryId: 'e1', status: 'downloaded' }).closed);
  ok('Customs query: open', OUT.stage({ entryId: 'e1', status: 'query' }).closed === false);
  ok('re-lodged: closed', OUT.stage({ entryId: 'e1', status: 'relodged' }).closed);
  ok('Bill of Sight paid, not collected: open', OUT.stage({ lane: 'noentry', ne: { paid: true } }).closed === false);
  ok('Bill of Sight paid and collected: closed', OUT.stage({ lane: 'noentry', ne: { paid: true, collected: true } }).closed);
  ok('marked unclaimed: closed', OUT.stage({ closed: { how: 'unclaimed' } }).closed);
  ok('an empty batch is not closed', OUT.batchState({ houses: [] }).closed === false);

  // two shipments through the API
  const H = (n, extra = {}) => ({ key: 'H' + n, bol_reference: 'SPXT' + n, master_bol: '999-1', consignee: 'CUSTOMER ' + n, status: 'waiting', ...extra });
  const a = await call('batchSave', { batch: { name: 'SPX 501', houses: [H(1, { entryId: 'e1', status: 'downloaded' }), H(2), H(3, { entryId: 'e3', status: 'ready' })] } });
  const b = await call('batchSave', { batch: { name: 'SPX 502', houses: [H(4, { entryId: 'e4', status: 'downloaded' })] } });
  ok('batches saved', a.code === 200 && b.code === 200);
  // age the first batch: arrived 40 days ago
  const k = [...mem.keys()].find(x => x.endsWith('batches/' + a.j.id)); const raw = JSON.parse(mem.get(k)); raw.created = new Date(Date.now() - 40 * 86400000).toISOString(); mem.set(k, JSON.stringify(raw));
  const L = await call('batchList', {});
  const la = L.j.batches.find(x => x.id === a.j.id), lb = L.j.batches.find(x => x.id === b.j.id);
  ok('batch list: SPX 501 open with 2 outstanding', la && la.open === 2 && la.closed === false, JSON.stringify(la));
  ok('batch list: SPX 502 closed', lb && lb.open === 0 && lb.closed === true);
  ok('batch list keeps its existing fields', la && la.houses === 3 && la.ready === 2 && la.started === 2);
  const o = await call('outstanding');
  ok('outstanding lists the 2 open waybills across batches', o.code === 200 && o.j.total === 2 && o.j.rows.every(r => r.batchId === a.j.id));
  ok('age and bucket from the arrival', o.j.rows[0].days === 40 && o.j.rows[0].bucket === '30-59' && o.j.buckets['30-59'] === 2);
  ok('each says why it is stuck', o.j.rows.find(r => r.bol === 'SPXT2').reason === 'No invoice from the customer' && o.j.rows.find(r => r.bol === 'SPXT3').stage === 'ready');

  // unclaimed
  const u = await call('houseClose', { batchId: a.j.id, key: 'H2', how: 'unclaimed', note: 'No answer after 3 reminders' });
  ok('mark SPXT2 unclaimed', u.code === 200 && u.j.house.closed.how === 'unclaimed' && u.j.house.closed.cleared === false && u.j.state.open === 1);
  ok("can't mark a lodged waybill unclaimed", (await call('houseClose', { batchId: a.j.id, key: 'H1', how: 'unclaimed' })).code === 409);
  ok('a bad mark is refused', (await call('houseClose', { batchId: a.j.id, key: 'H3', how: 'lost' })).code === 400);
  // a page holding the old copy saves the batch: the mark must survive, and the page can't add one either
  const stale = await call('batchSave', { batch: { id: a.j.id, name: 'SPX 501', houses: [H(1, { entryId: 'e1', status: 'downloaded' }), H(2), H(3, { entryId: 'e3', status: 'ready', closed: { how: 'handed' } })] } });
  const g = await call('batchGet', null, { id: a.j.id });
  ok("a stale page copy can't clear the unclaimed mark", stale.code === 200 && g.j.houses.find(h => h.key === 'H2').closed && g.j.houses.find(h => h.key === 'H2').closed.how === 'unclaimed');
  ok("a page copy can't add a mark itself", !g.j.houses.find(h => h.key === 'H3').closed);
  ok('outstanding now 1', (await call('outstanding')).j.total === 1);
  ok('reopen puts it back', (await call('houseClose', { batchId: a.j.id, key: 'H2', how: 'reopen' })).j.state.open === 2);
  // the last one closes → batch closed
  await call('houseClose', { batchId: a.j.id, key: 'H2', how: 'unclaimed' }); await call('houseClose', { batchId: a.j.id, key: 'H3', how: 'handed' });
  ok('when the last waybill closes the shipment is Closed', (await call('batchList', {})).j.batches.find(x => x.id === a.j.id).closed === true);
  ok('and nothing is outstanding', (await call('outstanding')).j.total === 0);

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
