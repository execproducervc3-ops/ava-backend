// Green Lane Entry API: POST /entry/v1/manifests through the real API handler, and the batch it makes opened through the entry pages' handler.
// Run: node tests/entry-api.js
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
const API = require('../netlify/functions/greenlane-entry-api.js');
const st = gl.store(require('@netlify/blobs').getStore);
const owner = { email: 'owner', org: 'main', role: 'owner' };
const send = async (key, body, { path = '/entry/v1/manifests', method = 'POST', raw, b64 } = {}) => {
  let b = raw !== undefined ? raw : JSON.stringify(body); if (b64) b = Buffer.from(b).toString('base64');
  const r = await API.handler({ httpMethod: method, path, headers: key ? { authorization: 'Bearer ' + key } : {}, body: b, isBase64Encoded: !!b64 });
  return { code: r.statusCode, j: JSON.parse(r.body || '{}') };
};
const page = async (action, sess, body, q = {}) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers: sess, body: body ? JSON.stringify(body) : null }); return { code: r.statusCode, j: JSON.parse(r.body) }; };
const house = (n, extra = {}) => ({ waybill: 'SPXT' + (43000 + n), line: n, consignee: 'Customer ' + n, suite: 'SPX ' + (1800 + n), phone: '+1 784 555 0' + String(100 + n), shipper: 'Riverbend Online Market', pieces: 1, packageCode: 'BX', kg: 1.5, goods: 'Running shoes', value: 64, currency: 'USD', valueSource: 'prealert', ...extra });
const manifest = (extra = {}) => ({ format: 'house-manifest', version: 1, id: 'K7NQ2WX4', sentAt: '2027-01-20T18:05:00Z', company: 'swiftpac', mode: 'air', master: '999-55501283', carrier: '99', voyage: 'SPX 502', date: '2027-01-21', loading: 'USMIA', office: 'VCAIA', masterTotals: { pieces: 3, kg: 4.5 }, houses: [house(1), house(2), house(3)], ...extra });

(async () => {
  for (const [id, plan] of [['swiftpac', 'enterprise'], ['other', 'enterprise'], ['small', 'per-entry'], ['tryit', 'trial']]) await st.set('auth/org/' + id, { id, name: id, plan, active: true, trialEnds: plan === 'trial' ? new Date(Date.now() + 864e5).toISOString() : undefined });
  const key = async (org, scopes, label = 'Cargotrack') => (await KEYS.create(st, owner, { org, label, scopes })).key;
  const sp = await key('swiftpac', ['send', 'read']), spRead = await key('swiftpac', ['read'], 'Pickup Pal'), ot = await key('other', ['send']), sm = await key('small', ['send']), tr = await key('tryit', ['send']);
  const broker = (await (async () => { await st.set('auth/user/b@sp.test', { email: 'b@sp.test', org: 'swiftpac', role: 'broker', name: 'Broker', active: true, tokenVersion: 0, sid: null }); return { 'x-gl-session': A.makeToken({ email: 'b@sp.test', org: 'swiftpac', role: 'broker', name: 'Broker', tokenVersion: 0, sid: null }) }; })());

  // who may call
  ok('no key: 401', (await send(null, manifest())).code === 401);
  ok('a made-up key: 401', (await send('gl_live_' + 'a'.repeat(32), manifest())).code === 401);
  const ro = await send(spRead, manifest());
  ok('a read-only key cannot send manifests', ro.code === 403 && /send manifests/.test(ro.j.error), JSON.stringify(ro.j));
  const pl = await send(sm, manifest());
  ok('a company not on an Enterprise plan is told so', pl.code === 403 && pl.j.enterprise, JSON.stringify(pl.j));

  // the first send
  const r1 = await send(sp, manifest());
  ok('a good manifest makes a batch: 201', r1.code === 201 && r1.j.ok && r1.j.created && r1.j.houses === 3 && /^x[0-9a-f]{14}$/.test(r1.j.batchId), JSON.stringify(r1.j));
  ok('it answers with a link to open the batch', r1.j.link === 'https://askvincy.com/greenlane/?batch=' + r1.j.batchId);
  ok('totals add up, so no warnings', r1.j.warnings.length === 0, JSON.stringify(r1.j.warnings));
  const g1 = await page('batchGet', broker, null, { id: r1.j.batchId });
  const b1 = g1.j;
  ok('a broker at the company opens the batch in Green Lane', g1.code === 200 && b1.id === r1.j.batchId && b1.houses.length === 3, JSON.stringify(g1.j).slice(0, 300));
  ok('the batch is named from the flight and master', b1.name === 'SPX 502 · 999-55501283' && b1.flight === 'SPX 502' && b1.mode === 'air');
  const h1 = b1.houses[0];
  ok('a house waybill carries what the entry needs', h1.bol_reference === 'SPXT43001' && h1.master_bol === '999-55501283' && h1.kind === 'awb' && h1.consignee === 'CUSTOMER 1' && h1.account === 'SPX 1801' && h1.packages === 1 && h1.package_code === 'BX' && h1.gross_kg === 1.5 && h1.description === 'RUNNING SHOES' && h1.value === 64 && h1.value_currency === 'USD' && h1.office === 'VCAIA' && h1.departure_code === 'USMIA' && h1.status === 'waiting', JSON.stringify(h1));
  ok('and where it came from', h1.from.kind === 'api' && h1.from.valueSource === 'prealert' && b1.source.manifestId === 'K7NQ2WX4' && b1.source.label === 'Cargotrack');
  const L = await page('batchList', broker);
  ok('it is in the company batch list', L.j.batches.some(x => x.id === r1.j.batchId && x.houses === 3));
  const O = await page('outstanding', broker);
  ok('and its waybills are outstanding', O.j.total === 3 || O.j.rows.length === 3, JSON.stringify(O.j).slice(0, 200));

  // sending again
  const r2 = await send(sp, manifest({ sentAt: '2027-01-20T19:00:00Z' }));
  ok('sending the same id again updates the same batch: 200', r2.code === 200 && !r2.j.created && r2.j.batchId === r1.j.batchId, JSON.stringify(r2.j));
  ok('and does not make a second batch', (await page('batchList', broker)).j.batches.length === 1);
  const r3 = await send(sp, manifest({ sentAt: '2027-01-20T17:00:00Z' }));
  ok('an older copy arriving late is refused (409), the newer one stands', r3.code === 409, JSON.stringify(r3.j));

  // work already done on a waybill is never undone by the sender
  const b2 = (await page('batchGet', broker, null, { id: r1.j.batchId })).j;
  b2.houses[0].entryId = 'e123'; b2.houses[0].status = 'ready'; b2.houses[0].totalDue = 88.4; b2.houses[1].entryId = 'e456'; b2.houses[1].status = 'draft';
  await page('batchSave', broker, { batch: b2 });
  const r4 = await send(sp, manifest({ sentAt: '2027-01-20T20:00:00Z', houses: [house(1, { consignee: 'Natasha Quashie', kg: 1.4 }), house(3), house(4, { pieces: 2 })] }));
  const b4 = (await page('batchGet', broker, null, { id: r1.j.batchId })).j, by = k => b4.houses.find(h => h.bol_reference === k);
  ok('the sender can correct a waybill', by('SPXT43001').consignee === 'NATASHA QUASHIE' && by('SPXT43001').gross_kg === 1.4);
  ok('its entry, stage and amount due stay as Green Lane has them', by('SPXT43001').entryId === 'e123' && by('SPXT43001').status === 'ready' && by('SPXT43001').totalDue === 88.4, JSON.stringify(by('SPXT43001')));
  ok('a waybill left out of the new copy, with work on it, is kept and marked', by('SPXT43002') && by('SPXT43002').entryId === 'e456' && by('SPXT43002').from.dropped && r4.j.warnings.some(w => /no longer in this manifest/.test(w.message)), JSON.stringify(r4.j.warnings));
  ok('a new waybill is added', by('SPXT43004') && by('SPXT43004').status === 'waiting');
  ok('the totals warning names the difference', r4.j.warnings.some(w => w.path === 'masterTotals.pieces' && /says 3 pieces/.test(w.message)), JSON.stringify(r4.j.warnings));
  const r5 = await send(sp, manifest({ sentAt: '2027-01-20T21:00:00Z', houses: [house(1), house(2), house(3)] }));
  const b5 = (await page('batchGet', broker, null, { id: r1.j.batchId })).j;
  ok('a waybill left out with no work on it is simply dropped', !b5.houses.some(h => h.bol_reference === 'SPXT43004') && b5.houses.length === 3, JSON.stringify(b5.houses.map(h => h.bol_reference)));

  // checks on the message
  const bad = await send(sp, { format: 'house-manifest', version: 1, id: 'B1', sentAt: 'yesterday', mode: 'boat', master: '', voyage: '', date: '21/01/2027', loading: 'Miami FL', office: 'VCAIAX', houses: [{ waybill: 'A1', pieces: 0, kg: -1, packageCode: 'BOX', value: 'lots', freight: 5, freightCurrency: 'DOLLARS' }, { waybill: 'a-1', consignee: 'X', pieces: 1, kg: 1, goods: 'g', packageCode: 'BX' }] });
  const paths = (bad.j.problems || []).map(p => p.path);
  ok('a bad manifest is refused with every problem listed, nothing saved', bad.code === 400 && ['sentAt', 'mode', 'master', 'voyage', 'date', 'loading', 'office', 'houses[0].consignee', 'houses[0].pieces', 'houses[0].kg', 'houses[0].goods', 'houses[0].packageCode', 'houses[0].value', 'houses[0].freightCurrency', 'houses[1].waybill'].every(p => paths.includes(p)), JSON.stringify(paths));
  ok('the same waybill twice is caught (A1 and a-1)', (bad.j.problems || []).some(p => p.path === 'houses[1].waybill' && /houses\[0\]/.test(p.message)));
  ok('nothing was saved from it', (await page('batchList', broker)).j.batches.length === 1);
  ok('version 2 is not accepted yet', (await send(sp, manifest({ version: 2 }))).j.problems.some(p => p.path === 'version' && /isn't supported/.test(p.message)));
  ok('air needs the airline code', (await send(sp, manifest({ carrier: '' }))).j.problems.some(p => p.path === 'carrier'));
  ok('no houses at all is refused', (await send(sp, manifest({ houses: [] }))).code === 400);
  ok('broken JSON is refused', (await send(sp, null, { raw: '{"format":' })).code === 400);
  ok('a body that is not an object is refused', (await send(sp, [1, 2])).code === 400);
  ok('a base64 body (as Netlify can send it) is read', (await send(sp, manifest({ id: 'B64', sentAt: '2027-01-22T10:00:00Z' }), { b64: true })).code === 201);
  ok('too large is refused with 413', (await send(sp, null, { raw: ' '.repeat(4 * 1024 * 1024 + 1) })).code === 413);
  const nov = await send(sp, manifest({ id: 'NOVAL', sentAt: '2027-01-22T11:00:00Z', masterTotals: null, houses: [house(1, { value: null, currency: null }), house(2, { value: null, billOfSight: true })] }));
  ok('a waybill with no value is accepted with a warning', nov.code === 201 && nov.j.warnings.filter(w => /no value/.test(w.message)).length === 1, JSON.stringify(nov.j));
  const sea = await send(sp, manifest({ id: 'SEA1', mode: 'sea', carrier: '', office: 'VCKTN', voyage: 'GEEST 12', master: 'MSCU1234567', sentAt: '2027-01-22T12:00:00Z' }));
  const bs = (await page('batchGet', broker, null, { id: sea.j.batchId })).j;
  ok('sea manifests work without an airline code, as bills of lading', sea.code === 201 && bs.houses.every(h => h.kind === 'bl' && h.office === 'VCKTN'), JSON.stringify(sea.j));
  const long = await send(sp, manifest({ id: 'LONG', sentAt: '2027-01-22T13:00:00Z', masterTotals: null, houses: [house(1, { consignee: 'A'.repeat(500), goods: 'B\u0007'.repeat(300) })] }));
  const bl = (await page('batchGet', broker, null, { id: long.j.batchId })).j.houses[0];
  ok('over-long text is cut to Customs lengths, control characters dropped', bl.consignee.length === 70 && bl.description.length <= 200 && !/\u0007/.test(bl.description), bl.consignee.length + ' ' + bl.description.length);

  // companies stay apart
  const o1 = await send(ot, manifest());
  ok('another company sending the same manifest id gets its own batch', o1.code === 201 && o1.j.batchId !== r1.j.batchId, JSON.stringify(o1.j));
  ok('and SwiftPac never sees it', !(await page('batchList', broker)).j.batches.some(x => x.id === o1.j.batchId));
  const b6 = (await page('batchGet', broker, null, { id: r1.j.batchId })).j;
  ok('SwiftPac\'s batch is untouched by it', b6.houses.find(h => h.bol_reference === 'SPXT43001').entryId === 'e123');
  const o2 = await send(ot, manifest({ company: 'swiftpac', id: 'K7NQ2WX4', sentAt: '2027-01-25T00:00:00Z' }));
  ok('naming another company in the message changes nothing: the key decides', o2.j.batchId === o1.j.batchId);

  // trial: 2 batches
  ok('a trial company can send its first manifest', (await send(tr, manifest({ id: 'T1' }))).code === 201);
  ok('and its second', (await send(tr, manifest({ id: 'T2' }))).code === 201);
  const t3 = await send(tr, manifest({ id: 'T3' }));
  ok('a third is refused under the trial limit', t3.code === 403, JSON.stringify(t3.j));
  ok('updating one of its two still works', (await send(tr, manifest({ id: 'T1', sentAt: '2027-01-21T00:00:00Z' }))).code === 200);

  // routes
  ok('the function path works too', (await send(sp, manifest({ id: 'P1', sentAt: '2027-01-23T00:00:00Z' }), { path: '/.netlify/functions/greenlane-entry-api/manifests' })).code === 201);
  ok('DELETE on manifests is not allowed (405)', (await send(sp, null, { method: 'DELETE', raw: '' })).code === 405);
  ok('an unknown endpoint is 404', (await send(sp, {}, { path: '/entry/v1/nothing' })).code === 404);
  ok('OPTIONS answers for browsers', (await API.handler({ httpMethod: 'OPTIONS', path: '/entry/v1/manifests', headers: {} })).statusCode === 204);

  // a suspended company's key stops working
  await A.updateOrg(st, owner, { id: 'other', active: false });
  ok('a suspended company cannot send', (await send(ot, manifest({ sentAt: '2027-02-01T00:00:00Z' }))).code === 401);

  // it is in the activity log
  ok('each manifest is in the activity log', [...mem.keys()].some(k => k.startsWith('log/') && k.includes('~apiManifest~')));

  // many at once: the same manifest sent five times concurrently ends up as one batch
  const many = await Promise.all([0, 1, 2, 3, 4].map(i => send(sp, manifest({ id: 'BURST', sentAt: `2027-01-24T00:00:0${i}Z` }))));
  ok('five copies at once still make one batch', new Set(many.filter(x => x.j.batchId).map(x => x.j.batchId)).size === 1 && many.every(x => [200, 201, 409].includes(x.code)), JSON.stringify(many.map(x => x.code)));

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
