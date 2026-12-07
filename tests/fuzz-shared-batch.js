// Fuzz the shared batch work: random sequences of assign / claim / pull / release / stale-save / mode-switch /
// claim-ageing across several brokers in one company, checked after every op against a reference model of the
// intended semantics. Runs against the default (Blobs) store — the ageing/override ops poke the store directly;
// Postgres-store correctness of the same actions is covered by tests/shared-batch.js via tests/run-in-pg.js.
// Invariants: at most one active claim per waybill; a broker only holds what the rules allow;
// queue-pull never hands the same waybill to two brokers; a stale page save never moves assignment or steals a
// claim. Run: node tests/fuzz-shared-batch.js [ops] [seed]
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'fuzz-sb';
const OPS = +process.argv[2] || 4000; let seed = +process.argv[3] || 20261206;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = a => a[Math.floor(rnd() * a.length)];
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
const st = gl.store(fakeStore);
const call = async (action, body, q = {}, h = {}) => { const r = await handler({ httpMethod: body === null ? 'GET' : 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const TTL = 30 * 60000;
let fails = 0; const bad = (m) => { if (fails++ < 12) console.log('FAIL', m); };

async function makeUser(org, email, role) {
  const u = await A.createUser(st, { email: 'owner', org: 'main', role: 'owner' }, { org, email, name: email.split('@')[0], role });
  let t = (await call('signin', { email, password: u.tempPassword }, {}, {})).token;
  await call('password', { old: u.tempPassword, new: 'FuzzPass-' + email.replace(/\W/g, '') + '-1' }, {}, { 'x-gl-session': t });
  return { 'x-gl-session': (await call('signin', { email, password: 'FuzzPass-' + email.replace(/\W/g, '') + '-1' }, {}, {})).token };
}
const batchKey = bid => [...mem.keys()].find(k => k.endsWith('/batches/' + bid));
const getStored = bid => JSON.parse(mem.get(batchKey(bid)));
const putStored = (bid, b) => mem.set(batchKey(bid), JSON.stringify(b));

(async () => {
  const O = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, O, { name: 'Fuzz Forwarding', plan: 'enterprise' });
  const lead = await makeUser('fuzz-forwarding', 'lead@f.test', 'admin');
  const brokerMails = ['a@f.test', 'b@f.test', 'c@f.test'];
  const sess = { 'lead@f.test': lead };
  for (const m of brokerMails) sess[m] = await makeUser('fuzz-forwarding', m, 'broker');
  const actors = ['lead@f.test', ...brokerMails];
  const KEYS = Array.from({ length: 8 }, (_, i) => 'H' + (i + 1));
  const bs = await call('batchSave', { batch: { name: 'FZ', houses: KEYS.map(k => ({ key: k, bol_reference: k, consignee: 'C' + k })) } }, {}, lead);
  const bid = bs.id;
  // live locks live in their own keys now (claim/<org>/<bid>/<key>), not in the batch json
  const claimKey = k => `claim/fuzz-forwarding/${bid}/${encodeURIComponent(k)}`;
  const storedClaimOf = k => { const v = mem.get(claimKey(k)); return v ? JSON.parse(v) : null; };

  // reference model
  let companyMode = 'queue', overrideMode = '';   // '' = use company
  const model = {}; for (const k of KEYS) model[k] = { assignee: null, claimBy: null, claimAt: 0 };
  const effMode = () => overrideMode || companyMode;
  const mineOf = (k, who) => { const m = effMode(), a = model[k].assignee; return m === 'lead' ? a === who : m === 'both' ? (a ? a === who : true) : true; };
  const activeOf = (k, now) => model[k].claimBy && (now - model[k].claimAt) < TTL;

  // compare stored batch to the model (active-claim owner only)
  const checkConsistent = (where, now) => {
    const b = getStored(bid); const seenClaims = {};
    for (const h of b.houses) {
      const mk = model[h.key];
      if ((h.assignee || null) !== mk.assignee) bad(`${where}: ${h.key} assignee stored=${h.assignee} model=${mk.assignee}`);
      const sc = storedClaimOf(h.key);
      const storedOwner = sc && (now - Date.parse(sc.at)) < TTL ? sc.by : null;
      const modelOwner = activeOf(h.key, now) ? model[h.key].claimBy : null;
      if (storedOwner !== modelOwner) bad(`${where}: ${h.key} claim stored=${storedOwner} model=${modelOwner}`);
      // structural: a stored active claim names exactly one broker
      if (storedOwner) { if (seenClaims[storedOwner + h.key]) bad('dup'); seenClaims[storedOwner + h.key] = 1; if (!actors.includes(storedOwner)) bad(`${where}: ${h.key} claim by unknown ${storedOwner}`); }
    }
  };

  for (let i = 0; i < OPS; i++) {
    const now = Date.now();
    const op = pick(['assign', 'assign', 'claim', 'claim', 'claim', 'pull', 'pull', 'release', 'stalesave', 'mode', 'override', 'age']);
    if (op === 'assign') {
      const to = rnd() < 0.3 ? '' : pick(actors);
      const keys = KEYS.filter(() => rnd() < 0.4);
      const r = await call('batchAssignSet', { batchId: bid, keys, assignee: to }, {}, lead);
      if (r.status === 200) for (const k of keys) model[k].assignee = to || null;
    } else if (op === 'claim') {
      const who = pick(actors), k = pick(KEYS);
      const r = await call('batchClaim', { batchId: bid, key: k }, {}, sess[who]);
      const blockedTaken = activeOf(k, now) && model[k].claimBy !== who;
      const allowed = !blockedTaken && mineOf(k, who);
      if (allowed) { if (r.status !== 200) bad(`claim ${k} by ${who} should be ok, got ${r.status} ${r.error}`); model[k].claimBy = who; model[k].claimAt = now; }
      else if (blockedTaken) { if (r.status !== 409) bad(`claim ${k} by ${who} should be 409, got ${r.status}`); }
      else { if (r.status !== 403) bad(`claim ${k} by ${who} should be 403, got ${r.status}`); }
    } else if (op === 'pull') {
      const who = pick(actors);
      const r = await call('batchPull', { batchId: bid }, {}, sess[who]);
      // the model's expected next free & mine waybill, in house order
      const want = KEYS.find(k => !activeOf(k, now) && mineOf(k, who));
      if (want) { if (r.key !== want) bad(`pull by ${who} got ${r.key} want ${want} (mode ${effMode()})`); model[want].claimBy = who; model[want].claimAt = now; }
      else if (!r.none) bad(`pull by ${who} expected none, got ${r.key}`);
    } else if (op === 'release') {
      const who = pick(actors), k = pick(KEYS);
      await call('batchRelease', { batchId: bid, key: k }, {}, sess[who]);
      if (model[k].claimBy === who) { model[k].claimBy = null; model[k].claimAt = 0; }
    } else if (op === 'stalesave') {
      // a page that never saw assignments/claims saves the batch back, even trying to set bogus ones
      const b = getStored(bid);
      const houses = b.houses.map(h => ({ key: h.key, bol_reference: h.bol_reference, consignee: h.consignee, ...(rnd() < 0.3 ? { assignee: pick(actors), claim: { by: pick(actors), at: new Date().toISOString() } } : {}) }));
      // a real stale page still carries the batch config it loaded (assignMode); only the per-house assignee/claim are what the server must protect
      await call('batchSave', { batch: { id: bid, name: 'FZ', assignMode: b.assignMode, houses } }, {}, pick([lead, sess['a@f.test']]));
      // model unchanged: server preserves assignment + claim
    } else if (op === 'mode') {
      companyMode = pick(['lead', 'queue', 'both']);
      await call('batchMode', { mode: companyMode }, {}, lead);
    } else if (op === 'override') {
      overrideMode = pick(['', 'lead', 'queue', 'both']);
      const b = getStored(bid); b.assignMode = overrideMode || undefined; putStored(bid, b);
    } else if (op === 'age') {
      // time passes: age every live lock past the TTL in the store (its own key), and in the model
      const old = new Date(now - TTL - 1000).toISOString();
      for (const k of KEYS) { const c = storedClaimOf(k); if (c) { c.at = old; mem.set(claimKey(k), JSON.stringify(c)); } }
      for (const k of KEYS) if (model[k].claimBy) model[k].claimAt = now - TTL - 1000;
    }
    checkConsistent(op, Date.now());
    if (fails > 12) break;
  }
  console.log(fails ? `\n${fails} FAILURES over ${OPS} ops (seed ${process.argv[3] || 20261206})` : `\nALL INVARIANTS HELD over ${OPS} ops across ${actors.length} actors, ${KEYS.length} waybills`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('CRASH', e.stack); process.exit(1); });
