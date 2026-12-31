// Green Lane Entry API: push addresses (webhooks). Entry posts each company's Waybill Status messages to the addresses it
// registered, in order, picking up from where it left off: each address keeps its place in the status feed (cursor), so a
// receiver that is down misses nothing. greenlane-hooks-deliver.js runs deliver() every minute.
//
//   apihooks/<org>    { rows: [{ id, url, secret, keyId, label, created, cursor, failures, nextTry, lastOk, lastError, paused }] }
//   apihooks-orgs     { orgs: [...] }     the companies with at least one address, so the minute job knows where to look
//
// Each post: { format: "waybill-status-batch", version: 1, messages: [...up to 100] }, signed with the address's own secret:
//   X-GL-Signature: sha256=<hex HMAC-SHA256 of "<X-GL-Timestamp>.<body>">     X-GL-Timestamp: <unix seconds>
// A 2xx answer moves the cursor on. Anything else is tried again after 1, 5 and 30 minutes, then hourly; after a day of
// failures the address is paused (re-register it, or catch up with GET /entry/v1/status).
const crypto = require('crypto');
const dnsP = require('dns').promises;
const net = require('net');
const STATUS = require('./greenlane-status');

const MAX_HOOKS = 5, PER_POST = 100, POSTS_PER_RUN = 5, TIMEOUT_MS = 8000;
const BACKOFF_MIN = [1, 5, 30];             // then hourly
const PAUSE_AFTER_MS = 24 * 3600e3;
const IDX = (org) => 'apihooks/' + org;

async function cas(st, k, fn, empty) {
  for (let i = 0; i < 10; i++) {
    const { data, etag } = await st.getMeta(k);
    const next = fn(data || empty);
    if (next && next.error) return next;
    const r = await st.setIf(k, next, etag ? { etag } : {});
    if (r && r.modified) return next;
  }
  throw new Error('Busy, try again');
}

// ---------- only public https addresses: never this site's own network or anything private
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
}
async function checkUrl(raw, deps = {}) {
  let u; try { u = new URL(String(raw || '').trim()); } catch (e) { return { error: 'url: not a web address' }; }
  if (u.protocol !== 'https:') return { error: 'url: must start with https://' };
  if (u.username || u.password) return { error: 'url: must not hold a user name or password' };
  if (String(raw).length > 500) return { error: 'url: at most 500 characters' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) return { error: 'url: must be a public address' };
  if (u.port && !['443', '8443'].includes(u.port)) return { error: 'url: use the standard https port (443 or 8443)' };
  let ips;
  if (net.isIP(host)) ips = [host];
  else { try { ips = (await (deps.lookup || dnsP.lookup)(host, { all: true })).map((a) => a.address); } catch (e) { return { error: `url: ${host} could not be found` }; } }
  if (!ips.length || ips.some(privateIp)) return { error: 'url: must be a public address' };
  return { url: u.toString() };
}

const publicRow = (r) => ({ id: r.id, url: r.url, created: r.created, label: r.label, cursor: r.cursor, lastOk: r.lastOk || null, lastError: r.lastError || null, failures: r.failures || 0, paused: !!r.paused });

async function register(st, k, body, deps = {}) {
  const c = await checkUrl(body && body.url, deps); if (c.error) return { status: 400, error: c.error };
  const from = body && body.since !== undefined ? Math.max(0, Math.floor(Number(body.since) || 0)) : (((await st.get('apiseq/' + k.org)) || {}).next || 1) - 1;
  const id = 'h' + crypto.randomBytes(5).toString('hex'), secret = 'whsec_' + crypto.randomBytes(24).toString('base64url');
  const row = { id, url: c.url, secret, keyId: k.keyId, label: k.label, created: new Date().toISOString(), cursor: from, failures: 0, nextTry: 0 };
  const r = await cas(st, IDX(k.org), (d) => {
    const rows = d.rows || [];
    if (rows.some((x) => x.url === c.url && !x.paused)) return { error: 'That address is already registered' };
    // a paused address registered again starts back up from where it stopped (unless since says otherwise), with a new secret
    const was = rows.find((x) => x.url === c.url && x.paused);
    if (was && !(body && body.since !== undefined)) row.cursor = was.cursor;
    const others = rows.filter((x) => x !== was);
    if (others.length >= MAX_HOOKS) return { error: `At most ${MAX_HOOKS} push addresses a company. Remove one first.` };
    return { rows: [...others, row] };
  }, { rows: [] });
  if (r.error) return { status: 409, error: r.error };
  await cas(st, 'apihooks-orgs', (d) => ({ orgs: [...new Set([...(d.orgs || []), k.org])] }), { orgs: [] });
  return { status: 201, ok: true, ...publicRow(row), secret, shown: 'once' };
}
async function list(st, k) { const d = await st.get(IDX(k.org)); return { status: 200, webhooks: ((d && d.rows) || []).map(publicRow) }; }
async function remove(st, k, id) {
  let gone = false;
  await cas(st, IDX(k.org), (d) => { const rows = d.rows || []; gone = rows.some((x) => x.id === id); return { rows: rows.filter((x) => x.id !== id) }; }, { rows: [] });
  return gone ? { status: 200, ok: true, id } : { status: 404, error: 'No such push address' };
}

const sign = (secret, ts, body) => 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
const backoff = (failures) => (failures <= BACKOFF_MIN.length ? BACKOFF_MIN[failures - 1] : 60) * 60e3;

// One address: send what is waiting, up to a few posts. Returns the row's new state (fields to merge).
async function deliverOne(st, org, h, deps) {
  const now = deps.now(), fetchFn = deps.fetch || fetch;
  let cursor = h.cursor, sent = 0, posts = 0;
  while (posts < POSTS_PER_RUN) {
    const f = await STATUS.feed(st, org, cursor, PER_POST);
    if (!f.messages.length) break;
    const c = await checkUrl(h.url, deps);   // checked again each time: an address can come to point somewhere private
    const body = JSON.stringify({ format: 'waybill-status-batch', version: 1, messages: f.messages });
    const ts = Math.floor(now / 1000);
    let ok = false, err = '';
    if (c.error) err = c.error;
    else {
      try {
        const ac = new AbortController(), t = setTimeout(() => ac.abort(), TIMEOUT_MS);
        const r = await fetchFn(c.url, { method: 'POST', redirect: 'manual', signal: ac.signal, headers: { 'Content-Type': 'application/json', 'User-Agent': 'GreenLane-Entry/1', 'X-GL-Timestamp': String(ts), 'X-GL-Signature': sign(h.secret, ts, body), 'X-GL-Webhook': h.id }, body });
        clearTimeout(t);
        ok = r.status >= 200 && r.status < 300; if (!ok) err = `HTTP ${r.status}`;
      } catch (e) { err = e.name === 'AbortError' ? `No answer within ${TIMEOUT_MS / 1000} s` : String(e.message || e).slice(0, 160); }
    }
    posts++;
    if (!ok) {
      const failures = (h.failures || 0) + 1, firstFail = h.firstFail || now;
      return { cursor, failures, firstFail, nextTry: now + backoff(failures), lastError: { at: new Date(now).toISOString(), error: err }, paused: now - firstFail >= PAUSE_AFTER_MS, sent };
    }
    cursor = f.next; sent += f.messages.length;
    if (!f.more) break;
  }
  return sent ? { cursor, failures: 0, firstFail: 0, nextTry: 0, lastOk: new Date(now).toISOString(), sent } : { sent: 0 };
}

// The minute job: every company with addresses, every address that is due.
async function deliver(st, deps = {}) {
  deps = { now: () => Date.now(), ...deps };
  const orgs = ((await st.get('apihooks-orgs')) || {}).orgs || [];
  const report = [];
  for (const org of orgs) {
    const d = await st.get(IDX(org)); const rows = (d && d.rows) || [];
    for (const h of rows) {
      if (h.paused || (h.nextTry && h.nextTry > deps.now())) continue;
      let res; try { res = await deliverOne(st, org, h, deps); } catch (e) { res = { sent: 0, lastError: { at: new Date(deps.now()).toISOString(), error: 'Green Lane: ' + String(e.message).slice(0, 120) } }; }
      const { sent, ...fields } = res;
      if (Object.keys(fields).length) await cas(st, IDX(org), (x) => ({ rows: (x.rows || []).map((r) => r.id === h.id ? { ...r, ...fields, cursor: Math.max(r.cursor || 0, fields.cursor ?? r.cursor ?? 0) } : r) }), { rows: [] });
      report.push({ org, id: h.id, sent, error: fields.lastError && fields.lastError.error });
    }
  }
  return report;
}

module.exports = { register, list, remove, deliver, deliverOne, checkUrl, privateIp, sign, MAX_HOOKS };
