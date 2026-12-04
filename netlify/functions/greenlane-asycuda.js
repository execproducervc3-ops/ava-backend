// ASYCUDA watch: is SVG Customs' ASYCUDA World reachable? Run every 5 minutes (asycuda-watch.js).
// It never signs in and sends nothing: it fetches the public client file brokers download from
// customs.gov.vc (that also shows the website is answering), reads from it the server and port the
// ASYCUDA program connects to, and knocks on that port once (connect, then close straight away).
// Three missed checks in a row = down; a Telegram alert goes out, and Green Lane shows brokers a banner.
//
// Records (Green Lane's store):
//   asycuda/state                 the latest: status up|down|unknown, since, misses, last check
//   asycuda/target                server and port read from the client file (re-read every hour)
//   asycuda/day/<YYYY-MM-DD>      checks, misses, minutes down that day (SVG time)
//   asycuda/outage/<startISO>     one per outage: start, end, minutes, what failed, broker reports
//   asycuda/report/<startISO>/<user>  a broker said "down for me too"
const net = require('net');
const zlib = require('zlib');

const JNLP = process.env.ASYCUDA_JNLP_URL || 'https://customs.gov.vc/vcworld/ASYCUDAWorld44Live.jnlp';
const MISSES_FOR_DOWN = 3;
const DOOR_TIMEOUT_MS = 8000, WEB_TIMEOUT_MS = 15000, SLOW_MS = 4000;
const TARGET_TTL_MS = 60 * 60000;
const TZ = 'America/St_Vincent';

const svgDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const svgTime = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
const mins = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));

// the ASYCUDA client file: plain XML, or gzip-compressed (it can arrive either way)
function parseJnlp(buf) {
  let b = Buffer.from(buf);
  if (b[0] === 0x1f && b[1] === 0x8b) { try { b = zlib.gunzipSync(b); } catch (e) { return null; } }
  const s = b.toString('utf8');
  const m = s.match(/<argument>\s*\/\/([A-Za-z0-9.-]+):(\d{2,5})\/?\s*<\/argument>/);
  return m ? { host: m[1], port: Number(m[2]) } : null;
}

// the light check, between full reads: ask for the file's headers only (a few hundred bytes); if the server
// won't answer that kind of request, fall back to reading the file
async function headCheck(fetchImpl = fetch) {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(JNLP, { method: 'HEAD', signal: AbortSignal.timeout(WEB_TIMEOUT_MS), headers: { 'User-Agent': 'GreenLane-ASYCUDA-watch (askvincy.com/greenlane)' } });
    if (r.status === 405 || r.status === 501) return null;
    return r.ok ? { ok: true, ms: Date.now() - t0 } : { ok: false, ms: Date.now() - t0, error: 'HTTP ' + r.status };
  } catch (e) { return { ok: false, ms: Date.now() - t0, error: e.name === 'TimeoutError' ? 'no answer' : (e.message || 'error') }; }
}

async function fetchTarget(fetchImpl = fetch) {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(JNLP, { signal: AbortSignal.timeout(WEB_TIMEOUT_MS), headers: { 'User-Agent': 'GreenLane-ASYCUDA-watch (askvincy.com/greenlane)' } });
    const ms = Date.now() - t0;
    if (!r.ok) return { web: { ok: false, ms, error: 'HTTP ' + r.status } };
    const target = parseJnlp(Buffer.from(await r.arrayBuffer()));
    return { web: { ok: true, ms }, target };
  } catch (e) { return { web: { ok: false, ms: Date.now() - t0, error: e.name === 'TimeoutError' ? 'no answer' : (e.message || 'error') } }; }
}

// one knock: open a connection to the ASYCUDA port and close it at once
function knock(host, port, timeout = DOOR_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const t0 = Date.now(); let done = false;
    const s = net.connect({ host, port });
    const end = (ok, error) => { if (done) return; done = true; s.destroy(); resolve({ ok, ms: Date.now() - t0, ...(error ? { error } : {}) }); };
    s.setTimeout(timeout, () => end(false, 'no answer'));
    s.once('connect', () => end(true));
    s.once('error', (e) => end(false, e.code === 'ECONNREFUSED' ? 'refused' : e.code === 'ENOTFOUND' ? 'server name not found' : (e.code || e.message)));
  });
}

// One check, and what it changes. Returns the new state and what to tell people.
function evaluate(prev, check, now = new Date().toISOString()) {
  const s = { status: 'unknown', misses: 0, since: null, ...(prev || {}) };
  const ok = check.web.ok && (!check.door || check.door.ok);
  const what = !check.web.ok && check.door && !check.door.ok ? 'Website and ASYCUDA' : !check.web.ok ? 'Website' : 'ASYCUDA';
  const out = { state: { ...s, lastCheck: now, last: check }, events: [] };
  if (ok) {
    if (s.status === 'down') out.events.push({ type: 'back', start: s.since, end: now, minutes: mins(s.since, now) });
    Object.assign(out.state, { status: 'up', misses: 0, firstMiss: null, lastOk: now, since: s.status === 'up' ? s.since : now, slow: !!(check.door && check.door.ms > SLOW_MS) });
  } else {
    const misses = (s.misses || 0) + 1, firstMiss = s.firstMiss || now;
    Object.assign(out.state, { misses, firstMiss });
    if (s.status !== 'down' && misses >= MISSES_FOR_DOWN) {
      Object.assign(out.state, { status: 'down', since: firstMiss, what });
      out.events.push({ type: 'down', start: firstMiss, misses, what, websiteUp: check.web.ok });
    }
  }
  return out;
}

async function run(st, { fetchImpl = fetch, knockImpl = knock, notify = async () => {}, now } = {}) {
  now = now || new Date().toISOString();
  // where ASYCUDA lives: the client file is read in full once an hour (about 11 KB); in between, only its headers
  // are asked for (the website check), and the server and port read last time are used
  const saved = await st.get('asycuda/target');
  const fresh = saved && Date.parse(now) - Date.parse(saved.at) < TARGET_TTL_MS && Date.parse(now) >= Date.parse(saved.at);
  let f = null;
  if (fresh) { const h = await headCheck(fetchImpl); if (h) f = { web: h, target: { host: saved.host, port: saved.port } }; }
  if (!f) f = await fetchTarget(fetchImpl);
  let target = f.target;
  if (target && !fresh) await st.set('asycuda/target', { ...target, at: now });
  if (!target && saved && Date.parse(now) - Date.parse(saved.at) < 7 * 24 * 3600e3) target = { host: saved.host, port: saved.port };
  if (!target && process.env.ASYCUDA_HOST && process.env.ASYCUDA_PORT) target = { host: process.env.ASYCUDA_HOST, port: Number(process.env.ASYCUDA_PORT) };
  const check = { web: f.web, door: target ? await knockImpl(target.host, target.port) : null, target: target || null };
  const prev = await st.get('asycuda/state');
  const { state, events } = evaluate(prev, check, now);
  await st.set('asycuda/state', state);
  // the day's tally (SVG time)
  const dk = 'asycuda/day/' + svgDay(new Date(now)), day = (await st.get(dk)) || { checks: 0, misses: 0, downChecks: 0 };
  day.checks++; if (!(check.web.ok && (!check.door || check.door.ok))) day.misses++; if (state.status === 'down') day.downChecks++;
  await st.set(dk, day);
  for (const ev of events) {
    if (ev.type === 'down') await st.set('asycuda/outage/' + ev.start, { start: ev.start, end: null, minutes: null, what: ev.what });
    if (ev.type === 'back') { const k = 'asycuda/outage/' + ev.start, o = (await st.get(k)) || { start: ev.start, what: prev && prev.what }; await st.set(k, { ...o, end: ev.end, minutes: ev.minutes }); }
    await notify(ev, state);
  }
  return { state, events, check };
}

const alertText = (ev) => ev.type === 'down'
  ? `🔴 <b>ASYCUDA not responding</b>\nSince ${svgTime(ev.start)} (SVG time) · ${ev.misses} checks missed in a row\n${ev.what === 'ASYCUDA' ? 'The customs.gov.vc website is answering; the ASYCUDA server is not.' : ev.what === 'Website' ? 'The customs.gov.vc website is not answering.' : 'Neither the customs.gov.vc website nor the ASYCUDA server is answering.'}`
  : `🟢 <b>ASYCUDA back</b>\n${svgTime(ev.end)} (SVG time) · down ${ev.minutes} min`;

// what Green Lane shows: brokers see the status; the owner sees the history
async function status(st) {
  const s = (await st.get('asycuda/state')) || { status: 'unknown' };
  const L = s.last || {};   // the last check, without any address: website answered? ASYCUDA port answered? (null = port not found yet)
  return { status: s.status, since: s.since || null, lastCheck: s.lastCheck || null, slow: !!s.slow, what: s.status === 'down' ? s.what : null,
    website: L.web ? !!L.web.ok : null, asycuda: L.door ? !!L.door.ok : null };
}
async function report(st, who) {
  const s = (await st.get('asycuda/state')) || {};
  const key = s.status === 'down' ? s.since : 'up-' + svgDay();
  await st.set(`asycuda/report/${key}/${String(who.email || 'x').replace(/[^a-z0-9@._-]/gi, '')}`, { at: new Date().toISOString(), org: who.org });
  return { ok: true, asycuda: s.status || 'unknown' };
}
async function history(st, days = 30) {
  const s = (await st.get('asycuda/state')) || { status: 'unknown' };
  const out = [];
  for (let i = days - 1; i >= 0; i--) { const d = svgDay(new Date(Date.now() - i * 864e5)); out.push({ day: d, ...((await st.get('asycuda/day/' + d)) || { checks: 0, misses: 0, downChecks: 0 }) }); }
  const since = svgDay(new Date(Date.now() - (days - 1) * 864e5));
  const keys = (await st.list('asycuda/outage/')).filter(k => svgDay(new Date(k.slice(15))) >= since).sort().reverse();
  const outages = await Promise.all(keys.slice(0, 50).map(async k => {
    const o = await st.get(k); const reports = (await st.list(`asycuda/report/${o.start}/`)).length;
    return { ...o, minutes: o.end ? o.minutes : mins(o.start, new Date()), ongoing: !o.end, reports };
  }));
  const checks = out.reduce((a, d) => a + d.checks, 0), down = out.reduce((a, d) => a + d.downChecks, 0);
  const upReports = (await st.list('asycuda/report/up-')).length;
  return { state: { status: s.status, since: s.since || null, lastCheck: s.lastCheck || null, last: s.last || null, misses: s.misses || 0 }, days: out, outages,
    uptime: checks ? Math.round((1 - down / checks) * 1000) / 10 : null, downMinutes: outages.reduce((a, o) => a + (o.minutes || 0), 0), upReports };
}

module.exports = { headCheck, TARGET_TTL_MS, JNLP, MISSES_FOR_DOWN, SLOW_MS, parseJnlp, fetchTarget, knock, evaluate, run, alertText, status, report, history, svgDay };
