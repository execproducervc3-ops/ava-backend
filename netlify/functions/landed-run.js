// Landed collector: reads ONE BE FORWARD stock list page per run (every 20 minutes), so the site sees about three
// page loads an hour. It walks a fixed list of body type x page, stores each page's cars with their St Vincent landed
// cost, and rebuilds one index of everything seen in the last 36 hours.
const L = require('./landed-core');

const STORE = 'landed';
const FRESH_MS = 36 * 3600 * 1000;
const UA = 'Mozilla/5.0 (compatible; LandedSVG/0.1; +https://askvincy.com)';
// body type -> pages of 100 cars (newest first)
const PLAN = [[6, 5], [4, 5], [3, 5], [15, 5], [5, 2], [18, 2], [1, 2], [2, 2]];
const SLOTS = PLAN.flatMap(([b, n]) => Array.from({ length: n }, (_, i) => ({ body: b, page: i + 1 })));
const yearFrom = (now) => new Date(now || Date.now()).getUTCFullYear() - 12;

async function fetchPage(url, ms = 20000) {
  const t0 = Date.now();
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'en' } });
    const html = await r.text();
    return { status: r.status, html, bytes: html.length, ms: Date.now() - t0 };
  } catch (e) { return { status: 0, error: e.name === 'AbortError' ? 'timeout' : e.message, html: '', bytes: 0, ms: Date.now() - t0 }; }
  finally { clearTimeout(timer); }
}

// one page: fetch, parse, assess; returns what was stored
async function collectSlot(st, slot, now) {
  const url = L.listUrl({ body: slot.body, page: slot.page, yearFrom: yearFrom(now) });
  const f = await fetchPage(url);
  const parsed = f.status === 200 ? L.parseList(f.html) : { total: null, cars: [] };
  const reasons = {};
  const cars = [];
  for (const c of parsed.cars) {
    const a = L.assess(c, now);
    if (a.eligible) cars.push({ ...a, body: L.BODIES[slot.body] });
    else reasons[a.why] = (reasons[a.why] || 0) + 1;
  }
  const rec = { at: new Date(now || Date.now()).toISOString(), slot, status: f.status, error: f.error || null, ms: f.ms, bytes: f.bytes, matched: parsed.total, parsed: parsed.cars.length, eligible: cars.length, reasons, cars };
  // keep the last good page if this fetch failed, so one bad run doesn't empty the catalogue
  if (f.status === 200 && parsed.cars.length) await st.setJSON(`page/${slot.body}-${slot.page}`, rec);
  return rec;
}

async function rebuildIndex(st, now) {
  const t = Date.now();
  const seen = new Map();
  const { blobs } = await st.list({ prefix: 'page/' });
  for (const b of blobs) {
    const p = await st.get(b.key, { type: 'json' });
    if (!p || t - Date.parse(p.at) > FRESH_MS) continue;
    for (const c of p.cars) if (!seen.has(c.ref)) seen.set(c.ref, { ...c, seenAt: p.at });
  }
  const idx = { at: new Date(now || t).toISOString(), count: seen.size, cars: [...seen.values()] };
  await st.setJSON('index', idx);
  return idx;
}

async function runOnce(st, now) {
  const state = (await st.get('state', { type: 'json' })) || { i: 0, runs: 0 };
  const slot = SLOTS[state.i % SLOTS.length];
  const rec = await collectSlot(st, slot, now);
  const idx = await rebuildIndex(st, now);
  const next = { i: (state.i + 1) % SLOTS.length, runs: (state.runs || 0) + 1, last: { at: rec.at, slot, status: rec.status, error: rec.error, ms: rec.ms, parsed: rec.parsed, eligible: rec.eligible, matched: rec.matched, reasons: rec.reasons }, indexCount: idx.count, failsInARow: rec.status === 200 && rec.parsed ? 0 : (state.failsInARow || 0) + 1 };
  await st.setJSON('state', next);
  return next;
}

module.exports = { STORE, SLOTS, fetchPage, collectSlot, rebuildIndex, runOnce, yearFrom };
