// Admin API for the port schedule (see tools/sql/port-schedule.sql): what changed lately, what is coming up, and a "run now".
// Needs the admin password.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const port = require('./port-core.js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });
const SETUP_MSG = 'The port schedule tables are not set up yet. Run tools/sql/port-schedule.sql in Supabase first.';
const notReady = (e) => /port_cruise_visits|port_changes|port_snapshots|relation .* does not exist|schema cache/i.test((e && e.message) || '');
const fail = (error) => json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });

async function checkAuth(pw) {
  const { data } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const hash = data ? data.password_hash : null;
  return !!(hash && pw && await bcrypt.compare(pw, hash));
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const h = event.headers || {};
  if (!(await checkAuth(h['x-admin-secret'] || h['X-Admin-Secret']))) return json(401, { error: 'Unauthorized' });
  try {
    const params = event.queryStringParameters || {};
    const action = params.action;
    if (event.httpMethod === 'GET' && action === 'list') {
      const days = Math.min(90, Math.max(1, parseInt(params.days, 10) || 7));
      const now = Date.now(), since = new Date(now - days * 86400000).toISOString();
      const ahead = new Date(now + 45 * 86400000).toISOString(), from = new Date(now - 6 * 3600000).toISOString();
      const [ch, up, run] = await Promise.all([
        supabase.from('port_changes').select('*').gte('seen_at', since).order('seen_at', { ascending: false }).limit(500),
        supabase.from('port_cruise_visits').select('*').gte('arrival', from).lte('arrival', ahead).is('removed_at', null).order('arrival', { ascending: true }).limit(400),
        supabase.from('port_snapshots').select('*').eq('key', 'last_run').maybeSingle(),
      ]);
      for (const r of [ch, up, run]) if (r.error) return fail(r.error);
      return json(200, { days, changes: ch.data || [], upcoming: (up.data || []).map((v) => Object.assign({}, v, { status_label: port.statusLabel(v.status) })), last_run: run.data || null });
    }
    if (event.httpMethod === 'POST' && action === 'run') {
      try { const s = await port.runPort({ store: port.supabaseStore(supabase), fetchFn: fetch }); return json(200, { ok: true, summary: s }); }
      catch (e) { return fail(e); }
    }
    return json(400, { error: 'Unknown action' });
  } catch (err) {
    return fail(err);
  }
};
