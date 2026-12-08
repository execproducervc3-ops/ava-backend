// "No entry" waybills in a batch: marked on the server, kept beside the entries with their own count, Paid and Collected
// as separate ticks, safe from a stale batch save, and set back to an entry when the broker changes their mind.
// Run: node tests/no-entry.js   (DB_WIRE=1 is not needed: the stats split is checked in Blobs mode; tests/db.js covers Postgres)
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'ne-test';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const draft = n => ({ invoice: { number: 'INV-' + n, buyer: { name: 'BUYER ' + n }, lines: [{ description: 'shoes', amount: 50, quantity: 1 }] }, items: [{ description: 'shoes' }], transport: { kind: 'awb', number: 'H' + n } });
const house = (b, k) => b.houses.find(h => h.key === k);

(async () => {
  const s0 = await call('batchSave', { batch: { name: 'DF437', houses: [1, 2, 3, 4].map(i => ({ key: 'H' + i, bol_reference: 'GLA-' + i, consignee: 'CUSTOMER ' + i })) } });
  const bid = s0.id;
  const e2 = await call('save', { entry: { draft: draft(2), batch: { id: bid, key: 'H2', name: 'DF437', bol: 'GLA-2' }, batchStatus: 'invoice' } });
  const e4 = await call('save', { entry: { draft: draft(4), batch: { id: bid, key: 'H4', name: 'DF437', bol: 'GLA-4' }, batchStatus: 'ready' } });
  const statsBefore = await call('stats');

  // mark H1 (nothing started) and H2 (invoice read) No entry
  let r = await call('noEntry', { batchId: bid, keys: ['H1', 'H2'], on: true });
  ok('two waybills marked', r.ok && r.changed === 2, JSON.stringify(r));
  const h1 = house(r.batch, 'H1'), h2 = house(r.batch, 'H2');
  ok('H1 gets a no-entry record', h1.lane === 'noentry' && h1.entryId && h1.status === 'ne-waiting', JSON.stringify(h1));
  ok('H2 keeps its entry id (what was read stays)', h2.lane === 'noentry' && h2.entryId === e2.id);
  const rec2 = await call('get', null, { id: e2.id });
  ok('H2 record is no-entry and keeps its draft', rec2.kind === 'noentry' && rec2.lane === 'noentry' && rec2.draft && rec2.draft.invoice.number === 'INV-2');
  ok('other waybills untouched', !house(r.batch, 'H3').lane && house(r.batch, 'H4').status === 'ready');

  // own count: entries total drops by one (H2 moved), no-entry count is 2
  const st = await call('stats');
  ok('stats: no-entry counted on its own', st.noEntry === 2 && st.entries === statsBefore.entries - 1, JSON.stringify({ before: statsBefore, after: st }));
  const list = await call('list', {}, { status: 'ne-waiting' });
  ok('Entries list finds them by status', list.entries.length === 2 && list.entries.every(e => e.lane === 'noentry'), JSON.stringify(list.entries));
  const bl = (await call('batchList', {})).batches.find(b => b.id === bid);
  ok('batch list: no-entry not counted as started', bl.started === 1 && bl.noEntry === 2, JSON.stringify(bl));

  // a stale page copy of the batch can't undo it
  await call('batchSave', { batch: { ...s0.batch, id: bid } });
  let b = await call('batchGet', null, { id: bid });
  ok('stale batch save keeps No entry', house(b, 'H1').lane === 'noentry' && house(b, 'H2').lane === 'noentry', JSON.stringify(b.houses));
  // and a page saving the H2 entry (opened before) doesn't turn it back into an entry
  await call('save', { entry: { id: e2.id, draft: draft(2), batch: { id: bid, key: 'H2', name: 'DF437' }, batchStatus: 'ready' } });
  ok('entry save keeps it no-entry', (await call('get', null, { id: e2.id })).kind === 'noentry' && house(await call('batchGet', null, { id: bid }), 'H2').status === 'ne-waiting');

  // Collected first (goods out, money owed), then Paid
  r = await call('noEntryMark', { id: h1.entryId, collected: { name: 'Customer 1' } });
  ok('collected, not paid = owed', r.ok && r.status === 'ne-owed' && r.ne.collected.name === 'Customer 1' && r.ne.collected.by, JSON.stringify(r));
  ok('batch row follows', house(r.batch, 'H1').status === 'ne-owed');
  ok('owed list finds it', (await call('list', {}, { status: 'ne-owed' })).entries.map(e => e.id).includes(h1.entryId));
  r = await call('noEntryMark', { id: h1.entryId, paid: { amount: '12.5', method: 'Cash', receipt: 'R-100' } });
  ok('paid and collected = done', r.status === 'ne-done' && r.ne.paid.amount === 12.5 && r.ne.paid.receipt === 'R-100' && r.ne.collected, JSON.stringify(r));
  r = await call('noEntryMark', { id: h2.entryId, paid: { amount: 0, method: 'Cash' } });
  ok('paid only = on shelf', r.status === 'ne-paid');
  r = await call('noEntryMark', { id: h2.entryId, paid: { amount: 'abc' } });
  ok('a bad amount is refused', r.status === 400);
  ok('noEntryMark refuses an ordinary entry', (await call('noEntryMark', { id: e4.id, paid: { amount: 1 } })).status === 404);

  // back to IM4: refused while Paid or Collected are ticked
  r = await call('noEntry', { batchId: bid, keys: ['H1', 'H2'], on: false });
  ok('ticked ones stay No entry', r.changed === 0 && r.kept === 2, JSON.stringify(r));
  await call('noEntryMark', { id: h1.entryId, paid: null }); await call('noEntryMark', { id: h1.entryId, collected: null }); await call('noEntryMark', { id: h2.entryId, paid: null });
  r = await call('noEntry', { batchId: bid, keys: ['H1', 'H2'], on: false });
  ok('cleared ones go back', r.changed === 2, JSON.stringify(r));
  ok('H1 (nothing read) record removed, waybill waiting', !house(r.batch, 'H1').lane && !house(r.batch, 'H1').entryId && house(r.batch, 'H1').status === 'waiting' && !(await call('get', null, { id: h1.entryId })).id);
  const back2 = await call('get', null, { id: e2.id });
  ok('H2 (invoice read) is an entry again', !back2.kind && !back2.lane && back2.draft.invoice.number === 'INV-2' && house(r.batch, 'H2').status === 'draft', JSON.stringify({ kind: back2.kind, lane: back2.lane, st: back2.status }));
  const st2 = await call('stats');
  ok('counts back as they were', st2.noEntry === 0 && st2.entries === statsBefore.entries, JSON.stringify(st2));

  // an entry already sent to ASYCUDA can't be marked No entry
  await call('batchSave', { batch: { ...(await call('batchGet', null, { id: bid })), houses: (await call('batchGet', null, { id: bid })).houses.map(h => h.key === 'H4' ? { ...h, status: 'downloaded' } : h) } });
  r = await call('noEntry', { batchId: bid, keys: ['H4'], on: true });
  ok('downloaded entry left as an entry', r.changed === 0 && r.kept === 1, JSON.stringify(r));

  // deleting a no-entry record from the Entries list frees the waybill
  r = await call('noEntry', { batchId: bid, keys: ['H3'], on: true }); const id3 = house(r.batch, 'H3').entryId;
  await call('deleteEntry', { id: id3 });
  const h3 = house(await call('batchGet', null, { id: bid }), 'H3');
  ok('deleted no-entry record frees the waybill', !h3.lane && !h3.entryId && h3.status === 'waiting', JSON.stringify(h3));
  // forwarder / barrel paperwork: phone, "told it's ready", and what Customs assessed at the port
  r = await call('noEntry', { batchId: bid, keys: ['H1'], on: true }); const idB = house(r.batch, 'H1').entryId;
  r = await call('noEntryMark', { id: idB, phone: '456-1234 <x>', notified: { via: 'whatsapp' } });
  ok('phone kept (only phone characters) and notified time set', r.ne.phone === '456-1234 ' && r.ne.notified && r.ne.notified.via === 'whatsapp' && r.ne.notified.at, JSON.stringify(r.ne));
  ok('telling them does not change Paid / Collected status', r.status === 'ne-waiting');
  r = await call('noEntryMark', { id: idB, customs: { assessed: '85.456', concession: 'c05', bos: 'IMS4 2026 123' } });
  ok('Customs result kept, rounded, concession code checked', r.ne.customs.assessed === 85.46 && r.ne.customs.concession === 'C05' && r.ne.customs.bos === 'IMS4 2026 123', JSON.stringify(r.ne.customs));
  r = await call('noEntryMark', { id: idB, customs: { assessed: '', concession: 'X99' } });
  ok('unknown concession code dropped, blank amount allowed', r.ne.customs.concession === null && r.ne.customs.assessed === null);
  r = await call('noEntryMark', { id: idB, customs: { assessed: 'abc' } });
  ok('nonsense amount refused', r.status === 400, JSON.stringify(r));
  r = await call('noEntryMark', { id: idB, customs: null });
  ok('Customs result can be cleared', !r.ne.customs && r.ne.phone, JSON.stringify(r.ne));
  const bB = await call('batchGet', null, { id: bid });
  ok('the batch row carries phone and notified', house(bB, 'H1').ne.phone && house(bB, 'H1').ne.notified);
  await call('batchSave', { batch: { ...bB, houses: bB.houses.map(h => h.key === 'H1' ? { ...h, ne: {} } : h) } });
  ok('a stale page copy cannot wipe them', (house(await call('batchGet', null, { id: bid }), 'H1').ne || {}).phone);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
