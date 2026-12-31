// Green Lane Entry API: reading status. Waybills moved through their stages by the real page actions a broker uses, read back
// through the API (waybill lookup, manifest, status feed), and Pickup Pal marking them collected.
// Run: node tests/entry-status.js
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
const A = require('../netlify/functions/greenlane-auth.js');
const KEYS = require('../netlify/functions/greenlane-apikeys.js');
const STATUS = require('../netlify/functions/greenlane-status.js');
const API = require('../netlify/functions/greenlane-entry-api.js');
const st = gl.store(require('@netlify/blobs').getStore);
const owner = { email: 'owner', org: 'main', role: 'owner' };
const api = async (key, method, path, body) => { const r = await API.handler({ httpMethod: method, path: '/entry/v1/' + path.split('?')[0], queryStringParameters: Object.fromEntries(new URLSearchParams(path.split('?')[1] || '')), headers: { authorization: 'Bearer ' + key }, body: body ? JSON.stringify(body) : null }); return { code: r.statusCode, j: JSON.parse(r.body || '{}') }; };
const page = async (action, sess, body, q = {}) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers: sess, body: body ? JSON.stringify(body) : null }); return { code: r.statusCode, j: JSON.parse(r.body) }; };
const house = (n, extra = {}) => ({ waybill: 'SPXT' + (43000 + n), line: n, consignee: 'Customer ' + n, suite: 'SPX ' + (1800 + n), pieces: 1, packageCode: 'BX', kg: 1, goods: 'Shoes', value: 50, currency: 'USD', ...extra });
const manifest = (extra = {}) => ({ format: 'house-manifest', version: 1, id: 'M1', sentAt: '2027-01-20T18:05:00Z', mode: 'air', master: '999-55501283', carrier: '99', voyage: 'SPX 502', date: '2027-01-21', loading: 'USMIA', office: 'VCAIA', houses: [1, 2, 3, 4, 5].map(n => house(n)), ...extra });
const stages = (f) => f.j.messages.map(m => `${m.waybill}:${m.stage}`);

(async () => {
  for (const id of ['swiftpac', 'other', 'nokeys']) await st.set('auth/org/' + id, { id, name: id, plan: 'enterprise', active: true });
  const mk = async (email, org, role) => { await st.set('auth/user/' + email, { email, org, role, name: email, active: true, tokenVersion: 0, sid: null }); return { 'x-gl-session': A.makeToken({ email, org, role, name: email, tokenVersion: 0, sid: null }) }; };
  const broker = await mk('b@sp.test', 'swiftpac', 'broker'), admin = await mk('a@sp.test', 'swiftpac', 'admin'), nkAdmin = await mk('a@nk.test', 'nokeys', 'admin');
  const key = async (org, scopes, label) => (await KEYS.create(st, owner, { org, label, scopes })).key;
  const ct = await key('swiftpac', ['send', 'read'], 'Cargotrack'), pp = await key('swiftpac', ['read', 'collect'], 'Pickup Pal'), ot = await key('other', ['send', 'read'], 'Other');

  const m1 = await api(ct, 'POST', 'manifests', manifest()); const bid = m1.j.batchId;
  let f = await api(pp, 'GET', 'status');
  ok('a new manifest: every waybill needs an invoice, numbered from 1', f.code === 200 && f.j.messages.length === 5 && f.j.messages.every(m => m.stage === 'needs-invoice') && f.j.messages.map(m => m.seq).join() === '1,2,3,4,5', JSON.stringify(f.j).slice(0, 300));
  ok('each message is a Waybill Status v1 with the manifest id', f.j.messages[0].format === 'waybill-status' && f.j.messages[0].version === 1 && f.j.messages[0].manifestId === 'M1' && f.j.messages[0].master === '999-55501283' && f.j.messages[0].company === 'swiftpac');
  ok('next says where to ask from, and nothing more is waiting', f.j.next === 5 && f.j.more === false);
  ok('sending the same manifest again adds no messages', (await api(ct, 'POST', 'manifests', manifest({ sentAt: '2027-01-20T19:00:00Z' })), (await api(pp, 'GET', 'status?since=5')).j.messages.length === 0));

  // the broker works the waybills in the page
  const B = async () => (await page('batchGet', broker, null, { id: bid })).j;
  const save = async (fn) => { const b = await B(); fn(b.houses); return page('batchSave', broker, { batch: b }); };
  await save(H => { H[0].entryId = 'e1'; H[0].status = 'draft'; H[1].entryId = 'e2'; H[1].status = 'ready'; H[1].totalDue = 120.55; H[2].entryId = 'e3'; H[2].status = 'downloaded'; H[2].totalDue = 64.1; });
  f = await api(pp, 'GET', 'status?since=5');
  ok('the broker starting, finishing and lodging entries shows in the feed', stages(f).join() === 'SPXT43001:started,SPXT43002:ready,SPXT43003:lodged', stages(f).join());
  await save(H => { H[2].status = 'query'; });
  await save(H => { H[2].status = 'amended'; });
  await save(H => { H[2].status = 'relodged'; });
  f = await api(pp, 'GET', 'status?since=8');
  ok('a Customs query, the amendment and the re-lodging', stages(f).join() === 'SPXT43003:reopened,SPXT43003:query,SPXT43003:lodged' && /Re-lodged/.test(f.j.messages[2].note), JSON.stringify(f.j.messages.map(m => [m.stage, m.note])));
  ok('an amendment that does not change the stage adds no message', !f.j.messages.some(m => /Amended/.test(m.note) && m.stage !== 'query') && f.j.messages.length === 3);

  // the waybill lookup
  let w = await api(pp, 'GET', 'waybills/SPXT43002');
  ok('looking up a waybill: stage, customer and duty owed', w.code === 200 && w.j.format === 'waybill' && w.j.stage === 'ready' && !w.j.finished && w.j.consignee === 'CUSTOMER 2' && w.j.suite === 'SPX 1802' && w.j.owed && w.j.owed.amount === 120.55 && w.j.owed.for === 'duty' && w.j.paid === null, JSON.stringify(w.j));
  ok('the number can be typed any way (spaces, lower case)', (await api(pp, 'GET', 'waybills/spxt-43002')).j.waybill === 'SPXT43002');
  ok('a waybill that is not here: 404', (await api(pp, 'GET', 'waybills/NOPE1')).code === 404);
  ok('another company cannot look up SwiftPac waybills', (await api(ot, 'GET', 'waybills/SPXT43002')).code === 404);

  // Bill of Sight waybills
  await page('noEntry', broker, { batchId: bid, keys: ['SPXT43004', 'SPXT43005'], on: true });
  const b4 = await B(), e4 = b4.houses.find(h => h.key === 'SPXT43004').entryId, e5 = b4.houses.find(h => h.key === 'SPXT43005').entryId;
  await page('noEntryMark', broker, { id: e4, customs: { assessed: 42.5 } });
  await page('noEntryMark', broker, { id: e4, paid: { amount: 42.5, method: 'cash', receipt: 'R1' } });
  f = await api(pp, 'GET', 'status?since=11');
  ok('Bill of Sight: waiting, then paid', stages(f).join() === 'SPXT43004:bos-waiting,SPXT43005:bos-waiting,SPXT43004:bos-paid', stages(f).join());
  w = await api(pp, 'GET', 'waybills/SPXT43004');
  ok('the counter sees what Customs assessed and that it is paid', w.j.stage === 'bos-paid' && w.j.billOfSight && w.j.owed.amount === 42.5 && w.j.owed.for === 'bill-of-sight' && w.j.paid.amount === 42.5 && w.j.paid.method === 'cash', JSON.stringify(w.j));

  // Pickup Pal at the counter
  ok('the Cargotrack key (no collect) cannot mark collected', (await api(ct, 'POST', 'waybills/SPXT43003/collected', { name: 'Customer 3' })).code === 403);
  ok('the Pickup Pal key cannot send manifests', (await api(pp, 'POST', 'manifests', manifest())).code === 403);
  const c0 = await api(pp, 'POST', 'waybills/SPXT43002/collected', { name: 'Customer 2' });
  ok('a waybill not cleared yet cannot be handed over (409)', c0.code === 409 && c0.j.stage === 'ready', JSON.stringify(c0.j));
  const c5 = await api(pp, 'POST', 'waybills/SPXT43005/collected', { name: 'Customer 5' });
  ok('an unpaid Bill of Sight cannot be handed over', c5.code === 409 && /not been paid/.test(c5.j.error));
  ok('who collected it is required', (await api(pp, 'POST', 'waybills/SPXT43003/collected', {})).code === 400);
  const c3 = await api(pp, 'POST', 'waybills/SPXT43003/collected', { name: 'Customer 3' });
  ok('a lodged waybill is marked collected', c3.code === 200 && c3.j.waybill.stage === 'collected' && c3.j.waybill.finished && c3.j.waybill.collected.name === 'Customer 3', JSON.stringify(c3.j));
  ok('marking it again is harmless', (await api(pp, 'POST', 'waybills/SPXT43003/collected', { name: 'Customer 3' })).j.already === true);
  const c4 = await api(pp, 'POST', 'waybills/SPXT43004/collected', { name: 'Customer 4' });
  ok('a paid Bill of Sight is marked collected', c4.code === 200 && c4.j.waybill.stage === 'collected', JSON.stringify(c4.j));
  const e4r = (await page('entries', broker)).j;
  const b5 = await B(), h3 = b5.houses.find(h => h.key === 'SPXT43003'), h4 = b5.houses.find(h => h.key === 'SPXT43004');
  ok('in Green Lane the lodged one shows as collected', h3.closed && h3.closed.how === 'collected' && h3.closed.note === 'Customer 3' && /Pickup Pal/.test(h3.closed.by));
  ok('and the Bill of Sight one has its Collected tick, like the page sets it', h4.ne.collected && h4.ne.collected.name === 'Customer 4' && h4.status === 'ne-done');
  const O = (await page('outstanding', broker)).j;
  ok('neither is outstanding any more, nor listed with the unclaimed', !O.rows.some(r => ['SPXT43003', 'SPXT43004'].includes(r.bol)) && !O.marked.some(r => r.bol === 'SPXT43003'), JSON.stringify(O.rows.map(r => r.bol)));
  f = await api(ct, 'GET', 'status?since=14');
  ok('the forwarder hears "collected" through its own feed', stages(f).join() === 'SPXT43003:collected,SPXT43004:collected', stages(f).join());
  await save(H => { const h = H.find(x => x.key === 'SPXT43003'); delete h.closed; });
  ok('a stale page copy cannot undo collected', (await B()).houses.find(h => h.key === 'SPXT43003').closed.how === 'collected');

  // unclaimed and reopened (admin)
  await page('houseClose', admin, { batchId: bid, key: 'SPXT43001', how: 'unclaimed', note: 'No answer after 3 calls' });
  await page('houseClose', admin, { batchId: bid, key: 'SPXT43001', how: 'reopen' });
  f = await api(pp, 'GET', 'status?since=16');
  ok('unclaimed, then reopened back to its stage', stages(f).join() === 'SPXT43001:unclaimed,SPXT43001:reopened,SPXT43001:started' && /3 calls/.test(f.j.messages[0].note), JSON.stringify(f.j.messages.map(m => [m.stage, m.note])));
  ok('an unclaimed waybill cannot be collected until reopened', (await (async () => { await page('houseClose', admin, { batchId: bid, key: 'SPXT43001', how: 'unclaimed' }); const r = await api(pp, 'POST', 'waybills/SPXT43001/collected', { name: 'x' }); await page('houseClose', admin, { batchId: bid, key: 'SPXT43001', how: 'reopen' }); return r.code === 409; })()));

  // the whole manifest, and the list
  const mv = await api(pp, 'GET', 'manifests/M1');
  ok('the manifest with each waybill and its stage', mv.code === 200 && mv.j.format === 'manifest' && mv.j.houses === 5 && mv.j.waybills.length === 5 && mv.j.stages.collected === 2 && !mv.j.finished, JSON.stringify(mv.j.stages));
  ok('a manifest id that is not here: 404', (await api(pp, 'GET', 'manifests/NOPE')).code === 404);
  ok('another company cannot read it', (await api(ot, 'GET', 'manifests/M1')).code === 404);
  await api(ct, 'POST', 'manifests', manifest({ id: 'M2', master: '999-11111111' }));
  const ls = await api(pp, 'GET', 'manifests?since=2026-01-01');
  ok('manifests since a date, newest first, without the waybill detail', ls.code === 200 && ls.j.manifests.length === 2 && ls.j.manifests[0].manifestId === 'M2' && !ls.j.manifests[0].waybills, JSON.stringify(ls.j).slice(0, 200));
  ok('a date in the future lists none', (await api(pp, 'GET', 'manifests?since=2099-01-01')).j.manifests.length === 0);
  ok('a bad date is refused', (await api(pp, 'GET', 'manifests?since=soon')).code === 400);

  // paging through the feed
  const all = (await api(pp, 'GET', 'status')).j;
  let seen = [], since = 0, pages = 0;
  for (;;) { const p = (await api(pp, 'GET', `status?since=${since}&limit=4`)).j; seen.push(...p.messages.map(m => m.seq)); since = p.next; pages++; if (!p.more || pages > 50) break; }
  ok('paging 4 at a time gives every message once, in order', seen.join() === all.messages.map(m => m.seq).join() && seen.every((s, i) => s === i + 1), seen.join());
  ok('the feed needs a read key', (await API.handler({ httpMethod: 'GET', path: '/entry/v1/status', headers: { authorization: 'Bearer ' + (await key('swiftpac', ['send'], 'Send only')) } })).statusCode === 403);
  ok('another company has its own feed, apart', (await api(ot, 'GET', 'status')).j.messages.length === 0);

  // a company with no keys keeps no feed
  await page('batchSave', nkAdmin, { batch: { name: 'Plain', houses: [{ key: 'ABC1', bol_reference: 'ABC1', status: 'waiting' }] } });
  ok('a company with no connection key keeps no feed', ![...mem.keys()].some(k => k.startsWith('apistatus/nokeys') || k.startsWith('apiseq/nokeys')));

  // a feed failure never stops a broker's save
  const real = STATUS.record; STATUS.record = async () => { throw new Error('store hiccup'); };
  const sv = await save(H => { H[0].status = 'ready'; });
  STATUS.record = real;
  ok('a broker save still goes through when the feed fails', sv.code === 200 && (await B()).houses[0].status === 'ready');
  ok('and the failure is noted for checking', [...mem.keys()].some(k => k.startsWith('apistatus-lag/swiftpac/')));

  // many saves at once: numbers never repeat
  await Promise.all([0, 1, 2, 3].map(i => api(ct, 'POST', 'manifests', manifest({ id: 'P' + i, master: '999-2222222' + i, houses: [house(10 + i * 3), house(11 + i * 3), house(12 + i * 3)] }))));
  const af = (await api(pp, 'GET', 'status?limit=1000')).j.messages.map(m => m.seq);
  ok('saves at the same moment never share a number', new Set(af).size === af.length && af.length >= 34, af.length + ' ' + (af.length - new Set(af).size));

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
