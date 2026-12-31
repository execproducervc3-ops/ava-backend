// Green Lane accounts: companies (orgs), users with roles, sessions, an activity log, and the admin monitor.
//
// Roles:  owner  - runs Green Lane (signs in with the AVA admin password); sees and manages every company
//         admin  - a company's administrator; manages that company's users and sees its activity
//         broker - prepares entries
// Each company's entries, remembered tariff lines and procedure choices are kept apart under org/<id>/.
// The owner's own company ("main") keeps the original unprefixed keys, so existing data stays where it was.
// Shared across companies: the tariff and code lists, and learned location-of-goods codes (public facts).
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const MAIN = 'main';
const SESSION_DAYS = 30;
const ROLES = ['admin', 'broker'];
const norm = (e) => String(e || '').trim().toLowerCase();
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const tempPassword = () => crypto.randomBytes(9).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 10);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// Sessions are signed tokens (HMAC), not records: the Blobs store this runs on is only eventually consistent,
// so a session written at sign-in might not read back for a few seconds. The token carries who, which company,
// the role and an expiry; each request still checks the person's record for being switched off or reset (tokenVersion).
function sessionKey() {
  const base = process.env.GL_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.ANTHROPIC_API_KEY;
  if (!base) throw new Error('No session secret configured');
  return crypto.createHash('sha256').update('greenlane-session:' + base).digest();
}
function makeToken(u) {
  const payload = Buffer.from(JSON.stringify({ e: u.email, o: u.org, r: u.role, n: u.name, v: u.tokenVersion || 0, s: u.sid || null, x: Date.now() + SESSION_DAYS * 864e5 })).toString('base64url');
  const mac = crypto.createHmac('sha256', sessionKey()).update(payload).digest('base64url');
  return payload + '.' + mac;
}
function readToken(tok) {
  const [payload, mac] = String(tok || '').split('.');
  if (!payload || !mac) return null;
  const good = crypto.createHmac('sha256', sessionKey()).update(payload).digest('base64url');
  if (mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) return null;
  try { const p = JSON.parse(Buffer.from(payload, 'base64url').toString()); return p.x > Date.now() ? p : null; } catch (e) { return null; }
}

// The company's own slice of the store.
function scoped(st, org) {
  if (!org || org === MAIN) return st;
  const p = `org/${org}/`;
  return {
    get: (k) => st.get(p + k),
    set: (k, v) => st.set(p + k, v),
    del: (k) => st.del(p + k),
    list: async (pre) => (await st.list(p + pre)).map((k) => k.slice(p.length)),
  };
}

// Who is calling: a signed-in user (x-gl-session), or the owner (x-gl-pass = AVA admin password).
async function identify(event, st, gl) {
  const h = event.headers || {};
  const tok = h['x-gl-session'] || h['X-GL-Session'];
  if (tok) {
    const p = readToken(tok); if (!p) return null;
    const u = await st.get('auth/user/' + p.e);
    if (!u) {
      // A record can lag for a moment right after sign-in; past that, a missing person has been removed.
      const issued = (p.x || 0) - SESSION_DAYS * 864e5;
      if (Date.now() - issued > 10 * 60e3) return null;
      if (await st.get('auth/gone/' + p.e)) return null;
    }
    if (u && (u.active === false || (u.tokenVersion || 0) !== (p.v || 0))) return null;
    if (u && (u.sid || null) !== (p.s || null)) return { ended: 'elsewhere' };   // this account signed in somewhere else — only the newest session stays live
    const org = u ? u.org : p.o;
    const o = org === MAIN ? { name: 'Green Lane' } : await st.get('auth/org/' + org);
    if (o && o.active === false) return null;
    return { email: p.e, name: u ? u.name : p.n, org, orgName: o ? o.name : org, role: u ? u.role : p.r, mustChange: u ? !!u.mustChange : false, barrels: !!(o && o.receivesBarrels), plan: org === MAIN ? 'owner' : (o && o.plan) || null, trialEnds: (o && o.trialEnds) || null, batchAssign: (o && o.batchAssign) || 'queue', customs: (o && o.customs) || {} };
  }
  if (await gl.authed(event)) return { email: 'owner', name: 'Green Lane admin', org: MAIN, orgName: 'Green Lane', role: 'owner' };
  return null;
}

// Offline mode: a licence the browser can check but nobody can extend. Signed with an ECDSA P-256 key derived from
// the server secret; the page holds only the public half. It names the person and company and when it ends
// (each company's offline days, default 3), and is renewed every time they're online.
const OFFLINE_DEFAULT_DAYS = 3;
// offline use is part of the Enterprise plans (cloud, or with a Green Lane Box); Green Lane's own admin keeps it for testing and demos
const OFFLINE_PLANS = ['enterprise', 'enterprise-box'];
// batch processing (consolidated cargo) is Enterprise-only too; trials keep their 2 trial batches so forwarders can try it.
// A company whose record hasn't loaded yet (plan unknown) isn't locked out.
const BATCH_PLANS = ['owner', 'enterprise', 'enterprise-box', 'trial'];
const batchAllowed = (who) => !!who && (who.role === 'owner' || !who.plan || BATCH_PLANS.includes(who.plan));
const offlineDaysFor = (o) => !o ? OFFLINE_DEFAULT_DAYS : !OFFLINE_PLANS.includes(o.plan) ? 0 : (o.offlineDays !== undefined && o.offlineDays !== null ? Number(o.offlineDays) : OFFLINE_DEFAULT_DAYS);
let OFFKEY = null;
function offlineKeys() {
  if (OFFKEY) return OFFKEY;
  const base = process.env.GL_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.ANTHROPIC_API_KEY;
  if (!base) throw new Error('No session secret configured');
  let seed = crypto.createHash('sha256').update('greenlane-offline:' + base).digest();
  for (;;) { try { const ec = crypto.createECDH('prime256v1'); ec.setPrivateKey(seed); const pub = ec.getPublicKey();
      const jwk = { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') };
      OFFKEY = { priv: crypto.createPrivateKey({ key: { ...jwk, d: seed.toString('base64url') }, format: 'jwk' }), pub: jwk }; return OFFKEY; }
    catch (e) { seed = crypto.createHash('sha256').update(seed).digest(); } }
}
async function offlineLicence(st, who) {
  const o = who.org === MAIN ? null : await st.get('auth/org/' + who.org);
  const days = offlineDaysFor(o);
  if (!(days > 0)) return { disabled: true, reason: o && !OFFLINE_PLANS.includes(o.plan) ? 'not on an Enterprise plan' : 'turned off for this company' };
  const now = Date.now(), exp = now + days * 864e5;
  const data = Buffer.from(JSON.stringify({ e: who.email, n: who.name, o: who.org, on: who.orgName, r: who.role, iat: now, exp })).toString('base64url');
  const sig = crypto.sign('sha256', Buffer.from(data), { key: offlineKeys().priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return { licence: data + '.' + sig, pub: offlineKeys().pub, days, exp: new Date(exp).toISOString() };
}
function readOfflineLicence(lic) {   // the server's own check, used by the tests
  const [data, sig] = String(lic || '').split('.');
  const ok = data && sig && crypto.verify('sha256', Buffer.from(data), { key: crypto.createPublicKey({ key: offlineKeys().pub, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  return ok ? JSON.parse(Buffer.from(data, 'base64url').toString()) : null;
}

// Activity log: one small record per event, keyed so counts can be taken from the key list alone.
// log/<yyyy-mm>/<org>/<iso time>~<action>~<user>~<rand>
async function log(st, who, action, detail = {}) {
  try {
    const at = new Date().toISOString();
    const key = `log/${at.slice(0, 7)}/${who.org}/${at}~${action}~${Buffer.from(who.email).toString('base64url')}~${crypto.randomBytes(3).toString('hex')}`;
    await st.set(key, { at, org: who.org, user: who.email, name: who.name, action, ...detail });
  } catch (e) { /* the log never blocks the work */ }
}
// AI usage, one key per request that called the AI (the numbers live in the key, so a month is one listing).
// Seen only by Green Lane's owner, in the Monitor.
async function recordUsage(st, org, action, m) {
  try {
    if (!m || !m.calls) return;
    const at = new Date().toISOString(), n = v => Math.max(0, Math.round(Number(v) || 0));
    await st.set(`usage/${at.slice(0, 7)}/${org || 'main'}/${at}~${String(action || 'other').replace(/[^a-zA-Z]/g, '')}~${n(m.calls)}~${n(m.in)}~${n(m.out)}~${n(m.cacheRead)}~${n(m.cacheWrite)}~${crypto.randomBytes(3).toString('hex')}`, 1);
  } catch (e) { /* metering never blocks the work */ }
}
async function usageReport(st, month, usdOf) {
  month = /^\d{4}-\d{2}$/.test(month || '') ? month : new Date().toISOString().slice(0, 7);
  const per = {}, byAction = {};
  for (const k of await st.list(`usage/${month}/`)) {
    const [, , org, rest] = k.split('/'); const [, action, calls, i, o, cr, cw] = String(rest || '').split('~');
    const m = { calls: +calls || 0, in: +i || 0, out: +o || 0, cacheRead: +cr || 0, cacheWrite: +cw || 0 };
    for (const [bag, key] of [[per, org], [byAction, action]]) {
      const t = bag[key] || (bag[key] = { requests: 0, calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0 });
      t.requests++; for (const f of ['calls', 'in', 'out', 'cacheRead', 'cacheWrite']) t[f] += m[f];
    }
  }
  const fin = bag => Object.fromEntries(Object.entries(bag).map(([k, t]) => [k, { ...t, usd: +usdOf(t).toFixed(4) }]));
  return { month, companies: fin(per), byAction: fin(byAction) };
}
const parseLogKey = (k) => {
  const [, month, org, rest] = k.split('/');
  const [at, action, u] = String(rest || '').split('~');
  let user = ''; try { user = Buffer.from(u || '', 'base64url').toString(); } catch (e) {}
  return { key: k, month, org, at, action, user };
};

async function signIn(st, email, password) {
  email = norm(email);
  const failKey = 'auth/fail/' + sha(email);
  const f = (await st.get(failKey)) || { n: 0, until: 0 };
  if (f.until > Date.now()) return { error: 'Too many attempts. Try again in 15 minutes.' };
  const u = await st.get('auth/user/' + email);
  const ok = u && u.active !== false && bcrypt.compareSync(String(password || ''), u.hash);
  if (!ok) {
    f.n = (f.n || 0) + 1; if (f.n >= 8) { f.until = Date.now() + 15 * 60000; f.n = 0; }
    await st.set(failKey, f);
    return { error: 'Wrong email or password' };
  }
  if (u.org !== MAIN) { const o = await st.get('auth/org/' + u.org); if (!o || o.active === false) return { error: 'This company account is suspended. Contact Green Lane.' }; }
  if (f.n) await st.del(failKey);
  // one live session per account: each sign-in stamps a new session id, so the previous token stops working on its
  // next request (newest wins). Someone needing two people signed in at once uses separate accounts (enterprise).
  // Written compare-and-set: if the person was switched off, reset or changed while the password was being checked,
  // the sign-in is refused rather than writing the old record back over the admin's change.
  const saved = await updateRec(st, 'auth/user/' + email, cur => {
    if (cur.active === false || cur.hash !== u.hash || (cur.tokenVersion || 0) !== (u.tokenVersion || 0)) return false;
    cur.sid = crypto.randomBytes(9).toString('base64url'); cur.lastLogin = new Date().toISOString(); return cur;
  });
  if (!saved) return { error: 'Your account changed while you were signing in — please sign in again.' };
  const token = makeToken(saved);
  return { token, user: { email, name: saved.name, org: saved.org, role: saved.role, mustChange: !!saved.mustChange } };
}

// Read → change → write a stored record without losing someone else's write that lands in between (the user record
// is touched by sign-ins, password changes and admin edits, with a slow bcrypt step in the middle). Retries on
// conflict; the change function sees the fresh record each time and may return false to abandon.
async function updateRec(st, key, change) {
  if (typeof st.getMeta !== 'function') {   // a minimal store (no compare-and-set): plain read → write
    const data = await st.get(key); if (!data) return null;
    const next = change({ ...data }); if (next === false) return false;
    await st.set(key, next); return next;
  }
  for (let i = 0; i < 6; i++) {
    const { data, etag } = await st.getMeta(key);
    if (!data) return null;
    const next = change({ ...data });
    if (next === false) return false;
    if (!etag) { await st.set(key, next); return next; }   // a store without etags (plain test double)
    const r = await st.setIf(key, next, { etag });
    if (r && r.modified) return next;
  }
  throw new Error('That record is busy — try again');
}

async function signOut() { /* tokens are dropped by the browser; switching a person off or resetting their password ends all their sessions */ }

async function changePassword(st, who, oldPw, newPw) {
  if (who.role === 'owner' && who.email === 'owner') return { error: 'The owner signs in with the AVA admin password, which is changed in AVA' };
  if (String(newPw || '').length < 10) return { error: 'Use at least 10 characters' };
  const u = await st.get('auth/user/' + who.email);
  if (!u || !bcrypt.compareSync(String(oldPw || ''), u.hash)) return { error: 'Current password is wrong' };
  const hash = bcrypt.hashSync(String(newPw), 10);
  const saved = await updateRec(st, 'auth/user/' + who.email, cur => {
    if (cur.hash !== u.hash) return false;   // the password changed (or was reset) meanwhile — don't overwrite it
    cur.hash = hash; cur.mustChange = false; cur.pwChanged = new Date().toISOString(); return cur;
  });
  if (!saved) return { error: 'Your password was changed elsewhere just now — sign in again and retry.' };
  return { ok: true };
}

// ---------------------------------------------------------------- administration
// Blob listings can lag a little after a write, so companies and people are also kept in index records,
// which read back at once. Listing = index ∪ list.
async function indexAdd(st, name, id) { const k = 'auth/index/' + name; const ix = (await st.get(k)) || []; if (!ix.includes(id)) { ix.push(id); await st.set(k, ix); } }
async function allIds(st, name, prefix) { const ix = (await st.get('auth/index/' + name)) || []; const listed = (await st.list(prefix)).map((k) => k.slice(prefix.length)); return [...new Set([...ix, ...listed])]; }
const canManage = (who, org) => who.role === 'owner' || (who.role === 'admin' && who.org === org);

async function listOrgs(st) {
  const ids = await allIds(st, 'orgs', 'auth/org/');
  const orgs = (await Promise.all(ids.map((id) => st.get('auth/org/' + id)))).filter(Boolean);
  return [{ id: MAIN, name: 'Green Lane (own entries)', plan: 'owner', active: true, created: null }, ...orgs.sort((a, b) => a.name.localeCompare(b.name))];
}

async function createOrg(st, who, { name, plan, contact }) {
  if (who.role !== 'owner') return { error: 'Only the Green Lane owner can add companies' };
  const id = slug(name); if (!id || id === MAIN) return { error: 'Give the company a name' };
  if (await st.get('auth/org/' + id)) return { error: 'A company with that name already exists' };
  const o = { id, name: String(name).trim().slice(0, 80), plan: String(plan || 'trial').slice(0, 30), contact: String(contact || '').slice(0, 120), active: true, created: new Date().toISOString() };
  if (o.plan === 'trial') o.trialEnds = trialEndsFrom(Date.now(), TRIAL_DAYS);
  await st.set('auth/org/' + id, o); await indexAdd(st, 'orgs', id);
  if (o.plan === require('./greenlane-credits').PLAN) await require('./greenlane-credits').welcome(st, id);   // 3 welcome credits
  return { ok: true, org: o };
}

// Trial companies: when the trial ends (14 days from being added; the owner can extend it)
const TRIAL_DAYS = 14;
const trialEndsFrom = (from, days) => new Date(from + days * 864e5).toISOString();
async function updateOrg(st, who, { id, active, plan, name, offlineDays, trialDays, receivesBarrels }) {
  if (who.role !== 'owner') return { error: 'Only the Green Lane owner can change companies' };
  const o = await st.get('auth/org/' + id); if (!o) return { error: 'No such company' };
  if (active !== undefined) o.active = !!active;
  if (plan) { const was = o.plan; o.plan = String(plan).slice(0, 30);
    // put on a trial (again): a fresh 14 days, unless one is still running
    if (o.plan === 'trial' && was !== 'trial' && !(o.trialEnds && Date.parse(o.trialEnds) > Date.now())) o.trialEnds = trialEndsFrom(Date.now(), TRIAL_DAYS);
    // first time on Per entry: 3 welcome credits (once per company, ever)
    if (o.plan === require('./greenlane-credits').PLAN) await require('./greenlane-credits').welcome(st, id); }
  if (trialDays !== undefined && trialDays !== null && trialDays !== '') {   // extend: from today, or from the current end if that's later
    const n = Math.max(1, Math.min(60, Math.round(Number(trialDays) || 0)));
    o.trialEnds = trialEndsFrom(Math.max(Date.now(), Date.parse(o.trialEnds || 0) || 0), n); }
  if (name) o.name = String(name).slice(0, 80);
  // a forwarder that checks and seals barrels at its own warehouse (shipper rights in the barrel register); only the owner turns it on
  if (receivesBarrels !== undefined && receivesBarrels !== null) o.receivesBarrels = !!receivesBarrels;
  if (offlineDays !== undefined && offlineDays !== null && offlineDays !== '') o.offlineDays = Math.max(0, Math.min(30, Math.round(Number(offlineDays) || 0)));
  await st.set('auth/org/' + id, o);
  return { ok: true, org: o };
}

// A company's Customs codes: filled into its degroupage and house air waybill files so brokers only type what changes per flight.
// Not secrets (they're printed on Customs documents); the IATA service login is never kept here.
const CUSTOMS_FIELDS = { consolidator: 17, declarant: 17, officeAir: 5, officeSea: 5, shedAir: 17, shedSea: 17, originAir: 5, airlines: 40, iataFiler: 35 };
function cleanCustoms(c) {
  const out = {}, errors = [];
  for (const [k, max] of Object.entries(CUSTOMS_FIELDS)) {
    let v = String((c || {})[k] == null ? '' : c[k]).toUpperCase().replace(/[^A-Z0-9 ,#/.-]/g, '').replace(/\s+/g, ' ').trim();
    if (k === 'airlines') v = [...new Set(v.split(/[ ,]+/).filter(Boolean))].join(', ');
    if (v.length > max) errors.push(`${k} is ${v.length} characters (at most ${max})`);
    if (v) out[k] = v;
  }
  if (out.officeAir && !/^[A-Z]{5}$/.test(out.officeAir)) errors.push('Air customs office must be 5 letters (e.g. VCAIA)');
  if (out.officeSea && !/^[A-Z]{5}$/.test(out.officeSea)) errors.push('Sea customs office must be 5 letters (e.g. VCKTN)');
  if (out.originAir && !/^[A-Z]{3}([A-Z]{2})?$/.test(out.originAir)) errors.push('Airport of origin must be 3 letters (MIA) or a 5-letter location code (USMIA)');
  if (out.airlines && !out.airlines.split(', ').every(a => /^[A-Z0-9]{2}$/.test(a))) errors.push('Airlines must be 2-character codes, e.g. AA, B6');
  return { codes: out, errors };
}
async function getCustomsCodes(st, who, org) {
  org = org || who.org;
  if (!canManage(who, org) && who.org !== org) return { error: 'Not allowed' };
  const o = await st.get('auth/org/' + org); if (!o) return { error: 'No such company' };
  return { ok: true, org, name: o.name, codes: o.customs || {}, canEdit: canManage(who, org) };
}
async function setCustomsCodes(st, who, org, codes) {
  org = org || who.org;
  if (!canManage(who, org) || org === MAIN) return { error: 'Only the company admin or the Green Lane owner can change these' };
  const o = await st.get('auth/org/' + org); if (!o) return { error: 'No such company' };
  const c = cleanCustoms(codes); if (c.errors.length) return { error: c.errors.join('; ') };
  o.customs = c.codes; await st.set('auth/org/' + org, o);
  return { ok: true, org, codes: o.customs };
}

// How a company shares out batch work: 'lead' (admin hands out waybills), 'queue' (brokers pull the next one),
// 'both' (lead pre-assigns the tricky ones, the rest go to the queue). An admin sets it for their own company.
const BATCH_MODES = ['lead', 'queue', 'both'];
async function setCompanyBatchMode(st, who, mode) {
  if (!canManage(who, who.org) || who.org === MAIN) return { error: 'Admins only' };
  if (!BATCH_MODES.includes(mode)) return { error: 'Pick lead, queue or both' };
  const o = await st.get('auth/org/' + who.org); if (!o) return { error: 'No such company' };
  o.batchAssign = mode; await st.set('auth/org/' + who.org, o);
  return { ok: true, batchAssign: mode };
}
// The brokers of a company (email + name), for the lead's assignment menu
async function brokersOf(st, who) {
  const list = await listUsers(st, who, who.org);
  return list.filter(u => u.active !== false).map(u => ({ email: u.email, name: u.name, role: u.role }));
}

async function listUsers(st, who, org) {
  const ids = await allIds(st, 'users', 'auth/user/');
  const users = (await Promise.all(ids.map((e) => st.get('auth/user/' + e)))).filter(Boolean)
    .filter((u) => who.role === 'owner' ? (!org || u.org === org) : u.org === who.org)
    .map((u) => ({ email: u.email, name: u.name, org: u.org, role: u.role, active: u.active !== false, created: u.created, lastLogin: u.lastLogin || null, mustChange: !!u.mustChange }));
  return users.sort((a, b) => a.org.localeCompare(b.org) || a.name.localeCompare(b.name));
}

async function createUser(st, who, { org, email, name, role }, knownOrg) {
  email = norm(email); org = who.role === 'owner' ? (org || MAIN) : who.org;
  if (!canManage(who, org)) return { error: 'Not allowed' };
  if (!validEmail(email)) return { error: 'Enter a valid email address' };
  if (!String(name || '').trim()) return { error: 'Enter the person\'s name' };
  if (!ROLES.includes(role)) role = 'broker';
  // knownOrg: the company was just made in this same step (the store can take a moment to show it to a fresh read)
  if (org !== MAIN && !(knownOrg && knownOrg.id === org) && !(await st.get('auth/org/' + org))) return { error: 'No such company' };
  if (await st.get('auth/user/' + email)) return { error: 'That email already has an account' };
  const pw = tempPassword();
  const u = { email, name: String(name).trim().slice(0, 80), org, role, active: true, hash: bcrypt.hashSync(pw, 10), mustChange: true, created: new Date().toISOString(), createdBy: who.email };
  await st.del('auth/gone/' + email).catch(() => {});
  await st.set('auth/user/' + email, u); await indexAdd(st, 'users', email);
  return { ok: true, tempPassword: pw, user: { email, name: u.name, org, role } };
}

async function updateUser(st, who, { email, active, role, resetPassword }) {
  email = norm(email);
  const u = await st.get('auth/user/' + email); if (!u) return { error: 'No such user' };
  if (!canManage(who, u.org)) return { error: 'Not allowed' };
  if (who.email === email && active === false) return { error: 'You can\'t switch off your own account' };
  const out = { ok: true };
  let hash = null; if (resetPassword) { out.tempPassword = tempPassword(); hash = bcrypt.hashSync(out.tempPassword, 10); }
  // applied compare-and-set to the fresh record, so a sign-in landing meanwhile keeps its session id
  const saved = await updateRec(st, 'auth/user/' + email, cur => {
    if (active !== undefined) cur.active = !!active;
    if (role && ROLES.includes(role)) cur.role = role;
    if (hash) { cur.hash = hash; cur.mustChange = true; }
    if (active === false || resetPassword) cur.tokenVersion = (cur.tokenVersion || 0) + 1;   // ends their sessions
    return cur;
  });
  if (!saved) return { error: 'No such user' };
  return out;
}

// Removing: a person (owner, or their company's admin), or an empty company (owner only).
async function deleteUser(st, who, { email }) {
  email = norm(email); const u = await st.get('auth/user/' + email); if (!u) return { error: 'No such user' };
  if (!canManage(who, u.org)) return { error: 'Not allowed' };
  if (who.email === email) return { error: 'You can\'t remove your own account' };
  await st.set('auth/gone/' + email, { at: new Date().toISOString(), by: who.email });
  await st.del('auth/user/' + email);
  const ix = ((await st.get('auth/index/users')) || []).filter((e) => e !== email); await st.set('auth/index/users', ix);
  return { ok: true };
}
async function deleteOrg(st, who, { id }) {
  if (who.role !== 'owner') return { error: 'Only the Green Lane owner can remove companies' };
  if (!id || id === MAIN) return { error: 'Not allowed' };
  if ((await listUsers(st, who, id)).length) return { error: 'Remove the company\'s people first' };
  await st.del('auth/org/' + id);
  const ix = ((await st.get('auth/index/orgs')) || []).filter((x) => x !== id); await st.set('auth/index/orgs', ix);
  return { ok: true };
}

// Usage for a month: counts per company from the log keys; the latest events with their details.
// Enquiries from the public demo page's form (owner only): newest first, a page at a time
async function enquiries(st, { show, page } = {}) {
  const keys = (await st.list('enquiry/')).sort().reverse();
  const all = (await Promise.all(keys.map(async (k) => ({ id: k.slice(8), ...((await st.get(k)) || {}) })))).filter((e) => e.at);
  const open = all.filter((e) => !e.handled).length;
  const list = show === 'all' ? all : show === 'handled' ? all.filter((e) => e.handled) : all.filter((e) => !e.handled);
  const pages = Math.max(1, Math.ceil(list.length / ACTIVITY_PAGE)), p = Math.min(Math.max(0, Math.trunc(Number(page) || 0)), pages - 1);
  return { show: show || 'open', open, total: list.length, page: p, pages, pageSize: ACTIVITY_PAGE, rows: list.slice(p * ACTIVITY_PAGE, (p + 1) * ACTIVITY_PAGE) };
}
async function enquiryUpdate(st, who, { id, handled, remove }) {
  const k = 'enquiry/' + String(id || '').replace(/[^a-zA-Z0-9-]/g, ''); const e = await st.get(k); if (!e) return { error: 'No such enquiry' };
  if (remove) { await st.del(k); return { ok: true, removed: true }; }
  if (handled) { e.handled = new Date().toISOString(); e.handledBy = who.name || who.email; } else { delete e.handled; delete e.handledBy; }
  await st.set(k, e); return { ok: true };
}
// Setting up an account in one step: the company (or an existing one) and its Company admin login.
// From an enquiry (id given) the details default to what they sent, and the enquiry is marked handled.
async function setupAccount(st, who, { id, orgName, plan, existingOrg, name, email, phone }) {
  if (who.role !== 'owner') return { status: 403, error: 'Owner only' };
  let k = null, e = {};
  if (id) { k = 'enquiry/' + String(id).replace(/[^a-zA-Z0-9-]/g, ''); e = await st.get(k); if (!e) return { status: 404, error: 'No such enquiry' }; }
  if (!plan && e.plan) plan = { 'Single entries': 'per-entry', 'Enterprise': 'enterprise' }[e.plan];
  email = norm(email || e.email || (/@/.test(e.contact || '') ? e.contact : '') || '');
  if (!validEmail(email)) return { status: 400, error: 'Enter a valid email address' };
  const had = await st.get('auth/user/' + email);
  if (had) { const o = await st.get('auth/org/' + had.org); return { status: 409, userExists: true, error: `${email} already has a login, at ${o ? o.name : had.org}.`, org: { id: had.org, name: o ? o.name : had.org } }; }
  let org;
  if (existingOrg) { const id = slug(existingOrg); org = await st.get('auth/org/' + id) || (await listOrgs(st)).find((o) => o.id === id); if (!org) return { status: 404, error: 'That company no longer exists' }; }
  else {
    const nm = String(orgName || e.company || e.name || '').trim(); if (!nm) return { status: 400, error: 'Give the company a name' };
    const same = await st.get('auth/org/' + slug(nm));
    if (same) return { status: 409, orgExists: true, error: `A company called ${same.name} already exists.`, org: { id: same.id, name: same.name } };
    const c = await createOrg(st, who, { name: nm, plan: plan || 'trial', contact: [email, phone || e.phone].filter(Boolean).join(' · ') });
    if (c.error) return { status: 400, error: c.error }; org = c.org;
  }
  const u = await createUser(st, who, { org: org.id, email, name: String(name || e.name || '').trim() || email, role: 'admin' }, org);
  if (u.error) return { status: 400, error: u.error };
  if (k) { e.handled = new Date().toISOString(); e.handledBy = who.name || who.email; e.setup = { org: org.id, orgName: org.name, email, at: e.handled }; await st.set(k, e); }
  return { status: 200, ok: true, org: { id: org.id, name: org.name, plan: org.plan }, user: u.user, tempPassword: u.tempPassword };
}
// Recent activity, a page at a time (newest first), for one company or all; a company admin sees only their own
const ACTIVITY_PAGE = 15;
async function activity(st, who, { month, org, page } = {}) {
  month = /^\d{4}-\d{2}$/.test(month || '') ? month : new Date().toISOString().slice(0, 7);
  const only = who.role === 'owner' ? (org ? String(org).replace(/[^a-z0-9-]/gi, '') : null) : who.org;
  const keys = (await st.list(`log/${month}/${only ? only + '/' : ''}`)).map(parseLogKey).sort((a, b) => b.at.localeCompare(a.at));
  const pages = Math.max(1, Math.ceil(keys.length / ACTIVITY_PAGE)), p = Math.min(Math.max(0, Math.trunc(Number(page) || 0)), pages - 1);
  const rows = (await Promise.all(keys.slice(p * ACTIVITY_PAGE, (p + 1) * ACTIVITY_PAGE).map((k) => st.get(k.key)))).filter(Boolean);
  return { month, org: only, page: p, pages, total: keys.length, pageSize: ACTIVITY_PAGE, rows };
}
async function monitor(st, who, month) {
  month = /^\d{4}-\d{2}$/.test(month || '') ? month : new Date().toISOString().slice(0, 7);
  const orgFilter = who.role === 'owner' ? null : who.org;
  const keys = (await st.list(`log/${month}/${orgFilter ? orgFilter + '/' : ''}`)).map(parseLogKey);
  const per = {};
  for (const k of keys) {
    const o = per[k.org] || (per[k.org] = { org: k.org, signIns: 0, photosRead: 0, linesClassified: 0, entriesSaved: 0, xmlExports: 0, users: new Set(), lastActive: null });
    if (k.action === 'signin') o.signIns++;
    if (k.action === 'read') o.photosRead++;
    if (k.action === 'classify') o.linesClassified++;
    if (k.action === 'save') o.entriesSaved++;
    if (k.action === 'export') o.xmlExports++;
    if (k.action === 'offlinesync' && (!o.lastOffline || k.at > o.lastOffline)) o.lastOffline = k.at;
    if (k.user) o.users.add(k.user);
    if (!o.lastActive || k.at > o.lastActive) o.lastActive = k.at;
  }
  const orgs = who.role === 'owner' ? await listOrgs(st) : [{ id: who.org, name: who.orgName }];
  return {
    month,
    companies: orgs.map((o) => { const p = per[o.id] || {}; return { id: o.id, name: o.name, plan: o.plan, active: o.active !== false, receivesBarrels: !!o.receivesBarrels, signIns: p.signIns || 0, photosRead: p.photosRead || 0, linesClassified: p.linesClassified || 0, entriesSaved: p.entriesSaved || 0, xmlExports: p.xmlExports || 0, activeUsers: p.users ? p.users.size : 0, lastActive: p.lastActive || null, offlineDays: o.id === MAIN ? OFFLINE_DEFAULT_DAYS : offlineDaysFor(o), offlineAllowed: o.id === MAIN || OFFLINE_PLANS.includes(o.plan), lastOffline: p.lastOffline || null, trialEnds: o.plan === 'trial' ? o.trialEnds || null : null }; }),
  };
}

module.exports = { CUSTOMS_FIELDS, cleanCustoms, getCustomsCodes, setCustomsCodes, setupAccount, enquiries, enquiryUpdate, activity, recordUsage, usageReport, TRIAL_DAYS, OFFLINE_PLANS, BATCH_PLANS, batchAllowed, offlineDaysFor, offlineLicence, readOfflineLicence, OFFLINE_DEFAULT_DAYS, deleteUser, deleteOrg, makeToken, readToken, MAIN, scoped, identify, log, parseLogKey, signIn, signOut, changePassword, canManage, listOrgs, createOrg, updateOrg, listUsers, createUser, updateUser, monitor, norm, sha, BATCH_MODES, setCompanyBatchMode, brokersOf };
