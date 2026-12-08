// Landed API. Listings are BE FORWARD's: they are shown only to the signed-in admin until BE FORWARD gives
// written permission (their terms, clause 5). Public actions return counts and health only, never listings.
//   GET  ?action=status            public: catalogue size, last collector run
//   GET  ?action=ping              public, at most once per 10 min: can this server read the stock list? (no listings)
//   POST ?action=login             admin password check
//   POST ?action=search            admin: filtered cars
const { getStore, connectLambda } = require('@netlify/blobs');
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const L = require('./landed-core');
const R = require('./landed-run');

const H = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const json = (statusCode, obj) => ({ statusCode, headers: H, body: JSON.stringify(obj) });

async function isAdmin(pw) {
  if (!pw || !process.env.SUPABASE_URL) return false;
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data } = await sb.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  return !!(data && data.password_hash && await bcrypt.compare(pw, data.password_hash));
}

let CACHE = null; // { at, idx }
async function index(st) {
  if (CACHE && Date.now() - CACHE.at < 120000) return CACHE.idx;
  const idx = (await st.get('index', { type: 'json' })) || { at: null, count: 0, cars: [] };
  CACHE = { at: Date.now(), idx };
  return idx;
}

const makeOf = (c) => (String(c.title || '').replace(/^\d{4}\s+/, '').split(' ')[0] || '').toUpperCase();

function search(cars, q = {}) {
  const words = String(q.q || '').toUpperCase().split(/\s+/).filter(Boolean);
  const n = (v) => (v === '' || v == null ? null : Number(v));
  const yearMin = n(q.yearMin), ccMax = n(q.ccMax), landedMax = n(q.landedMax), kmMax = n(q.kmMax);
  let out = cars.filter((c) =>
    (!words.length || words.every((w) => `${c.title} ${c.modelCode} ${c.ref}`.toUpperCase().includes(w))) &&
    (!q.make || makeOf(c) === String(q.make).toUpperCase()) &&
    (!q.body || c.body === q.body) &&
    (!q.fuel || (q.fuel === 'Hybrid' ? /hybrid/i.test(c.fuel) : c.fuel === q.fuel)) &&
    (yearMin == null || c.year >= yearMin) &&
    (ccMax == null || c.cc <= ccMax) &&
    (kmMax == null || (c.mileageKm != null && c.mileageKm <= kmMax)) &&
    (landedMax == null || c.landed <= landedMax));
  const sorts = {
    return: (a, b) => b.returnPct - a.returnPct || a.landed - b.landed,
    landed: (a, b) => a.landed - b.landed,
    newest: (a, b) => (b.year - a.year) || ((b.month || 0) - (a.month || 0)),
    km: (a, b) => (a.mileageKm ?? 1e9) - (b.mileageKm ?? 1e9),
  };
  out = out.sort(sorts[q.sort] || sorts.landed);
  const per = 48, page = Math.max(1, Number(q.page) || 1);
  return { total: out.length, page, pages: Math.ceil(out.length / per), cars: out.slice((page - 1) * per, page * per) };
}

function facets(cars) {
  const count = (f) => Object.entries(cars.reduce((m, c) => { const k = f(c); if (k) m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  return { makes: count(makeOf).slice(0, 30), bodies: count((c) => c.body), fuels: count((c) => (/hybrid/i.test(c.fuel) ? 'Hybrid' : c.fuel)) };
}

exports.handler = async (event) => {
  try { connectLambda(event); } catch (e) {}
  const q = event.queryStringParameters || {};
  const st = getStore({ name: R.STORE });
  try {
    if (q.action === 'status') {
      const s = (await st.get('state', { type: 'json' })) || null;
      const idx = await index(st);
      return json(200, { catalogue: idx.count, builtAt: idx.at, collector: s, slots: R.SLOTS.length });
    }
    if (q.action === 'ping') {
      const last = await st.get('ping', { type: 'json' });
      if (last && Date.now() - Date.parse(last.at) < 10 * 60 * 1000) return json(200, { ...last, cached: true });
      const f = await R.fetchPage(L.listUrl({ body: 3, page: 1, yearFrom: R.yearFrom(), perPage: 25 }));
      const p = f.status === 200 ? L.parseList(f.html) : { total: null, cars: [] };
      const elig = p.cars.map((c) => L.assess(c)).filter((a) => a.eligible).length;
      const rec = { at: new Date().toISOString(), status: f.status, error: f.error || null, ms: f.ms, bytes: f.bytes, matched: p.total, parsed: p.cars.length, eligible: elig, challenge: /captcha|challenge|awswaf/i.test(f.html.slice(0, 5000)) };
      await st.setJSON('ping', rec);
      return json(200, rec);
    }
    if (event.httpMethod !== 'POST') return json(404, { error: 'Not found' });
    const pw = (event.headers || {})['x-admin-secret'];
    if (!(await isAdmin(pw))) return json(401, { error: 'Sign in with the admin password.' });
    if (q.action === 'login') return json(200, { ok: true });
    if (q.action === 'search') {
      const body = JSON.parse(event.body || '{}');
      const idx = await index(st);
      return json(200, { builtAt: idx.at, catalogue: idx.count, facets: facets(idx.cars), ...search(idx.cars, body) });
    }
    return json(404, { error: 'Unknown action' });
  } catch (e) {
    console.error('landed-api', e);
    return json(500, { error: 'Something went wrong' });
  }
};

module.exports.search = search;
module.exports.facets = facets;
