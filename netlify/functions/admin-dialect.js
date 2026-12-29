// Admin API for the "Dialect" tab: who is taking part in the dialect exercise, how far each has got, how often AVA heard them right,
// and what they corrected. Phone numbers are typed in once to be added; only a salted hash is kept, so a number can never be read back.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const D = require('./dialect-wa.js');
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
  try {
    const store = D.open(event);
    if (event.httpMethod === 'POST') {
      let b = {}; try { b = JSON.parse(event.body || '{}'); } catch (e) {}
      if (b.action === 'add') { const p = await D.addPerson(store, b); return json(200, { ok: true, who: p.who, label: p.label }); }
      if (b.action === 'status') { await D.setStatus(store, String(b.who || ''), String(b.status || '')); return json(200, { ok: true }); }
      if (b.action === 'remove') { const n = await D.removePerson(store, String(b.who || '')); return json(200, { ok: true, deleted_samples: n }); }
      return json(400, { error: 'Unknown action' });
    }
    const q = event.queryStringParameters || {};
    if (q.action === 'samples') return json(200, { samples: await D.samplesOf(store, String(q.who || '')) });
    if (q.action === 'export') return json(200, { rows: await D.exportAll(store) });
    if (q.action === 'audit') return json(200, { audit: await D.auditLog(store) });
    return json(200, { stt_last: await store.get('status/stt').catch(() => null), people: await D.listPeople(store), stt: D.usingOwnServer() ? 'own' : process.env.OPENAI_API_KEY ? 'openai' : 'none', prompts: D.PROMPTS.length, consent_version: D.CONSENT_VERSION });
  } catch (e) { return json(e && /already|does not look|No such|Unknown|withdrew/.test(e.message) ? 400 : 500, { error: e.message }); }
};
