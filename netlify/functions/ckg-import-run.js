// Scheduled every minute. While a C.K. Greaves import is running (started from the admin
// page), reads up to 3 department pages per minute from ckgreaves.com, a few seconds apart,
// and saves them as held offers (see ckg-import.js). Does nothing when no import is running.
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const ck = require('./ckg-import');

const PAGES_PER_RUN = 3, GAP_MS = 6000, BUDGET_MS = 21000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function step(state) {
  if (!state.depts || !state.depts.length) {
    const { html } = await ck.fetchPage(`${ck.SITE}/departments/170-baking/`);
    state.depts = ck.parseDepartments(html);
    if (!state.depts.length) throw new Error("Couldn't find the department list on ckgreaves.com (the page layout may have changed).");
    state.d = 0; state.page = 1; state.last = null;
    return;
  }
  const dept = state.depts[state.d];
  const url = `${ck.SITE}/departments/${dept.slug}/${state.page > 1 ? `page/${state.page}/` : ''}`;
  const { status, html } = await ck.fetchPage(url);
  const items = status === 404 ? [] : ck.parseProducts(html);
  if (state.page === 1) state.last = ck.lastPage(html, dept.slug);
  const r = await ck.saveItems(supabase, state.listing_id, dept.name, items, `run:${String(state.started || '').slice(0, 16)}`);
  const c = state.counts || (state.counts = { pages: 0, found: 0, saved: 0, unchanged: 0, skipped: {} });
  c.pages++; c.found += items.length; c.saved += r.saved; c.unchanged += r.unchanged;
  for (const [k, v] of Object.entries(r.skipped)) c.skipped[k] = (c.skipped[k] || 0) + v;
  const d = (state.byDept || (state.byDept = {}));
  d[dept.name] = (d[dept.name] || 0) + items.length;
  if (state.page === 1 && items.length === 0 && status !== 404) state.warnings = [...(state.warnings || []), `${dept.name}: no products found on its first page`].slice(-10);

  if (!items.length || state.page >= (state.last || 1)) { state.d++; state.page = 1; state.last = null; }
  else state.page++;
  if (state.d >= state.depts.length) { state.status = 'done'; state.finished = new Date().toISOString(); }
}

exports.handler = async () => {
  const t0 = Date.now();
  const state = await ck.getState(supabase);
  if (state.status !== 'running') return { statusCode: 200, body: 'idle' };
  if (state.lock && Date.now() - Date.parse(state.lock) < 55000) return { statusCode: 200, body: 'busy' };
  state.lock = new Date().toISOString();
  await ck.putState(supabase, state);
  let n = 0;
  try {
    while (state.status === 'running' && n < PAGES_PER_RUN && Date.now() - t0 < BUDGET_MS) {
      if (n) await sleep(GAP_MS);
      await step(state);
      n++;
      state.fails = 0;
    }
  } catch (e) {
    state.fails = (state.fails || 0) + 1;
    state.last_error = `${new Date().toISOString().slice(0, 16)}: ${e.message}`.slice(0, 400);
    // Stop politely after repeated failures (site down, blocked, or layout changed).
    if (state.fails >= 5) state.status = 'paused';
  }
  // Re-read so a Pause pressed on the admin page during this run is kept.
  const latest = await ck.getState(supabase);
  if (latest.status === 'paused' && state.status === 'running') state.status = 'paused';
  state.lock = null;
  await ck.putState(supabase, state);
  return { statusCode: 200, body: JSON.stringify({ pages: n, status: state.status }) };
};
