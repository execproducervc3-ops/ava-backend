// Shared batch work: a company's brokers work one batch together, no two on the same customer.
// Company mode (lead / queue / both) + per-batch override; assign, claim (live lock), queue pull, release,
// staleness, and that a stale page save can't move assignment or claims. Enterprise-only.
// Run: node tests/shared-batch.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'sharedbatch-test';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const etags = new Map();   // emulate Netlify Blobs etags for the conditional-write (compare-and-set) path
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
const owner = { 'x-gl-pass': 'owner-test' };
const st = gl.store(fakeStore);

async function makeUser(org, email, role) {
  const u = await A.createUser(st, { email: 'owner', org: 'main', role: 'owner' }, { org, email, name: email.split('@')[0], role });
  let t = (await call('signin', { email, password: u.tempPassword }, {}, {})).token;
  await call('password', { old: u.tempPassword, new: 'pw-' + email.replace(/\W/g, '') + '-1' }, {}, { 'x-gl-session': t });
  return { 'x-gl-session': (await call('signin', { email, password: 'pw-' + email.replace(/\W/g, '') + '-1' }, {}, {})).token };
}
const houses = n => Array.from({ length: n }, (_, i) => ({ key: 'H' + (i + 1), bol_reference: 'GLA-' + (i + 1), consignee: 'CUST ' + (i + 1) }));
// batches are scoped per company (org/<org>/batches/<id>); read them as a member of the company, not the owner
let LEAD;
const H = async (bid) => (await call('batchGet', null, { id: bid }, LEAD)).houses;
const by = (hs, k) => hs.find(h => h.key === k);
const batchKey = bid => [...mem.keys()].find(k => k.endsWith('/batches/' + bid) || k === 'batches/' + bid);
const getBatch = bid => JSON.parse(mem.get(batchKey(bid)));
const putBatch = (bid, b) => mem.set(batchKey(bid), JSON.stringify(b));
// live locks now live in their own keys (claim/<org>/<bid>/<key>), not in the batch json
const putClaim = (bid, k, c) => mem.set(`claim/fast-forwarding/${bid}/${encodeURIComponent(k)}`, JSON.stringify(c));

(async () => {
  const O = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, O, { name: 'Fast Forwarding', plan: 'enterprise' });
  await A.createOrg(st, O, { name: 'Small Broker', plan: 'per-entry' });
  const lead = await makeUser('fast-forwarding', 'lead@fast.test', 'admin'); LEAD = lead;
  const b1 = await makeUser('fast-forwarding', 'b1@fast.test', 'broker');
  const b2 = await makeUser('fast-forwarding', 'b2@fast.test', 'broker');
  const solo = await makeUser('small-broker', 'solo@small.test', 'admin');

  // default company mode is queue; a broker can't change it; the lead can
  let who = await call('login', null, {}, b1);
  ok('default mode is queue', who.who.batchAssign === 'queue', JSON.stringify(who.who));
  ok('a broker cannot set the company mode', (await call('batchMode', { mode: 'lead' }, {}, b1)).status === 403);
  ok('the lead sets the company mode to lead', (await call('batchMode', { mode: 'lead' }, {}, lead)).status === 200);
  ok('a bad mode is refused', (await call('batchMode', { mode: 'sideways' }, {}, lead)).status === 403);
  who = await call('login', null, {}, b1); ok('brokers now see mode lead', who.who.batchAssign === 'lead');

  // a batch of 6 house waybills
  const bs = await call('batchSave', { batch: { name: 'DF500', houses: houses(6) } }, {}, lead);
  const bid = bs.id; ok('batch saved', bs.ok && bid, JSON.stringify(bs));
  ok('brokers list is available to the lead', (await call('batchBrokers', null, {}, lead)).brokers.length === 3);

  // ---- lead mode: the lead assigns, claims follow assignment
  let r = await call('batchAssignSet', { batchId: bid, keys: ['H1', 'H2', 'H3'], assignee: 'b1@fast.test' }, {}, lead);
  ok('lead assigns 3 waybills to b1', r.status === 200 && r.assigned === 3, JSON.stringify(r));
  r = await call('batchAssignSet', { batchId: bid, keys: ['H4', 'H5'], assignee: 'b2@fast.test' }, {}, lead);
  ok('lead assigns 2 to b2', r.status === 200 && r.assigned === 2);
  ok('a broker cannot assign', (await call('batchAssignSet', { batchId: bid, keys: ['H6'], assignee: 'b1@fast.test' }, {}, b1)).status === 403);
  ok('assigning to a non-member is refused', (await call('batchAssignSet', { batchId: bid, keys: ['H6'], assignee: 'nobody@x.test' }, {}, lead)).status === 400);

  // b1 claims one of theirs; b2 cannot claim b1's
  r = await call('batchClaim', { batchId: bid, key: 'H1' }, {}, b1);
  ok('b1 claims H1 (assigned to them)', r.status === 200 && by(await H(bid), 'H1').claim.by === 'b1@fast.test', JSON.stringify(r).slice(0, 120));
  r = await call('batchClaim', { batchId: bid, key: 'H1' }, {}, b2);
  ok('b2 is blocked: b1 holds H1', r.status === 409 && r.taken && r.by === 'b1@fast.test', JSON.stringify(r));
  r = await call('batchClaim', { batchId: bid, key: 'H4' }, {}, b1);
  ok('b1 cannot claim H4 (assigned to b2)', r.status === 403, JSON.stringify(r));

  // a stale claim frees up: age H1's claim past the TTL
  putClaim(bid, 'H1', { by: 'b1@fast.test', at: new Date(Date.now() - 31 * 60000).toISOString() });
  r = await call('batchClaim', { batchId: bid, key: 'H1' }, {}, b1);   // b1 re-takes their own (still assigned to them)
  ok('a stale claim can be re-taken', r.status === 200);

  // ---- a stale page save cannot move assignment or steal a claim
  const stale = await call('batchGet', null, { id: bid }, lead);
  stale.houses.forEach(h => { delete h.assignee; delete h.claim; });   // page that never saw the assignments
  stale.houses[0].assignee = 'b2@fast.test';                           // and tries to reassign H1 to b2
  await call('batchSave', { batch: { ...stale, id: bid } }, {}, b1);
  const after = await H(bid);
  ok('stale save keeps the server assignment', by(after, 'H1').assignee === 'b1@fast.test' && by(after, 'H4').assignee === 'b2@fast.test', JSON.stringify(after.map(h => [h.key, h.assignee])));
  ok('stale save keeps the live claim', !!by(after, 'H1').claim && by(after, 'H1').claim.by === 'b1@fast.test');

  // ---- queue mode: pull the next free waybill
  await call('batchMode', { mode: 'queue' }, {}, lead);
  // clear assignments so everything is in the pool
  await call('batchAssignSet', { batchId: bid, keys: ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'], assignee: '' }, {}, lead);
  await call('batchRelease', { batchId: bid, key: 'H1' }, {}, b1);
  const pulled = [];
  for (const who2 of [b1, b2, b1, b2]) { const p = await call('batchPull', { batchId: bid }, {}, who2); if (p.key) pulled.push(p.key); }
  ok('queue pull hands out four different waybills', new Set(pulled).size === 4, JSON.stringify(pulled));
  // each pulled waybill is claimed by whoever pulled it
  const hs = await H(bid); const claimedCount = hs.filter(h => h.claim).length;
  ok('pulled waybills are claimed', claimedCount === 4, String(claimedCount));

  // ---- per-batch override beats the company setting
  const bs2 = await call('batchSave', { batch: { id: bid, assignMode: 'lead', name: 'DF500', houses: hs.map(({ claim, ...h }) => h) } }, {}, lead);
  // in lead mode now, an unassigned waybill can't be claimed by a broker
  await call('batchAssignSet', { batchId: bid, keys: ['H1'], assignee: '' }, {}, lead);
  r = await call('batchClaim', { batchId: bid, key: 'H1' }, {}, b1);
  ok('per-batch override (lead) blocks claiming an unassigned waybill', r.status === 403, JSON.stringify(r));

  // ---- the live lock is atomic: two brokers clicking the same free waybill at the same instant -> exactly one wins
  await call('batchMode', { mode: 'queue' }, {}, lead);
  const cb = await call('batchSave', { batch: { name: 'RACE', houses: houses(1) } }, {}, lead); const rid = cb.id;
  const fire = await Promise.all([b1, b2].map(u => call('batchClaim', { batchId: rid, key: 'H1' }, {}, u)));
  const wins = fire.filter(r => r.status === 200), lost = fire.filter(r => r.status === 409 && r.taken);
  ok('simultaneous claims: exactly one winner', wins.length === 1 && lost.length === 1, JSON.stringify(fire.map(r => r.status)));
  const winner = (await H(rid)).find(h => h.key === 'H1').claim;
  ok('the winner holds the only lock', !!winner && lost[0] && lost[0].by === winner.by, JSON.stringify(winner));
  // and ten at once (both brokers interleaved) on one fresh waybill still yields exactly one holder
  const cb2 = await call('batchSave', { batch: { name: 'RACE2', houses: houses(1) } }, {}, lead); const rid2 = cb2.id;
  const who2 = ['b1@fast.test', 'b2@fast.test'];
  const many = await Promise.all(Array.from({ length: 10 }, (_, i) => call('batchClaim', { batchId: rid2, key: 'H1' }, {}, i % 2 ? b2 : b1).then(r => ({ ...r, me: who2[i % 2] }))));
  const holder = (await H(rid2)).filter(h => h.claim).map(h => h.claim.by);
  const winners = new Set(many.filter(r => r.status === 200).map(r => r.me));   // only one broker may ever succeed
  ok('ten simultaneous claims never double-book', holder.length === 1 && winners.size === 1 && [...winners][0] === holder[0], JSON.stringify({ holder, winners: [...winners] }));

  // ---- Enterprise only
  ok('a non-enterprise company cannot use shared batch work', (await call('batchMode', { mode: 'queue' }, {}, solo)).status === 403);
  ok('…nor assign', (await call('batchAssignSet', { batchId: bid, keys: ['H1'], assignee: 'solo@small.test' }, {}, solo)).status === 403);

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
