// Admin API for the Intents tab: what people ask AVA for on WhatsApp, as counts per day. Read-only. No message text is stored.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const { getStore, connectLambda } = require('@netlify/blobs');
const IW = require('./intent-watch');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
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
    const st = getStore({ name: IW.STORE });
    const days = []; for (let i = 0; i < 30; i++) days.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
    const recs = await Promise.all(days.map(d => st.get('day/' + d, { type: 'json' }).catch(() => null)));
    const sum = n => { const c = {}; let total = 0; recs.slice(0, n).forEach(r => { if (!r) return; total += r.total || 0; Object.entries(r.counts || {}).forEach(([k, v]) => { c[k] = (c[k] || 0) + v; }); }); return { total, counts: c }; };
    return json(200, { labels: IW.INTENTS, today: sum(1), week: sum(7), month: sum(30), daily: days.map((d, i) => ({ day: d, total: recs[i] ? recs[i].total : 0 })).slice(0, 14) });
  } catch (e) { console.error('admin-intents', e && e.message); return json(500, { error: 'Could not read the intent counts.' }); }
};
