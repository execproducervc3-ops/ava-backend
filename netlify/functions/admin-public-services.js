// Admin API for the phone numbers of public bodies and essential services (see tools/sql/public-services.sql).
// The starter numbers ship with the code (public-services-data/public-services.json); "seed" copies them into the
// table once, without overwriting anything already edited here.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const bundled = require('./public-services-data/public-services.json');
const { missingStarters } = require('./public-services-core.js');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });
const SETUP_MSG = 'The phone numbers table is not set up yet. Run tools/sql/public-services.sql in Supabase first.';
const notReady = e => /public_services|relation .* does not exist|schema cache/i.test((e && e.message) || '');
const CATEGORIES = ['Emergency', 'Police', 'Fire', 'Health', 'Government', 'Customs and tax', 'Immigration', 'Airport', 'Port', 'Utility'];
const ISLANDS = ['Saint Vincent', 'Bequia', 'Mustique', 'Canouan', 'Mayreau', 'Union Island'];
const CHECKED = ['to_check', 'verified', 'wrong'];
const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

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
    const action = (event.queryStringParameters || {}).action;

    if (event.httpMethod === 'GET' && action === 'list') {
      const { data, error } = await supabase.from('public_services').select('*').order('category', { ascending: true }).order('name', { ascending: true });
      if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
      return json(200, { rows: data || [], starter_count: bundled.entries.length, missing_count: missingStarters(data || []).length, categories: CATEGORIES, islands: ISLANDS });
    }

    if (event.httpMethod !== 'POST') return json(400, { error: 'Unknown action' });
    const body = JSON.parse(event.body || '{}');

    if (action === 'seed') {
      const now = new Date().toISOString();
      const rows = bundled.entries.map(e => ({
        id: e.id, name: e.name, location: e.location || null, island: e.island, phone: e.phone, category: e.category,
        note: e.note || null, aliases: e.aliases || [], status: 'active', checked: 'to_check', source: 'government directory', created_at: now, updated_at: now,
      }));
      // ignoreDuplicates: a number already in the table (possibly edited) is left exactly as it is.
      const { error } = await supabase.from('public_services').upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
      if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
      const { count } = await supabase.from('public_services').select('id', { count: 'exact', head: true });
      return json(200, { ok: true, total: count || 0 });
    }

    if (action === 'add') {
      const name = clean(body.name, 160), phone = clean(body.phone, 120), category = CATEGORIES.includes(body.category) ? body.category : '';
      const island = ISLANDS.includes(body.island) ? body.island : 'Saint Vincent';
      if (!name || !phone || !category) return json(400, { error: 'Name, phone and category are all needed.' });
      if (!/\d{3}/.test(phone)) return json(400, { error: 'That does not look like a phone number.' });
      const id = 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const { error } = await supabase.from('public_services').insert({
        id, name, phone, category, island, location: clean(body.location, 160) || null, note: clean(body.note, 300) || null,
        aliases: [], status: 'active', checked: 'to_check', source: 'added in admin',
      });
      if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
      return json(200, { ok: true, id });
    }

    if (action === 'verify_all') {
      // Marks every number still "To check" (and not hidden) as Verified in one go. Wrong and hidden rows are left alone.
      const now = new Date().toISOString();
      const { data, error } = await supabase.from('public_services').update({ checked: 'verified', checked_at: now, updated_at: now }).eq('checked', 'to_check').eq('status', 'active').select('id');
      if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
      return json(200, { ok: true, verified: (data || []).length });
    }

    if (!body.id) return json(400, { error: 'Missing id' });

    if (action === 'update') {
      const patch = { updated_at: new Date().toISOString() };
      if (body.phone !== undefined) {
        const p = clean(body.phone, 120);
        if (!/\d{3}/.test(p)) return json(400, { error: 'That does not look like a phone number.' });
        patch.phone = p;
        // A changed number is no longer the one anyone checked.
        if (body.checked === undefined) { patch.checked = 'to_check'; patch.checked_at = null; }
      }
      if (body.name !== undefined) { const n = clean(body.name, 160); if (!n) return json(400, { error: 'Name cannot be empty.' }); patch.name = n; }
      if (body.location !== undefined) patch.location = clean(body.location, 160) || null;
      if (body.note !== undefined) patch.note = clean(body.note, 300) || null;
      if (body.status !== undefined) { if (!['active', 'hidden'].includes(body.status)) return json(400, { error: 'Bad status.' }); patch.status = body.status; }
      if (body.checked !== undefined) {
        if (!CHECKED.includes(body.checked)) return json(400, { error: 'Bad check state.' });
        patch.checked = body.checked; patch.checked_at = body.checked === 'to_check' ? null : new Date().toISOString();
      }
      const { error } = await supabase.from('public_services').update(patch).eq('id', body.id);
      if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
      return json(200, { ok: true });
    }

    if (action === 'delete') {
      const { error } = await supabase.from('public_services').delete().eq('id', body.id);
      if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
      return json(200, { ok: true });
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-public-services error:', err);
    return json(500, { error: err.message });
  }
};
