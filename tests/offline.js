// Offline mode: the browser engine gives the server's answers; the offline licence can't be extended and runs out;
// the page's offline layer works with no connection and locks when the licence ends or the clock is turned back;
// work done offline syncs and is counted. Run: node tests/offline.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'offline-test';
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const root = path.join(__dirname, '..');

// stand-in for Netlify Blobs so the real handler runs
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const L = require('../netlify/functions/greenlane-local.js'), A = require('../netlify/functions/greenlane-auth.js');
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}, h = { 'x-gl-pass': 'owner-test' }) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };

// the browser engine, loaded with no file system and no Node modules
const engineSrc = fs.readFileSync(path.join(root, 'netlify/functions/greenlane-data/engine.js'), 'utf8');
const box = { console }; box.globalThis = box; vm.createContext(box); vm.runInContext(engineSrc, box);
const E = box.GreenLaneEngine;

(async () => {
  // --- the shipped engine is the current code
  const fn = path.join(root, 'netlify/functions'), files = ['svg-tariff-hs2022.json', 'hs2022-desc.json', 'codes.json', 'svg-cpc-rules.json', 'svg-cpc.json', 'svg-tariff-asycuda.json', 'svg-vehicles.json', 'svg-tariff-orders.json', 'svg-tariff-online.json', 'currencies.json'];
  const src = ['greenlane-core.js', 'greenlane-calc.js', 'greenlane-sad.js', 'greenlane-local.js', 'greenlane-match.js', 'greenlane-vehicle.js'].map(f => fs.readFileSync(path.join(fn, f), 'utf8')).join('\n');
  const want = crypto.createHash('sha256').update(src + files.map(f => fs.readFileSync(path.join(fn, 'greenlane-data', f), 'utf8')).join('')).digest('hex').slice(0, 12);
  const shipped = JSON.parse(fs.readFileSync(path.join(root, 'public/greenlane/engine-version.json'), 'utf8')).version;
  ok('engine.js matches the current engine (rebuild with node tools/greenlane-offline/build.js)', E && E.version === want && shipped === want, `engine ${E && E.version}, file ${shipped}, code ${want}`);

  // --- same answers as the server
  const samples = [];
  const Lx = (d, q, a, o, kg, part) => ({ description: d, quantity: q, unit: 'EA', amount: a, origin: o, net_kg: kg, ...(part !== undefined ? { part } : {}) });
  samples.push({ consigneeCode: 'C0001007', invoice: { number: 'A / B', currency: 'USD', incoterm: 'FOB', seller: { name: 'S', country: 'US' }, buyer: { name: 'B' }, charges: {}, parts: [{ number: 'A', charges: { internal_freight: 97.45 } }, { number: 'B', charges: { other: 34 } }],
    lines: [Lx('Bread', 1, 24.43, 'US', 321, 0), Lx('Cheese', 1, 52.11, 'DE', 200, 0), Lx('Bananas', 218, 654, 'CN', 240.54, 1), Lx('Beer 24 x 330ml', 10, 300, 'TT', 80, 1)] },
    transport: { kind: 'awb', number: 'BQN2503', from: 'Aguadilla', pieces: 5, gross_kg: 2000, freight: 1220 }, manifest: { manifest_ref: '2026 38', bol_reference: 'BQN2503', packages: 5, gross_kg: 2000, location_code: 'ARGYLE AIR CARGO SHED', bol_nature: '23' },
    exchangeRate: 2.717, acks: {}, overrides: {}, items: ['19059090000', '04069000900', '08039011000', '22030010200'].map(code => ({ code })) });
  const s2 = JSON.parse(JSON.stringify(samples[0])); Object.assign(s2.items[1], { cpc: '4300', nationalProcedure: 'A03', ref: 'R1' }); s2.procedure = {}; samples.push(s2);
  const s3 = JSON.parse(JSON.stringify(samples[0])); delete s3.invoice.parts; s3.invoice.lines.forEach(l => delete l.part); s3.invoice.charges = { external_freight: 50 }; s3.transport.freight = null; s3.invoice.currency = 'TTD'; s3.exchangeRate = 0.4313; samples.push(s3);
  for (const [i, d] of samples.entries()) {
    const a = JSON.stringify(L.localAction('prepare', { draft: JSON.parse(JSON.stringify(d)) })), b = JSON.stringify(E.localAction('prepare', { draft: JSON.parse(JSON.stringify(d)) }, {}));
    ok(`browser prepare = server prepare (sample ${i + 1}: checks, duty, XML)`, a === b && JSON.parse(a).xml.length > 1000, a === b ? '' : 'differs');
  }
  for (const [act, q] of [['tariff', { q: 'paint brushes' }], ['tariff', { q: '8205' }], ['place', { q: 'aguadilla' }], ['procList', { q: '4300 agriculture' }], ['codes', {}]])
    ok(`browser ${act} ${q.q || ''} = server`, JSON.stringify(L.localAction(act, {}, q)) === JSON.stringify(E.localAction(act, {}, q)));
  ok('browser note = server note', JSON.stringify(L.localAction('note', { draft: samples[0], i: 1 })) === JSON.stringify(E.localAction('note', { draft: samples[0], i: 1 }, {})));

  // --- the offline licence
  await A.createOrg(gl.store(fakeStore), { role: 'owner' }, { name: 'West Test' });
  const who = { email: 'clerk@west.test', name: 'Clerk', org: 'west-test', orgName: 'West Test', role: 'broker' };
  const st = gl.store(fakeStore);
  const l0 = await A.offlineLicence(st, who);
  ok('licence: a company not on an Enterprise plan gets none', l0.disabled === true && /Enterprise/.test(l0.reason));
  await A.updateOrg(st, { role: 'owner' }, { id: 'west-test', offlineDays: 7 });
  ok('licence: offline days alone do not unlock it', (await A.offlineLicence(st, who)).disabled === true);
  await A.updateOrg(st, { role: 'owner' }, { id: 'west-test', plan: 'enterprise-box' });
  ok('licence: Enterprise + Green Lane Box gets it', (await A.offlineLicence(st, who)).days === 7);
  await A.updateOrg(st, { role: 'owner' }, { id: 'west-test', plan: 'enterprise' });
  const o = await st.get('auth/org/west-test'); delete o.offlineDays; await st.set('auth/org/west-test', o);
  const l1 = await A.offlineLicence(st, who), p1 = A.readOfflineLicence(l1.licence);
  ok('licence: Enterprise (cloud) gets the default 3 days', l1.days === 3 && Math.abs(p1.exp - Date.now() - 3 * 864e5) < 5000);
  ok('licence: names the person and company', p1.e === 'clerk@west.test' && p1.o === 'west-test' && p1.on === 'West Test');
  const [d1, sg1] = l1.licence.split('.'), forged = Buffer.from(JSON.stringify({ ...p1, exp: p1.exp + 365 * 864e5 })).toString('base64url') + '.' + sg1;
  ok('licence: extending it breaks the signature', A.readOfflineLicence(forged) === null);
  const k = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }); const own = Buffer.from(JSON.stringify(p1)).toString('base64url');
  ok('licence: one signed with another key is refused', A.readOfflineLicence(own + '.' + crypto.sign('sha256', Buffer.from(own), { key: k.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')) === null);
  await A.updateOrg(st, { role: 'owner' }, { id: 'west-test', offlineDays: 7 });
  ok('licence: the company setting decides the days', (await A.offlineLicence(st, who)).days === 7);
  await A.updateOrg(st, { role: 'owner' }, { id: 'west-test', offlineDays: 0 });
  ok('licence: 0 days means no offline use', (await A.offlineLicence(st, who)).disabled === true);
  await A.updateOrg(st, { role: 'owner' }, { id: 'west-test', offlineDays: 99 });
  ok('licence: capped at 30 days', (await A.offlineLicence(st, who)).days === 30);
  await A.updateOrg(st, { role: 'owner' }, { id: 'west-test', offlineDays: 3 });
  // the browser checks it with the public key alone (Web Crypto, as the page does)
  const pubKey = await crypto.webcrypto.subtle.importKey('jwk', { ...l1.pub, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  ok('licence: the page can verify it with the public key', await crypto.webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, Buffer.from(sg1, 'base64url'), new TextEncoder().encode(d1)));

  // --- the page's own offline layer, run with no connection
  const page = fs.readFileSync(path.join(root, 'public/greenlane/index.html'), 'utf8');
  const block = page.slice(page.indexOf('const OFF = { online: null }'), page.indexOf("if ('serviceWorker' in navigator)"));
  const store = new Map(), badge = { textContent: '', classList: { add() {}, remove() {}, contains: () => true } };
  const P = { console, JSON, Date, Math, Object, Array, String, Number, Promise, Error, URLSearchParams, TextEncoder, TextDecoder, Uint8Array, atob: s => Buffer.from(s, 'base64').toString('binary'), crypto: crypto.webcrypto,
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    window: { addEventListener() {}, GreenLaneEngine: E }, setInterval() {}, setTimeout, navigator: { onLine: false }, document: { head: { appendChild() {} }, createElement: () => ({}) },
    $: () => badge, WHO: null, api: async () => { throw new Error('offline'); }, loadList() {} };
  P.globalThis = P; vm.createContext(P);
  vm.runInContext(block.replace(/^const |\nconst /g, m => m.replace('const', 'var')).replace(/\nasync function /g, '\nvar _f; async function ') + '\n;this.offlineApi = offlineApi; this.offLS = offLS; this.offQueue = offQueue;', P);
  const offApi = (a, b, q) => P.offlineApi(a, b, q);
  let err = await offApi('prepare', { draft: samples[0] }).catch(e => e.message);
  ok('no licence on the computer: says to sign in online once', /isn't set up on this computer/.test(err), err);
  P.offLS.set('lic', { licence: l1.licence, pub: l1.pub });
  const lg = await offApi('login');
  ok('offline sign-in from the licence', lg.offline && lg.who.email === 'clerk@west.test' && lg.who.orgName === 'West Test');
  const pr = await offApi('prepare', { draft: JSON.parse(JSON.stringify(samples[0])) });
  ok('offline: duty and XML work', pr.ready && pr.assessment.totalDue > 0 && /<ASYCUDA/.test(pr.xml));
  ok('offline: tariff search works', (await offApi('tariff', null, '&q=paint%20brushes')).lines.length > 0);
  err = await offApi('read', { image: {} }).catch(e => e.message);
  ok('offline: reading documents says it needs the connection', /reading documents needs it/.test(err), err);
  const sv = await offApi('save', { entry: { draft: samples[0], totalDue: pr.assessment.totalDue, batch: { id: 'bX', key: 'BQN2503' }, batchStatus: 'ready' } });
  await offApi('logExport', { invoice: 'A / B', lines: 4, totalDue: pr.assessment.totalDue, layout: 'asycuda' });
  ok('offline: save is kept on this computer', sv.offline && P.offQueue().entries[sv.id]);
  const ls = await offApi('list');
  ok('offline: the entry shows in the list as saved offline', ls.entries.some(e => e.id === sv.id && e.status === 'saved offline'));
  ok('offline: it opens again', (await offApi('get', null, '&id=' + sv.id)).draft.invoice.number === 'A / B');
  // the clock turned back
  P.offLS.set('seen', Date.now() + 3600e3);
  err = await offApi('prepare', { draft: samples[0] }).catch(e => e.message);
  ok("offline: locks if the computer's clock goes back", /clock has gone back/.test(err), err);
  P.offLS.set('seen', 0);
  // the licence runs out
  const realNow = Date.now; P.Date = class extends Date { static now() { return realNow() + 4 * 864e5; } };
  err = await offApi('prepare', { draft: samples[0] }).catch(e => e.message);
  ok('offline: stops when the licence has ended', /offline access on this computer ended/.test(err), err);
  P.Date = Date;
  // a tampered licence on the computer
  P.offLS.set('lic', { licence: forged, pub: l1.pub });
  err = await offApi('prepare', { draft: samples[0] }).catch(e => e.message);
  ok('offline: a tampered licence is refused', /not valid/.test(err), err);

  // --- back online: the sync
  const sb = await call('batchSave', { batch: { name: 'T', houses: [{ key: 'BQN2503', bol_reference: 'BQN2503', status: 'waiting' }] } });
  const Q = P.offQueue(); const entries = Object.values(Q.entries).map(x => ({ entry: { ...x.entry, batch: { id: sb.id, key: 'BQN2503' } }, at: x.at, localId: x.entry.id }));
  const sy = await call('offlineSync', { entries, events: [...Q.events, { action: 'signin', at: 'x' }] });
  ok('sync: the offline entry is saved on the server', sy.ok && sy.saved.length === 1 && !!(await call('get', null, { id: sy.saved[0].id })).draft);
  ok('sync: its batch waybill is marked', (await call('batchGet', null, { id: sb.id })).houses[0].status === 'ready');
  ok('sync: only allowed activity is logged', sy.events === 1);
  const mon = await call('adminMonitor', {});
  const main = mon.companies.find(c => c.id === 'main');
  ok('sync: the offline download counts in the Monitor, with the sync time', main && main.xmlExports === 1 && !!main.lastOffline, JSON.stringify(main));
  ok("the licence comes from the server action (Green Lane's own admin keeps offline use)", !!(await call('offline', {})).licence);
  const wt = mon.companies.find(c => c.id === 'west-test');
  ok('the Monitor shows the plan and its offline days', wt && wt.plan === 'enterprise' && wt.offlineAllowed === true && wt.offlineDays === 3, JSON.stringify(wt));
  await A.updateOrg(st, { role: 'owner' }, { id: 'west-test', plan: 'monthly' });
  const wt2 = (await call('adminMonitor', {})).companies.find(c => c.id === 'west-test');
  ok('moved off Enterprise: no offline days', wt2.offlineAllowed === false && wt2.offlineDays === 0 && (await A.offlineLicence(st, who)).disabled === true);

  console.log(out.join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log(out.join('\n')); console.error(e); process.exit(1); });
