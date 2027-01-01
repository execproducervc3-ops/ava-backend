// AVA's health log: failures worth knowing about, kept in Netlify Blobs (store "ava-health") as one small key each, so
// concurrent requests never overwrite each other. A scheduled watch (health-watch.js) reads them and tells Rohan on Telegram.
// Everything here is best-effort: logging must never slow or break an answer.
const crypto = require('crypto');
const STORE = 'ava-health';
const KEEP_DAYS = 7;

// Kinds: model_error (the model call failed), model_fallback (answered by the backup model), model_timeout (ran out of time),
// tool_error (a lookup threw), qa_fail (a golden question failed), stale (a knowledge area is out of date).
function key(now, kind) { return `ev/${String(now).padStart(14, '0')}-${kind}-${crypto.randomBytes(3).toString('hex')}`; }

function store(getStore) { try { return getStore(STORE); } catch (e) { return null; } }

async function record(st, kind, detail, now = Date.now()) {
  if (!st || process.env.AVA_ENV === 'preview') return false;   // a preview site shares the live health log: its test noise must never reach the alerts
  try {
    const d = {}; for (const [k, v] of Object.entries(detail || {})) d[k] = typeof v === 'string' ? v.slice(0, 300) : v;
    await Promise.race([st.setJSON(key(now, kind), { at: now, kind, ...d }), new Promise((_, r) => setTimeout(() => r(new Error('slow')), 1200))]);
    return true;
  } catch (e) { return false; }
}

async function recent(st, sinceMs, now = Date.now()) {
  const out = []; if (!st) return out;
  const { blobs } = await st.list({ prefix: 'ev/' });
  for (const b of blobs || []) {
    const ts = Number(String(b.key).slice(3, 17)); if (!(ts >= sinceMs)) continue;
    const v = await st.get(b.key, { type: 'json' }).catch(() => null); if (v) out.push(v);
  }
  return out.sort((a, b) => a.at - b.at);
}

async function prune(st, now = Date.now()) {
  const cut = now - KEEP_DAYS * 864e5; let n = 0;
  const { blobs } = await st.list({ prefix: 'ev/' });
  for (const b of blobs || []) if (Number(String(b.key).slice(3, 17)) < cut) { await st.delete(b.key).catch(() => {}); n++; }
  return n;
}

// Turns recent events into alerts. state = { [alertKey]: lastAlertedAtMs }. Same alert is not repeated for 2 hours.
const COOLDOWN = 2 * 3600e3;
function decide(events, state, now = Date.now()) {
  const alerts = [], within = (ms) => events.filter(e => e.at >= now - ms);
  const w = within(15 * 60e3);
  const add = (k, text, cd = COOLDOWN) => { if (!(now - (state[k] || 0) < cd)) alerts.push({ key: k, text }); };

  const modelErr = w.filter(e => e.kind === 'model_error');
  if (modelErr.length >= 3) {
    const sts = [...new Set(modelErr.map(e => e.status || 'network'))].join(', ');
    add('model_error', `🚨 AVA: the AI model failed ${modelErr.length} times in the last 15 minutes (${sts}). ${modelErr.some(e => e.status === 402 || /credit|billing/i.test(e.message || '')) ? 'Check the Anthropic balance.' : modelErr.some(e => e.status === 401) ? 'Check ANTHROPIC_API_KEY in Netlify.' : 'Usually a short outage; if it lasts, check status.anthropic.com.'}`);
  }
  const fb = w.filter(e => e.kind === 'model_fallback');
  if (fb.length >= 5) add('model_fallback', `⚠️ AVA: ${fb.length} answers in 15 minutes came from the backup model because the main one was failing. Answers may be thinner.`);
  const to = w.filter(e => e.kind === 'model_timeout');
  if (to.length >= 5) add('model_timeout', `⚠️ AVA: ${to.length} answers ran out of time in the last 15 minutes. The model or a lookup is slow.`);

  const byTool = {}; for (const e of w.filter(x => x.kind === 'tool_error')) (byTool[e.tool || '?'] = byTool[e.tool || '?'] || []).push(e);
  for (const [tool, list] of Object.entries(byTool)) if (list.length >= 3) add('tool:' + tool, `⚠️ AVA: the "${tool}" lookup failed ${list.length} times in 15 minutes. Last error: ${list[list.length - 1].message || 'unknown'}`);

  const qa = within(26 * 3600e3).filter(e => e.kind === 'qa_fail');
  if (qa.length) {
    const names = [...new Set(qa.map(e => e.id))];
    add('qa:' + names.sort().join(','), `⚠️ AVA's question check failed ${names.length} question${names.length === 1 ? '' : 's'}: ${names.slice(0, 8).join(', ')}${names.length > 8 ? '…' : ''}. Details are in the Netlify log for qa-run.`, 20 * 3600e3);
  }
  const st = within(8 * 86400e3).filter(e => e.kind === 'stale');
  if (st.length) {
    const areas = [...new Set(st.map(e => e.area))];
    add('stale:' + areas.sort().join(','), `ℹ️ AVA knowledge needs a refresh: ${areas.join('; ')}.`, 6 * 864e5);
  }
  return alerts;
}

// What the admin Health tab shows: counts of each kind in the last 24 hours, the newest events, and one overall status.
function report(events, now = Date.now()) {
  const day = events.filter(e => e.at >= now - 864e5);
  const count = (k) => day.filter(e => e.kind === k).length;
  const c = { model_error: count('model_error'), model_fallback: count('model_fallback'), model_timeout: count('model_timeout'), tool_error: count('tool_error') };
  const tools = {}; for (const e of day.filter(x => x.kind === 'tool_error')) tools[e.tool || '?'] = (tools[e.tool || '?'] || 0) + 1;
  const recentHour = events.filter(e => e.at >= now - 3600e3 && (e.kind === 'model_error' || e.kind === 'tool_error')).length;
  const status = recentHour >= 3 ? 'bad' : (c.model_error || c.tool_error || c.model_timeout) ? 'watch' : 'ok';
  return { status, counts: c, tools, recent: events.slice(-30).reverse() };
}

module.exports = { report, record, recent, prune, decide, store, key, COOLDOWN, STORE };
