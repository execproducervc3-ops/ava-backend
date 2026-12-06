// Green Lane offline mode, end to end: real browser, real page, real backend handler (in-memory store), real service worker.
// Sign in online -> cut the connection -> work an entry -> reopen the page offline -> reconnect -> it syncs.
// Run: NODE_PATH=$(npm root -g) node tools/ui-smoke/offline-e2e.cjs
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'offline-e2e';
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..', '..'), PUB = path.join(ROOT, 'public');
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve(path.join(ROOT, 'node_modules/@netlify/blobs')); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require(path.join(ROOT, 'netlify/functions/greenlane-core.js')); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const L = require(path.join(ROOT, 'netlify/functions/greenlane-local.js'));
const { handler } = require(path.join(ROOT, 'netlify/functions/greenlane.js'));
let pass = 0, fail = 0; const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log((c ? 'ok   ' : 'FAIL ') + n + (c || !i ? '' : ' — ' + String(i).slice(0, 300))); };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
let down = false; const seen = [];
const srv = http.createServer(async (q, r) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname.startsWith('/.netlify/functions/')) {
    if (down) return q.socket.destroy();
    const chunks = []; for await (const c of q) chunks.push(c);
    const action = u.searchParams.get('action'); seen.push(action);
    if (!u.pathname.endsWith('/greenlane')) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end('{}'); }
    try { const out = await handler({ httpMethod: q.method, queryStringParameters: Object.fromEntries(u.searchParams), headers: q.headers, body: Buffer.concat(chunks).toString() || null });
      r.writeHead(out.statusCode, out.headers || { 'content-type': 'application/json' }); r.end(out.body); } catch (e) { r.writeHead(500); r.end(JSON.stringify({ error: e.message })); }
    return;
  }
  if (down) return q.socket.destroy();
  let f = path.join(PUB, decodeURIComponent(u.pathname)); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!f.startsWith(PUB) || !fs.existsSync(f)) { r.writeHead(404); return r.end('no'); }
  r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
});
const Lx = (d, q, a, o, kg) => ({ description: d, quantity: q, unit: 'EA', amount: a, origin: o, net_kg: kg });
const draft = { consigneeCode: 'C0001007', invoice: { number: 'INV-OFF-1', currency: 'USD', incoterm: 'FOB', seller: { name: 'Seller Inc', country: 'US' }, buyer: { name: 'Offline Importer Ltd' }, charges: { external_freight: 50 },
  lines: [Lx('Bread', 1, 24.43, 'US', 321), Lx('Cheese', 1, 52.11, 'DE', 200), Lx('Beer 24 x 330ml', 10, 300, 'TT', 80)] },
  transport: { kind: 'awb', number: 'BQN2503', from: 'Aguadilla', pieces: 5, gross_kg: 2000 }, manifest: { manifest_ref: '2026 38', bol_reference: 'BQN2503', packages: 5, gross_kg: 2000, location_code: 'ARGYLE AIR CARGO SHED', bol_nature: '23' },
  exchangeRate: 2.717, acks: {}, overrides: {}, items: ['19059090000', '04069000900', '22030010200'].map(code => ({ code })) };
const tryApi = (page, action, body, q = '') => page.evaluate(async ([a, b, q]) => { try { return { r: await api(a, b, q) }; } catch (e) { return { err: e.message }; } }, [action, body, q]);
const ls = (page, k) => page.evaluate(k => JSON.parse(localStorage.getItem('gl.off.' + k) || 'null'), k);
(async () => {
  await new Promise(r => srv.listen(0, r)); const base = 'http://localhost:' + srv.address().port;
  const b = await chromium.launch(); const ctx = await b.newContext({ serviceWorkers: 'allow' }); const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.dismiss());

  // ---- 1. online: sign in; the licence and the engine are set up on this computer
  await page.goto(base + '/greenlane/'); await page.fill('#pw', 'owner-test'); await page.click('#go');
  await page.waitForSelector('#nav:not(.hide)', { timeout: 10000 });
  await page.waitForFunction(() => localStorage.getItem('gl.off.lic') && localStorage.getItem('gl.off.engine'), null, { timeout: 30000 }).catch(() => {});
  const lic = await ls(page, 'lic'), ev = await ls(page, 'engine'), shipped = JSON.parse(fs.readFileSync(path.join(PUB, 'greenlane/engine-version.json'))).version;
  ok('online: offline licence stored after sign-in', !!(lic && lic.licence && lic.pub));
  ok('online: engine kept on this computer, current version', ev === shipped, `${ev} vs ${shipped}`);
  ok('online: engine is in the browser cache', await page.evaluate(async v => !!(await (await caches.open('greenlane-v1')).match(`/greenlane/__engine/${v}.js`)), ev));
  await page.evaluate(() => navigator.serviceWorker.ready); await page.waitForTimeout(500);
  await page.reload(); await page.waitForSelector('#nav:not(.hide)'); await page.waitForTimeout(1200);   // the worker now controls the page and has its copy
  ok('online: service worker controls the page', await page.evaluate(() => !!navigator.serviceWorker.controller));
  await tryApi(page, 'list', null, '&q=&month=&status=&page=0&size=50');

  // ---- 2. the connection drops while the page is open
  down = true; seen.length = 0;
  const prep = await tryApi(page, 'prepare', { draft });
  const want = L.localAction('prepare', { draft: JSON.parse(JSON.stringify(draft)) });
  ok('offline: duty and entry file are worked out with no connection', prep.r && prep.r.xml && prep.r.xml.length > 1000, prep.err);
  ok('offline: the browser gives the same answer as the server would', prep.r && JSON.stringify(prep.r) === JSON.stringify(want));
  const tar = await tryApi(page, 'tariff', null, '&q=paint brushes'); ok('offline: tariff search works', tar.r && JSON.stringify(tar.r).length > 200, tar.err);
  const rd = await tryApi(page, 'read', { images: [] }); ok('offline: reading documents says it needs the connection', /No internet connection/.test(rd.err || '') && /kept/.test(rd.err || ''), JSON.stringify(rd));
  const bs = await tryApi(page, 'batchSave', { batch: {} }); ok('offline: saving a batch is refused clearly, not lost silently', /No internet connection/.test(bs.err || ''));
  const sv = await tryApi(page, 'save', { entry: { draft, totalDue: prep.r && prep.r.totalDue || 1 } });
  ok('offline: an entry saves to this computer', sv.r && sv.r.offline && /^off/.test(sv.r.id), JSON.stringify(sv));
  const id = sv.r && sv.r.id;
  const sv2 = await tryApi(page, 'save', { entry: { id, draft: { ...draft, note: 'edited offline' }, totalDue: 2 } });
  ok('offline: saving it again keeps one copy, not two', sv2.r && sv2.r.id === id && Object.keys((await ls(page, 'queue')).entries).length === 1);
  const li = await tryApi(page, 'list', null, '&q=&month=&status=&page=0&size=50'); ok('offline: the entry shows in the list as saved offline', li.r && li.r.entries.some(e => e.id === id && e.status === 'saved offline' && e.importer === 'Offline Importer Ltd'), JSON.stringify(li).slice(0, 200));
  const g = await tryApi(page, 'get', null, '&id=' + id); ok('offline: the entry opens again', g.r && g.r.draft && g.r.draft.note === 'edited offline');
  await tryApi(page, 'logExport', { id, kind: 'xml' });
  const badge = await page.textContent('#offBadge'); ok('offline: the badge says Offline, until when, and 1 to sync', /Offline/.test(badge) && /works until/.test(badge) && /1 to sync/.test(badge), badge);
  await page.click('#tList'); await page.waitForTimeout(600); ok('offline: the Entries tab lists it', /Offline Importer Ltd/.test(await page.textContent('#list')) || /saved offline/.test(await page.textContent('#list')));
  ok('offline: nothing reached the server', seen.length === 0, seen.join(','));

  // ---- 3. the page is closed and opened again with no connection (the service worker serves it)
  await page.reload({ waitUntil: 'load' }).catch(e => errs.push('reload failed: ' + e.message)); await page.waitForTimeout(1500);
  ok('offline reopen: the page opens from this computer', (await page.title()).length > 0 && await page.isVisible('header'));
  ok('offline reopen: signed in from the licence, no server', await page.isVisible('#nav'), await page.textContent('#loginMsg').catch(() => ''));
  ok('offline reopen: the saved entry is still there', Object.keys(((await ls(page, 'queue')) || { entries: {} }).entries).includes(id));
  const prep2 = await tryApi(page, 'prepare', { draft }); ok('offline reopen: the engine loads from the cache and works', prep2.r && JSON.stringify(prep2.r) === JSON.stringify(want), prep2.err);

  // ---- 4. the licence: tampering, clock turned back, expiry
  const real = await ls(page, 'lic');
  const [d0, s0] = real.licence.split('.'); const p = JSON.parse(Buffer.from(d0, 'base64url')); const forged = Buffer.from(JSON.stringify({ ...p, exp: p.exp + 365 * 864e5 })).toString('base64url') + '.' + s0;
  await page.evaluate(l => localStorage.setItem('gl.off.lic', JSON.stringify(l)), { ...real, licence: forged });
  ok('licence: an extended licence is refused', /not valid/.test((await tryApi(page, 'prepare', { draft })).err || ''));
  await page.evaluate(l => localStorage.setItem('gl.off.lic', JSON.stringify(l)), real);
  await page.evaluate(() => localStorage.setItem('gl.off.seen', JSON.stringify(Date.now() + 2 * 3600e3)));
  ok('licence: turning the clock back locks it', /clock has gone back/.test((await tryApi(page, 'prepare', { draft })).err || ''));
  await page.evaluate(() => localStorage.setItem('gl.off.seen', JSON.stringify(Date.now())));
  await page.evaluate(ms => { const N = Date.now; Date.now = () => N() + ms; }, (p.exp - Date.now()) + 60e3);
  const ex = await tryApi(page, 'prepare', { draft }); ok('licence: after it runs out, work stops with a clear message', /ended/.test(ex.err || '') && /renews by itself/.test(ex.err || ''), JSON.stringify(ex).slice(0, 200));
  ok('licence: the saved entry survives the lock', Object.keys((await ls(page, 'queue')).entries).includes(id));
  await page.evaluate(() => localStorage.setItem('gl.off.seen', JSON.stringify(0)));   // the test moved the clock forward; put the record back
  await page.reload().catch(() => {}); await page.waitForTimeout(1200);   // clears the clock change
  ok('still offline after the checks: signed in again from the licence', await page.isVisible('#nav'));

  // ---- 5. back online: everything syncs
  down = false; seen.length = 0;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => { const q = JSON.parse(localStorage.getItem('gl.off.queue') || '{"entries":{},"events":[]}'); return !Object.keys(q.entries).length && !q.events.length; }, null, { timeout: 15000 }).catch(() => {});
  const q2 = await ls(page, 'queue'); ok('online again: the queue empties', q2 && !Object.keys(q2.entries).length && !q2.events.length, JSON.stringify(q2).slice(0, 200));
  ok('online again: one sync call reached the server', seen.filter(a => a === 'offlineSync').length === 1, seen.join(','));
  const call = async (action, body, q = {}) => JSON.parse((await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) })).body);
  const sl = await call('list', null, { q: '', page: 0, size: 50 }); const row = sl.entries.find(e => e.importer === 'Offline Importer Ltd');
  ok('online again: the server has the entry, once', sl.entries.filter(e => e.importer === 'Offline Importer Ltd').length === 1, JSON.stringify(sl).slice(0, 300));
  const full = row && await call('get', null, { id: row.id }); ok('online again: it is the last version saved offline', full && full.draft && full.draft.note === 'edited offline' && !!full.offlineSavedAt);
  const logs = [...mem.keys()].filter(k => k.includes('log/')); ok('online again: the offline work is in the activity log', logs.some(k => /offlinesync/.test(k)) && logs.some(k => /~export~/.test(k)), logs.slice(-4).join(' | '));
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForTimeout(1500);
  ok('online again: a second reconnect does not send it twice', (await call('list', null, { q: '', page: 0, size: 50 })).entries.filter(e => e.importer === 'Offline Importer Ltd').length === 1);
  // a computer whose date was once wrong (ahead) must not stay locked after it has been online again
  await page.evaluate(() => localStorage.setItem('gl.off.seen', JSON.stringify(Date.now() + 300 * 864e5)));
  await page.evaluate(() => offRenew()); down = true;
  const again = await tryApi(page, 'prepare', { draft }); ok('a past wrong date is cleared by going online: offline works next time', !!(again.r && again.r.xml), again.err); down = false;
  ok('no page errors through the whole run', errs.length === 0, errs.slice(0, 3).join(' | '));
  await b.close(); srv.close(); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('CRASH', e.stack); process.exit(1); });
