// Trial accounts: 14 days, 5 single entries, 2 batches (10 exported entries each, picked by the broker),
// photo readings 10 single / 30 per batch / 70 in all, entry files only with every stop cleared.
// Run: node tests/trial.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'trial-test';
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
let reads = 0; gl.readDocuments = async () => { reads++; return { invoice: { number: 'X' } }; };   // no AI calls in the test
const A = require('../netlify/functions/greenlane-auth.js');
const { handler } = require('../netlify/functions/greenlane.js');
const st = gl.store(fakeStore);
let SESS = null;
const call = async (action, body, q = {}, owner = false) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: owner || !SESS ? { 'x-gl-pass': 'owner-test' } : { 'x-gl-session': SESS }, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const draft = (n = 1) => { const d = { invoice: { number: 'INV-' + n, date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'AMAZON.COM', country: 'US' }, buyer: { name: 'JOHN SMITH' }, charges: {}, lines: [{ description: 'Phone cases', quantity: 12, unit: 'EA', unit_price: 4, amount: 48, origin: 'CN', net_kg: 2 }, { description: 'Claw hammer', quantity: 2, unit: 'EA', unit_price: 9, amount: 18, origin: 'CN' }] },
  transport: { kind: 'awb', identity: 'CARIBBEAN AIRLINES', nationality: 'TT', number: 'BQN25' + String(n).padStart(2, '0'), from: 'Aguadilla', pieces: 1, gross_kg: 12, freight: 48 }, manifest: { manifest_ref: '2026 38', bol_reference: 'BQN25' + String(n).padStart(2, '0'), packages: 1, package_code: 'BX', gross_kg: 12, location_code: 'AIACS', bol_nature: '23' },
  consigneeCode: 'C0000006', exchangeRate: 2.717, acks: {}, overrides: {}, items: [{ code: '39269090900', source: 'broker', confidence: 1 }, { code: '82052000000', source: 'broker', confidence: 1 }] };
  const p = gl.prepare(d); for (const c of p.checks) if (c.level === 'check' && c.ack) d.acks[c.id] = true; return d; };
const img = { image: { name: 'inv.jpg', mediaType: 'image/jpeg', data: 'AAAA' } };

(async () => {
  const owner = await A.identify({ headers: { 'x-gl-pass': 'owner-test' } }, st, gl);
  const o = await A.createOrg(st, owner, { name: 'West Test Freight', plan: 'trial' });
  const days = (Date.parse(o.org.trialEnds) - Date.now()) / 864e5;
  ok('a trial company gets 14 days', days > 13.9 && days <= 14);
  const u = await A.createUser(st, owner, { org: o.org.id, email: 'ops@west.test', name: 'Ops', role: 'admin' });
  await A.changePassword(st, { email: 'ops@west.test', role: 'admin' }, u.tempPassword, 'a-long-test-password');
  SESS = (await A.signIn(st, 'ops@west.test', 'a-long-test-password')).token;

  let L = await call('login');
  ok('sign-in reports the trial and its limits', L.trial && L.trial.trial && L.trial.limits.singles === 5 && L.trial.limits.batches === 2 && L.trial.limits.perBatch === 10 && L.trial.limits.photosTotal === 70 && !L.trial.ended, JSON.stringify(L.trial));

  // single entries: checks and duty as normal, the file only through trialExport
  const p = await call('prepare', { draft: draft(1) });
  ok('a trial sees the checks and duty', p.ready && p.assessment && p.assessment.totalDue > 0);
  ok('but prepare gives no entry file', p.xml === null && p.trialLocked === true);
  ok('an unsaved entry cannot be exported', (await call('trialExport', { id: 'nope' })).status === 404);
  const ids = [];
  for (let n = 1; n <= 6; n++) ids.push((await call('save', { entry: { draft: draft(n), status: 'draft' } })).id);
  let x = await call('trialExport', { id: ids[0] });
  ok('the first export gives the entry file', x.status === 200 && /<\?xml|<ASYCUDA|<Assessment/i.test(x.xml || '') && x.trial.used.singles === 1, x.error);
  x = await call('trialExport', { id: ids[0] });
  ok('downloading the same entry again is free', x.status === 200 && x.trial.used.singles === 1);
  for (let i = 1; i < 5; i++) x = await call('trialExport', { id: ids[i] });
  ok('five single entries export', x.status === 200 && x.trial.used.singles === 5);
  x = await call('trialExport', { id: ids[5] });
  ok('the sixth is held, with the consultation link', x.status === 403 && x.trialLimit && /5 single entries/.test(x.error) && /^mailto:/.test(x.consult));
  ok('an already-exported entry still downloads after the limit', (await call('trialExport', { id: ids[2] })).status === 200);
  const dStop = draft(9); dStop.items[0].code = '04069000000';   // a parent tariff line: a stop
  const sid = (await call('save', { entry: { draft: dStop, status: 'draft' } })).id;
  x = await call('trialExport', { id: sid });
  ok('an entry with a stop is not exported in the trial', x.status === 400 && /stop/.test(x.error), x.error);

  // batches: 2, each exports 10 of the broker's choosing
  const houses = Array.from({ length: 12 }, (_, i) => ({ key: 'H' + i, bol_reference: 'BQN25' + String(i + 1).padStart(2, '0'), consignee: 'CUSTOMER ' + i, status: 'waiting' }));
  const b1 = await call('batchSave', { batch: { name: 'One', houses } });
  const b2 = await call('batchSave', { batch: { name: 'Two', houses: houses.slice(0, 2) } });
  ok('two batches can be started', b1.status === 200 && b2.status === 200);
  const b3 = await call('batchSave', { batch: { name: 'Three', houses } });
  ok('a third batch is refused', b3.status === 403 && b3.trialLimit && /2 batches/.test(b3.error));
  ok('an existing batch still saves', (await call('batchSave', { batch: { id: b1.id, name: 'One renamed', houses } })).status === 200);
  for (const h of houses) await call('save', { entry: { draft: draft(Number(h.key.slice(1)) + 1), status: 'draft', batch: { id: b1.id, key: h.key }, batchStatus: 'ready' } });
  const pick = ['H11', 'H10', 'H9', 'H8', 'H7', 'H6', 'H5', 'H4', 'H3', 'H2'];
  let bx = await call('batchXml', { id: b1.id, keys: pick });
  ok('the ten picked entries export (not the first ten)', bx.files.filter(f => f.xml).length === 10 && bx.files.every(f => pick.includes(f.key)) && bx.trial.used.perBatch[b1.id] === 10, JSON.stringify(bx.files.map(f => [f.key, !!f.xml, f.locked])));
  bx = await call('batchXml', { id: b1.id });
  ok('asking for all: the ten already exported come again, the rest are locked', bx.files.filter(f => f.xml).length === 10 && bx.files.filter(f => f.locked).map(f => f.key).sort().join() === 'H0,H1' && bx.trial.used.perBatch[b1.id] === 10);
  x = await call('trialExport', { id: (await call('batchGet', null, { id: b1.id })).houses.find(h => h.key === 'H0').entryId });
  ok('opening a locked batch entry on its own does not get round the cap', x.status === 403 && /per batch/.test(x.error));

  // photo readings
  for (let i = 0; i < 10; i++) await call('read', { ...img, trial: { kind: 'single' } });
  let r = await call('read', { ...img, trial: { kind: 'single' } });
  ok('ten single-entry photos read, the eleventh is held', reads === 10 && r.status === 403 && /single entries/.test(r.error));
  r = await call('read', { ...img, trial: { kind: 'batch', batch: 'nobatch' } });
  ok('batch photos need a saved trial batch', r.status === 403 && /Save the batch/.test(r.error));
  for (let i = 0; i < 30; i++) await call('read', { ...img, trial: { kind: 'batch', batch: b1.id } });
  r = await call('read', { ...img, trial: { kind: 'batch', batch: b1.id } });
  ok('thirty photos per batch', reads === 40 && r.status === 403 && /This batch/.test(r.error));
  for (let i = 0; i < 30; i++) await call('read', { ...img, trial: { kind: 'batch', batch: b2.id } });
  r = await call('read', { ...img, trial: { kind: 'batch', batch: b2.id } });
  ok('seventy photos in all', reads === 70 && r.status === 403 && /70 photo/.test(r.error), r.error);
  ok('a reading with no context counts as a single entry (cannot dodge the caps)', (await call('read', img)).status === 403);

  // the offline engine (it can make entry files) is not a public file, and a trial can't fetch it
  const fs = require('fs'), path = require('path');
  ok('the engine is not in the public site', !fs.existsSync(path.join(__dirname, '../public/greenlane/engine.js')));
  const eng = async (owner) => handler({ httpMethod: 'GET', queryStringParameters: { action: 'engine' }, headers: owner ? { 'x-gl-pass': 'owner-test' } : SESS ? { 'x-gl-session': SESS } : {}, body: null });
  let er = await eng(); ok('a trial company cannot fetch the engine', er.statusCode === 403 && /Enterprise/.test(er.body));
  const keep = SESS; SESS = null; er = await eng(); ok('nobody signed in cannot fetch the engine', er.statusCode === 401); SESS = keep;
  er = await eng(true); ok('Green Lane\'s admin gets the engine', er.statusCode === 200 && /GreenLaneEngine/.test(er.body) && /javascript/.test(er.headers['Content-Type']));
  await A.updateOrg(st, owner, { id: o.org.id, plan: 'enterprise' }); er = await eng();
  ok('an Enterprise company gets the engine', er.statusCode === 200 && er.body.length > 1e6);
  await A.updateOrg(st, owner, { id: o.org.id, offlineDays: 0 }); er = await eng();
  ok('offline turned off for the company: no engine', er.statusCode === 403);
  await A.updateOrg(st, owner, { id: o.org.id, plan: 'trial', offlineDays: 3 });

  // the trial ends
  const org = await st.get('auth/org/' + o.org.id); org.trialEnds = new Date(Date.now() - 1000).toISOString(); await st.set('auth/org/' + o.org.id, org);
  L = await call('login');
  ok('sign-in shows the trial has ended', L.trial.ended === true);
  r = await call('trialExport', { id: ids[0] });
  ok('after the end nothing is exported', r.status === 403 && /trial ended/.test(r.error));
  ok('after the end no batch is saved', (await call('batchSave', { batch: { id: b1.id, houses } })).status === 403);
  ok('after the end entries can still be looked at', (await call('list')).entries.length >= 6 && (await call('get', null, { id: ids[0] })).id === ids[0]);
  await A.updateOrg(st, owner, { id: o.org.id, trialDays: 7 });
  L = await call('login');
  ok('the owner extends the trial', !L.trial.ended && (Date.parse(L.trial.ends) - Date.now()) / 864e5 > 6.9);
  ok('what was used is kept when extended', L.trial.used.singles === 5 && L.trial.used.photos.total === 70);

  // other plans and the owner are not limited
  await A.updateOrg(st, owner, { id: o.org.id, plan: 'monthly' });
  const pm = await call('prepare', { draft: draft(1) });
  ok('a paying company gets the entry file from prepare', !!pm.xml && !pm.trialLocked);
  ok('and no trial status', (await call('login')).trial === null);
  ok('the owner is never limited', !!(await call('prepare', { draft: draft(1) }, {}, true)).xml);
  await A.updateOrg(st, owner, { id: o.org.id, plan: 'trial' });
  L = await call('login');
  ok('back on a trial while one is still running keeps its end date', L.trial && !L.trial.ended && (Date.parse(L.trial.ends) - Date.now()) / 864e5 < 7.1);
  const mon = await A.monitor(st, owner);
  ok('the monitor shows when a trial ends', !!mon.companies.find(c => c.id === o.org.id).trialEnds);

  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
