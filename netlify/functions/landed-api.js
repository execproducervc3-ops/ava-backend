// Landed API. Listings are BE FORWARD's: they are shown only to the signed-in admin until BE FORWARD gives
// written permission (their terms, clause 5). Public actions return counts and health only, never listings.
//   GET  ?action=status            public: catalogue size, last collector run
//   GET  ?action=ping              public, at most once per 10 min: can this server read the stock list? (no listings)
//   GET  ?action=tariff&q=dress    public: SVG tariff lines for goods (text match, then AI headings, cached, capped daily)
//   GET  ?action=forwarders        public: forwarders and their published rates
//   POST ?action=calc              public: landed cost of a vehicle or a basket of goods (figures the user typed)
//   POST ?action=read              public: { url } or { images: [{ data, type }] } (up to 8) -> the item(s) and price, read by AI
//   POST ?action=classify          public: { items } -> the SVG tariff line for each (Green Lane's classifier)
//   POST ?action=login             admin password check
//   POST ?action=search            admin: filtered cars
const { getStore, connectLambda } = require('@netlify/blobs');
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const L = require('./landed-core');
const R = require('./landed-run');
let G = null; const goods = () => G || (G = require('./landed-goods'));   // loads the SVG tariff: only when needed
const AI_PER_DAY = 400, READS_PER_DAY = 1500, IMG_PER_DAY = 3000;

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
    if (q.action === 'tariff') {
      const text = String(q.q || '').trim().slice(0, 80);
      if (!text) return json(200, { lines: [], headings: [] });
      const lines = goods().tariffSearch(text);
      let headings = [];
      const words = text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w));
      if (words.length && q.ai !== '0') {
        const key = 'ai/q/' + words.join('-').slice(0, 80);
        const hit = await st.get(key, { type: 'json' });
        if (hit) headings = hit.headings;
        else {
          const dayKey = 'ai/day/' + new Date().toISOString().slice(0, 10);
          const used = Number(await st.get(dayKey)) || 0;
          if (used < AI_PER_DAY) {
            await st.set(dayKey, String(used + 1));
            try {
              const gl = require('./greenlane-core');
              const pickL = (L) => ({ code: L.code, desc: L.desc, hs: L.hs, duty: L.duty, excise: L.excise, exciseKind: L.exciseKind, exciseUnit: L.exciseUnit, csc: L.csc, vat: L.vat, dbl: L.dbl });
              headings = (await gl.searchHeadings(text)).map((h) => ({ hs6: h.hs6, label: h.label, why: h.why, lines: h.lines.map(pickL) }));
              await st.setJSON(key, { at: new Date().toISOString(), headings });
            } catch (e) { console.error('landed tariff ai', e.message); }
          }
        }
      }
      return json(200, { lines, headings });
    }
    if (q.action === 'forwarders') return json(200, { forwarders: require('./landed-forwarders').list() });
    if (q.action === 'calc' && event.httpMethod === 'POST') {
      const b = JSON.parse(event.body || '{}');
      if (b.kind === 'vehicle') return json(200, { kind: 'vehicle', ...L.vehicleCost(b.vehicle || {}) });
      const order = { ...(b.order || {}) };
      const cur = String(order.currency || 'USD').toUpperCase();
      if (!['USD', 'XCD'].includes(cur)) {   // Customs' rate for this currency, as kept in Green Lane
        const T = (await getStore({ name: 'greenlane' }).get('codes/customsRates', { type: 'json' }).catch(() => null)) || {};
        if (T[cur] && T[cur].rate > 0) order.rateXcd = T[cur].rate;
        else return json(200, { kind: 'goods', error: `Prices are in ${cur}, and the Customs rate for ${cur} isn't set yet. Convert to US$ for now.` });
      }
      return json(200, { kind: 'goods', ...goods().goodsCost(order) });
    }
    if (q.action === 'img' && event.httpMethod === 'POST') {   // a link item's product picture, for the price card
      const dayKey = 'ai/img/' + new Date().toISOString().slice(0, 10);
      const used = Number(await st.get(dayKey)) || 0;
      if (used >= IMG_PER_DAY) return json(429, { error: 'busy' });
      await st.set(dayKey, String(used + 1));
      const b = JSON.parse(event.body || '{}');
      return json(200, await require('./landed-read').fetchImage(b.url));
    }
    if ((q.action === 'read' || q.action === 'classify' || q.action === 'look') && event.httpMethod === 'POST') {
      if ((event.body || '').length > 7000000) return json(413, { error: 'That picture is too big. Try a smaller screenshot.' });
      const dayKey = 'ai/reads/' + new Date().toISOString().slice(0, 10);
      const used = Number(await st.get(dayKey)) || 0;
      if (used >= READS_PER_DAY) return json(429, { error: 'Landed is busy today. Please try again tomorrow.' });
      await st.set(dayKey, String(used + 1));
      const RD = require('./landed-read');
      const b = JSON.parse(event.body || '{}');
      if (q.action === 'look') {   // a shop's logo or post -> its look, for price cards
        if (!b.image || !b.image.data || String(b.image.data).length > 4500000) return json(400, { error: 'Add your logo or one of your posts.' });
        return json(200, await RD.readLook(String(b.image.data), String(b.image.type || ''), b.palette));
      }
      if (q.action === 'classify') {   // stage A (subheadings + candidates), then stage B (the SVG line): two short calls
        const its = Array.isArray(b.items) ? b.items : [];
        if (b.stage === 'B') return json(200, { lines: await RD.classifyB(its) });
        return json(200, { items: await RD.classifyA(its) });
      }
      if (Array.isArray(b.images) && b.images.length) return json(200, await RD.readImages(b.images));
      if (b.image && b.image.data) return json(200, await RD.readImage(String(b.image.data), String(b.image.type || '')));
      if (b.url) {
        const r = await RD.readLink(b.url);
        if (r.error) return json(200, { error: r.error });
        if (r.blocked) return json(200, { blocked: true, host: r.host, error: `${r.host} doesn't let us read its pages. Take a screenshot of the item and upload that instead.` });
        return json(200, r);
      }
      return json(400, { error: 'Paste a link or add a screenshot.' });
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
