// The ASYCUDA watch: reads the client file, knocks on the port, 3 misses = down, back again, history, banner data.
// A local stand-in plays ASYCUDA (a port that answers or not) and customs.gov.vc (the client file).
// Run: node tests/asycuda.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'aw-test';
const net = require('net'), zlib = require('zlib');
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const AW = require('../netlify/functions/greenlane-asycuda.js');
const A = require('../netlify/functions/greenlane-auth.js');
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}, h = { 'x-gl-pass': 'owner-test' }) => { const r = await handler({ httpMethod: body === null ? 'GET' : 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const jnlp = port => `<?xml version="1.0" encoding="utf-8"?><jnlp spec="1.0+" codebase="https://customs.gov.vc/AW44/web"><application-desc main-class="so.kernel.client.DesktopMain"><argument>https://customs.gov.vc/AW44/web/help/</argument><argument>//127.0.0.1:${port}/</argument><argument>-dout</argument></application-desc></jnlp>`;

(async () => {
  // ---- reading the client file
  ok('reads server and port from the client file', JSON.stringify(AW.parseJnlp(Buffer.from(jnlp(3016)))) === '{"host":"127.0.0.1","port":3016}');
  ok('reads it when the file comes compressed', AW.parseJnlp(zlib.gzipSync(Buffer.from(jnlp(3017)))).port === 3017);
  ok('a file without a server: nothing (no guessing)', AW.parseJnlp(Buffer.from('<jnlp></jnlp>')) === null);

  // ---- the stand-in ASYCUDA port
  let srv = net.createServer(s => s.destroy()); await new Promise(r => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
  const k1 = await AW.knock('127.0.0.1', port);
  ok('a knock on an answering port: up, with the time it took', k1.ok && typeof k1.ms === 'number');
  let site = { ok: true };   // the stand-in customs.gov.vc
  const calls = { get: 0, head: 0 };
  const fetchImpl = async (u, o = {}) => { o.method === 'HEAD' ? calls.head++ : calls.get++; return site.ok ? { ok: true, status: 200, arrayBuffer: async () => Buffer.from(jnlp(port)) } : { ok: false, status: 503 }; };
  const told = []; const notify = async ev => told.push(ev);
  const st = gl.store(fakeStore);
  const at = m => new Date(Date.UTC(2026, 11, 4, 14, m)).toISOString();   // 10:00 SVG time + m minutes

  let r = await AW.run(st, { fetchImpl, notify, now: at(0) });
  ok('first check: up, no alert', r.state.status === 'up' && told.length === 0 && r.check.target.port === port, JSON.stringify(r.state));
  // ASYCUDA stops answering (the website still does)
  await new Promise(res => srv.close(res));
  r = await AW.run(st, { fetchImpl, notify, now: at(5) });
  ok('one missed check: not down yet, no alert', r.state.status === 'up' && r.state.misses === 1 && told.length === 0, JSON.stringify(r.state));
  r = await AW.run(st, { fetchImpl, notify, now: at(10) });
  ok('two missed checks: still not down', r.state.status === 'up' && told.length === 0);
  r = await AW.run(st, { fetchImpl, notify, now: at(15) });
  ok('third missed check: down, counted from the first miss, one alert', r.state.status === 'down' && r.state.since === at(5) && told.length === 1 && told[0].type === 'down' && told[0].what === 'ASYCUDA', JSON.stringify({ s: r.state, told }));
  ok('the alert says the website answers but ASYCUDA doesn\'t, in SVG time', /10:05/.test(AW.alertText(told[0])) && /website is answering; the ASYCUDA server is not/.test(AW.alertText(told[0])), AW.alertText(told[0]));
  r = await AW.run(st, { fetchImpl, notify, now: at(20) });
  ok('still down: no repeat alert', told.length === 1);
  // the banner data and broker reports, while down
  let s = await call('asycudaStatus', null, {}, {});
  ok('anyone can read the status (for the banner): down, since 10:05', s.status === 'down' && s.since === at(5) && s.what === 'ASYCUDA', JSON.stringify(s));
  ok('…and whether the last check reached the website and the ASYCUDA port', s.website === true && s.asycuda === false, JSON.stringify(s));
  await A.createOrg(st, { email: 'owner', name: 'o', org: 'main', role: 'owner' }, { name: 'Report Co', plan: 'monthly' });
  const u = await A.createUser(st, { email: 'owner', name: 'o', org: 'main', role: 'owner' }, { org: 'report-co', email: 'b@report.test', name: 'B', role: 'admin' });
  let t = (await call('signin', { email: 'b@report.test', password: u.tempPassword }, {}, {})).token; await call('password', { old: u.tempPassword, new: 'report-co-password-1' }, {}, { 'x-gl-session': t });
  t = (await call('signin', { email: 'b@report.test', password: 'report-co-password-1' }, {}, {})).token; const H = { 'x-gl-session': t };
  const rep = await call('asycudaReport', {}, {}, H);
  ok('a broker can say "down for me too"', rep.status === 200 && rep.ok && rep.asycuda === 'down');
  await call('asycudaReport', {}, {}, H);
  // it comes back
  srv = net.createServer(s => s.destroy()); await new Promise(res => srv.listen(port, '127.0.0.1', res));
  r = await AW.run(st, { fetchImpl, notify, now: at(42) });
  ok('answers again: up, one "back" alert with how long it was down', r.state.status === 'up' && told.length === 2 && told[1].type === 'back' && told[1].minutes === 37, JSON.stringify(told[1]));
  ok('the back alert reads well', /ASYCUDA back/.test(AW.alertText(told[1])) && /down 37 min/.test(AW.alertText(told[1])));
  const o = JSON.parse(mem.get('asycuda/outage/' + at(5)));
  ok('the outage is recorded: start, end, 37 minutes, what failed', o.end === at(42) && o.minutes === 37 && o.what === 'ASYCUDA', JSON.stringify(o));
  // the website itself goes down too
  site.ok = false; for (const m of [50, 55, 60]) r = await AW.run(st, { fetchImpl, notify, now: at(m) });
  ok('website down: still knocks on the port it read last time', r.check.door && r.check.door.ok && r.state.status === 'down' && told[2].what === 'Website', JSON.stringify({ c: r.check, w: told[2] && told[2].what }));
  site.ok = true; r = await AW.run(st, { fetchImpl, notify, now: at(65) });

  // ---- traffic: the full file once an hour, only headers in between
  ok('over 65 minutes: the full file read 3 times (start, the hour mark, after), headers only otherwise', calls.get === 3 && calls.head === 7, JSON.stringify(calls));
  mem.delete('asycuda/target'); calls.get = calls.head = 0;
  const fetch405 = async (u, o = {}) => { o.method === 'HEAD' ? calls.head++ : calls.get++; return o.method === 'HEAD' ? { ok: false, status: 405 } : { ok: true, status: 200, arrayBuffer: async () => Buffer.from(jnlp(port)) }; };
  await AW.run(st, { fetchImpl: fetch405, notify, now: at(66) }); await AW.run(st, { fetchImpl: fetch405, notify, now: at(70) });
  ok('a server that refuses header-only requests: falls back to reading the file', calls.get === 2 && calls.head === 1, JSON.stringify(calls));
  // ---- the owner's history
  const h = await call('adminAsycuda', null);
  ok('owner sees status, days, outages with broker reports, uptime', h.status === 200 && h.state.status === 'up' && h.days.length === 30 && h.outages.length >= 1 && h.uptime !== null, JSON.stringify(h).slice(0, 300));
  const oo = h.outages.find(x => x.start === at(5));
  ok('the outage shows 1 broker report (the same broker twice counts once)', oo && oo.reports === 1, JSON.stringify(h.outages));
  ok('a company admin cannot see the history', (await call('adminAsycuda', null, {}, H)).status === 403);
  ok('the status never shows the server address or port', !/127\.0\.0\.1|port/i.test(JSON.stringify(await call('asycudaStatus', null, {}, {}))));
  // ---- a refused port is a miss
  await new Promise(res => srv.close(res));
  const k2 = await AW.knock('127.0.0.1', port);
  ok('a refused knock counts as a miss', !k2.ok && k2.error === 'refused', JSON.stringify(k2));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
