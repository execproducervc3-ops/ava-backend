// Green Lane Entry API: connection keys.
//
// A key belongs to one company and allows only what it was issued for:
//   send - send house manifests (POST /entry/v1/manifests)
//   read - read manifests, waybill stages and status messages
//   collect - mark a house waybill collected by its customer (a pickup counter such as Pickup Pal)
// The key itself is shown once, when it is issued. Only its SHA-256 is kept, so a copy of the store can't be used to call the API.
//   apikey/<sha256 of the key>  -> { id, org, scopes, label, created, by }
//   apikeys/<org>               -> { rows: [{ id, hash, label, scopes, created, by, prefix }] }   (compare-and-set)
// The Green Lane owner issues keys for any company; a company admin issues them for their own company.
const crypto = require('crypto');

const SCOPES = ['send', 'read', 'collect'];
const MAX_KEYS = 10;
const PREFIX = 'gl_live_';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const newKey = () => PREFIX + crypto.randomBytes(24).toString('base64url');
const newId = () => 'k' + crypto.randomBytes(5).toString('hex');
const IDX = (org) => 'apikeys/' + org;

async function casUpdate(st, k, fn) {
  for (let i = 0; i < 8; i++) {
    const { data, etag } = await st.getMeta(k);
    const next = fn(data || { rows: [] });
    if (next && next.error) return next;
    const r = await st.setIf(k, next, etag ? { etag } : {});
    if (r && r.modified) return next;
  }
  throw new Error('Busy, try again');
}

// Which company an admin may manage keys for.
function orgFor(who, org) {
  if (!who || !['owner', 'admin'].includes(who.role)) return { error: 'Admins only', status: 403 };
  const id = who.role === 'owner' ? String(org || '').trim() : who.org;
  if (!id) return { error: 'Choose a company', status: 400 };
  if (who.role !== 'owner' && org && org !== who.org) return { error: 'You can only manage your own company', status: 403 };
  return { org: id };
}

function cleanScopes(s) {
  const list = [...new Set((Array.isArray(s) ? s : String(s || '').split(/[ ,]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  const bad = list.filter((x) => !SCOPES.includes(x));
  if (bad.length) return { error: `Unknown permission: ${bad.join(', ')} (use send, read, collect)` };
  if (!list.length) return { error: 'Choose what the key may do: send, read, collect' };
  return { scopes: SCOPES.filter((x) => list.includes(x)) };
}

const publicRow = (r) => ({ id: r.id, label: r.label, scopes: r.scopes, created: r.created, by: r.by, prefix: r.prefix });

async function list(st, who, org) {
  const o = orgFor(who, org); if (o.error) return o;
  const idx = await st.get(IDX(o.org));
  return { ok: true, org: o.org, keys: ((idx && idx.rows) || []).map(publicRow) };
}

async function create(st, who, { org, label, scopes } = {}) {
  const o = orgFor(who, org); if (o.error) return o;
  if (o.org !== 'main') { const rec = await st.get('auth/org/' + o.org); if (!rec) return { error: 'No such company', status: 404 }; }
  const sc = cleanScopes(scopes); if (sc.error) return { ...sc, status: 400 };
  const name = String(label || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) return { error: 'Give the key a name, such as the system that will use it', status: 400 };
  const key = newKey(), hash = sha(key), id = newId(), created = new Date().toISOString();
  const row = { id, hash, label: name, scopes: sc.scopes, created, by: who.email, prefix: key.slice(0, PREFIX.length + 4) };
  const r = await casUpdate(st, IDX(o.org), (idx) => {
    const rows = idx.rows || [];
    if (rows.length >= MAX_KEYS) return { error: `A company can have up to ${MAX_KEYS} keys. Withdraw one first.` };
    return { rows: [...rows, row] };
  });
  if (r.error) return { ...r, status: 400 };
  await st.set('apikey/' + hash, { id, org: o.org, scopes: sc.scopes, label: name, created, by: who.email });
  require('./greenlane-status').forget(o.org);   // the company starts keeping a status feed now
  return { ok: true, key, shown: 'once', ...publicRow(row), org: o.org };
}

async function revoke(st, who, { org, id } = {}) {
  const o = orgFor(who, org); if (o.error) return o;
  let gone = null;
  await casUpdate(st, IDX(o.org), (idx) => {
    const rows = idx.rows || []; gone = rows.find((r) => r.id === id) || null;
    return { rows: rows.filter((r) => r.id !== id) };
  });
  if (!gone) return { error: 'No such key', status: 404 };
  await st.del('apikey/' + gone.hash);
  require('./greenlane-status').forget(o.org);
  return { ok: true, id, org: o.org };
}

// The key a request carries: "Authorization: Bearer gl_live_..." or "X-GL-Key: gl_live_...".
function keyFrom(event) {
  const h = (event && event.headers) || {};
  const get = (n) => { for (const k of Object.keys(h)) if (k.toLowerCase() === n) return h[k]; return ''; };
  const auth = String(get('authorization') || '');
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  const raw = (m ? m[1] : String(get('x-gl-key') || '')).trim();
  return raw.startsWith(PREFIX) && raw.length < 100 ? raw : '';
}

// Who is calling with a key: { org, scopes, keyId, label } or null. A switched-off company's keys stop working.
async function identifyKey(event, st) {
  const raw = keyFrom(event); if (!raw) return null;
  const rec = await st.get('apikey/' + sha(raw));
  if (!rec || !rec.org) return null;
  let plan = 'owner';
  if (rec.org !== 'main') {
    const o = await st.get('auth/org/' + rec.org);
    if (!o || o.active === false) return null;
    plan = o.plan || null;
  }
  return { org: rec.org, scopes: rec.scopes || [], keyId: rec.id, label: rec.label, plan };
}

module.exports = { SCOPES, MAX_KEYS, PREFIX, list, create, revoke, keyFrom, identifyKey, cleanScopes };
