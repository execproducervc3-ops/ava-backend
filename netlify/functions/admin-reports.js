// Admin API for the Reports tab: community reports people sent to AVA on WhatsApp. List them, hide or delete one.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const { getStore, connectLambda } = require('@netlify/blobs');
const CR = require('./community-reports');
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
    const st = getStore({ name: CR.STORE });
    if (event.httpMethod === 'POST') {
      let b = {}; try { b = JSON.parse(event.body || '{}'); } catch (e) {}
      const ok = await CR.adminAct(st, String(b.id || ''), String(b.action || ''));
      return ok ? json(200, { ok: true }) : json(404, { error: 'No such report, or an unknown action.' });
    }
    return json(200, { reports: await CR.adminList(st) });
  } catch (e) { console.error('admin-reports', e && e.message); return json(500, { error: 'Could not read the reports.' }); }
};
