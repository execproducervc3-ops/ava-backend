// Scheduled every minute: moves every running website stock source forward a little
// (up to 2 pages each, 6 s apart, within ~22 s), and restarts finished ones when their
// recheck is due. Idle when nothing is running. Sources live in the stock_sources table.
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const stock = require('./stock-core');

const STEPS_EACH = 2, GAP_MS = 6000, BUDGET_MS = 22000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function save(src, fields) {
  await supabase.from('stock_sources').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', src.id);
}

exports.handler = async () => {
  const t0 = Date.now();
  const { data: rows, error } = await supabase.from('stock_sources').select('*').neq('kind', 'spreadsheet').in('status', ['running', 'done']);
  if (error) return { statusCode: 200, body: `stock_sources not ready: ${error.message}` };

  // Finished sources come back round when their recheck is due ("Check for price changes").
  const now = Date.now();
  for (const s of rows || []) {
    if (s.status === 'done' && s.recheck_days > 0 && s.finished_at && now - Date.parse(s.finished_at) > s.recheck_days * 86400e3) {
      s.status = 'running';
      // A menu keeps its settings and fingerprint, so an unchanged menu isn't redrawn.
      s.state = s.kind === 'restaurant_pal'
        ? { started: new Date().toISOString(), include_bar: !!(s.state && s.state.include_bar), hash: s.state && s.state.hash }
        : { started: new Date().toISOString(), money: s.state && s.state.money }; // keeps the currency the admin confirmed
      await save(s, { status: 'running', state: s.state });
    }
  }
  const running = (rows || []).filter(s => s.status === 'running' && !(s.state && s.state.lock && now - Date.parse(s.state.lock) < 55000));
  running.sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)));    // longest-waiting first

  let pages = 0;
  for (const src of running) {
    if (Date.now() - t0 > BUDGET_MS) break;
    src.state = src.state || {};
    if (!src.state.started) src.state.started = new Date().toISOString();
    src.state.lock = new Date().toISOString();
    await save(src, { state: src.state });
    let status = 'running', lastError = src.last_error, finished = null;
    try {
      for (let i = 0; i < STEPS_EACH && Date.now() - t0 < BUDGET_MS; i++) {
        if (i) await sleep(GAP_MS);
        const r = await stock.step(supabase, src);
        pages++;
        src.state.fails = 0;
        src.state.where = r.where || null;
        if (r.done) { status = 'done'; finished = new Date().toISOString(); src.state.where = null; break; }
      }
    } catch (e) {
      src.state.fails = (src.state.fails || 0) + 1;
      lastError = `${new Date().toISOString().slice(0, 16)}: ${e.message}`.slice(0, 400);
      if (src.state.fails >= 5) status = 'paused';           // stop politely after repeated failures
    }
    // Keep a Pause pressed on the admin page while this ran.
    const { data: now2 } = await supabase.from('stock_sources').select('status').eq('id', src.id).maybeSingle();
    if (now2 && now2.status === 'paused' && status === 'running') status = 'paused';
    src.state.lock = null;
    await save(src, { state: src.state, status, last_error: lastError, ...(finished ? { finished_at: finished } : {}) });
  }
  return { statusCode: 200, body: JSON.stringify({ sources: running.length, pages }) };
};
