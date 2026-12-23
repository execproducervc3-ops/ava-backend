// Admin API for the Health tab: how AVA has been doing (model failures, backup-model answers, failed lookups), the last daily
// question check, and which knowledge areas are out of date. GET reads; POST {action:'run_qa'} starts the question check now.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const { getStore, connectLambda } = require('@netlify/blobs');
const H = require('./health-core');
const F = require('./freshness-core');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });

async function checkAuth(pw) {
  const { data } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const hash = data ? data.password_hash : null;
  return !!(hash && pw && await bcrypt.compare(pw, hash));
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const h = event.headers || {};
  if (!(await checkAuth(h['x-admin-secret'] || h['X-Admin-Secret']))) return json(401, { error: 'Unauthorized' });
  try { connectLambda(event); } catch (e) {}
  try {
    if (event.httpMethod === 'POST') {
      let b = {}; try { b = JSON.parse(event.body || '{}'); } catch (e) {}
      if (b.action !== 'run_qa') return json(400, { error: 'Unknown action' });
      await require('./agent-core').triggerBackground('qa-run-background');
      return json(200, { ok: true, note: 'Question check started. It takes a few minutes; refresh to see the result.' });
    }
    const st = getStore(H.STORE), now = Date.now();
    const events = await H.recent(st, now - 7 * 864e5, now);
    const qa = await st.get('qa_last', { type: 'json' }).catch(() => null);
    return json(200, {
      now, ...H.report(events, now), qa,
      freshness: (await require('./legal-core.js').refreshOverrides(supabase, 0), F.check(now)),
      models: { main: 'claude-sonnet-5-5', backup: process.env.AVA_FALLBACK_MODEL || 'claude-haiku-5-5' },
      alerts_on: !!process.env.WATCH_BOT_TOKEN,
    });
  } catch (e) { return json(500, { error: e.message }); }
};
