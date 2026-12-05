// An entry ASYCUDA accepted but Customs rejected: what was sent is kept, the query is recorded and stays on the batch,
// the corrected figures can be compared, an amended file is marked, and the query is closed either way.
// Run: node tests/customs-query.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'cq-test';
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const draft = () => { const d = { invoice: { number: 'AMZ-114', date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'AMAZON.COM', country: 'US' }, buyer: { name: 'JOHN SMITH' }, charges: {}, lines: [{ description: 'Phone cases', quantity: 12, unit: 'EA', unit_price: 4, amount: 48, origin: 'CN', net_kg: 2 }, { description: 'Claw hammer', quantity: 2, unit: 'EA', unit_price: 9, amount: 18, origin: 'CN' }] },
  transport: { kind: 'awb', identity: 'CARIBBEAN AIRLINES', nationality: 'TT', number: 'BQN2506', from: 'Aguadilla', pieces: 1, gross_kg: 12, freight: 48 }, manifest: { manifest_ref: '2026 38', bol_reference: 'BQN2506', packages: 1, package_code: 'BX', gross_kg: 12, location_code: 'AIACS', bol_nature: '23' },
  consigneeCode: 'C0000006', exchangeRate: 2.717, acks: {}, overrides: {}, items: [{ code: '39269090900', source: 'broker', confidence: 1 }, { code: '82052000000', source: 'broker', confidence: 1 }] };
  let p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true; return d; };

(async () => {
  const b = await call('batchSave', { batch: { name: 'T', manifestRef: '2026 38', houses: [{ key: 'BQN2506', bol_reference: 'BQN2506', consignee: 'JOHN SMITH', status: 'waiting' }] } });
  const d = draft(); ok('test entry is complete', gl.prepare(d).ready && !gl.prepare(d).stops);
  const e = await call('save', { entry: { draft: d, status: 'draft', batch: { id: b.id, key: 'BQN2506' }, batchStatus: 'ready' } });
  let i = await call('customsInfo', { id: e.id });
  ok('nothing sent yet', i.sent.length === 0 && !i.customs);
  ok('a query needs the entry to be known', (await call('customsQuery', { id: 'nope', reason: 'x' })).status === 404);

  // the batch download keeps what was sent
  const x1 = await call('batchXml', { id: b.id }); if (!x1.files[0].ready || x1.files[0].stops) console.log('NOT READY', JSON.stringify({ ...x1.files[0], xml: undefined }), gl.prepare(d).checks.filter(c => c.level !== 'ok').map(c => c.msg));
  i = await call('customsInfo', { id: e.id });
  ok('the batch download keeps a copy of what was declared', i.sent.length === 1 && i.sent[0].totalDue === x1.files[0].totalDue && !x1.files[0].amended);
  const totalWas = i.sent[0].totalDue;

  // Customs rejects it
  ok('a query needs a reason', (await call('customsQuery', { id: e.id, reason: ' ' })).status === 400);
  i = await call('customsQuery', { id: e.id, reason: 'Phone cases are 4202.32, not 3926.90', ref: 'Q-77' });
  ok('the queried declaration\'s tariff lines are offered for comparison', i.queried && i.queried[0].code === '39269090900' && i.queried[0].desc === 'Phone cases');
  ok('the query is recorded with its reason and reference', i.customs.status === 'query' && /4202/.test(i.customs.reason) && i.customs.ref === 'Q-77');
  let g = await call('batchGet', null, { id: b.id });
  ok('the batch row shows "Customs query"', g.houses[0].status === 'query');

  // the broker fixes the entry and saves: the query and the record stay
  const d2 = JSON.parse(JSON.stringify(d)); d2.items[0].code = '42023290000'; d2.acks = {}; let p2 = gl.prepare(d2); for (const c of p2.checks) if (c.level === 'check' && c.ack) d2.acks[c.id] = true;
  await call('save', { entry: { id: e.id, draft: d2, status: 'draft', batch: { id: b.id, key: 'BQN2506' }, batchStatus: 'ready' } });
  i = await call('customsInfo', { id: e.id }); g = await call('batchGet', null, { id: b.id });
  ok('saving the fixed entry keeps the query and what was sent', i.customs.status === 'query' && i.sent.length === 1);
  ok('the batch row stays "Customs query" until it is resolved', g.houses[0].status === 'query');
  await call('batchSave', { batch: { ...g, houses: g.houses.map(h => ({ ...h, status: 'downloaded' })) } });
  g = await call('batchGet', null, { id: b.id });
  ok('a stale copy of the batch cannot clear the query', g.houses[0].status === 'query');

  // corrected figures: what changed since the declaration Customs queried
  const c = await call('compareSent', { id: e.id, draft: d2 });
  ok('corrected figures: the declared tariff line and the new one', c.was.items[0].code === '39269090900' && c.now.items[0].code === '42023290000' && c.was.items[1].code === c.now.items[1].code);
  ok('corrected figures: the declared total is the one Customs saw', c.was.totalDue === totalWas && typeof c.now.totalDue === 'number');
  ok('corrected figures: no file sent back to the page', !c.was.xml && !c.now.xml);

  // the amended file
  const x2 = await call('batchXml', { id: b.id });
  ok('the batch download marks the file as amended while the query is open', x2.files[0].amended === true);
  i = await call('customsInfo', { id: e.id });
  ok('the amended file is kept too, marked amended', i.sent.length === 2 && i.sent[1].amended === true && i.sent[1].totalDue === c.now.totalDue);
  g = await call('batchGet', null, { id: b.id }); ok('downloading the amended file does not close the query', g.houses[0].status === 'query');

  // resolved
  ok('resolving needs how it was put right', (await call('customsResolve', { id: e.id, how: 'maybe' })).status === 400);
  i = await call('customsResolve', { id: e.id, how: 'amended', note: 'typed into the declaration' });
  g = await call('batchGet', null, { id: b.id });
  ok('resolved: amended in ASYCUDA, with its history', i.customs.status === 'resolved' && i.customs.how === 'amended' && i.customs.history.length === 2);
  ok('the batch row shows "Amended in ASYCUDA"', g.houses[0].status === 'amended');
  ok('a resolved query cannot be resolved twice', (await call('customsResolve', { id: e.id, how: 'relodged' })).status === 400);
  // a second query later, resolved by cancelling and re-lodging
  await call('customsQuery', { id: e.id, reason: 'Value queried' }); i = await call('customsResolve', { id: e.id, how: 'relodged' });
  g = await call('batchGet', null, { id: b.id });
  ok('a later query, resolved by cancelling and re-lodging', i.customs.how === 'relodged' && i.customs.history.length === 4 && g.houses[0].status === 'relodged');
  // a single download from the entry screen is kept as well
  await call('markSent', { id: e.id, draft: d2 }); i = await call('customsInfo', { id: e.id });
  ok('a download from the entry screen is kept', i.sent.length >= 4);
  ok('only the last 10 sends are kept', await (async () => { for (let k = 0; k < 12; k++) await call('markSent', { id: e.id, draft: d2 }); return (await call('customsInfo', { id: e.id })).sent.length === 10; })());

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
