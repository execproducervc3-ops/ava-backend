// Admin API for the labelled "Featured" food spot AVA shows first when someone on WhatsApp says "I'm hungry".
// Slots live in featured_food_slots; shown/picked counts per slot per day live in featured_food_impressions
// (see tools/sql/whatsapp-food.sql). A slot only ever appears while its place is open now, so a paying place
// with no opening hours on file simply is not shown until its owner sends /menu hours.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s));

async function checkAuth(pw) {
  const { data } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const hash = data ? data.password_hash : null;
  return !!(hash && pw && await bcrypt.compare(pw, hash));
}
const notReady = e => /featured_food|relation .* does not exist|schema cache/i.test((e && e.message) || '');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const h = event.headers || {};
  if (!(await checkAuth(h['x-admin-secret'] || h['X-Admin-Secret']))) return json(401, { error: 'Unauthorized' });
  try {
    const params = event.queryStringParameters || {};
    const action = params.action;

    if (event.httpMethod === 'GET' && action === 'list') {
      const s = await supabase.from('featured_food_slots').select('*').order('created_at', { ascending: false });
      if (s.error) return json(notReady(s.error) ? 409 : 500, { error: notReady(s.error) ? 'The featured tables are not set up yet. Run tools/sql/whatsapp-food.sql in Supabase first.' : s.error.message });
      const slots = s.data || [];
      const ids = slots.map(x => x.listing_id);
      const { data: ls } = ids.length ? await supabase.from('directory_listings').select('id, name, island, address, menu_items, opening_hours').in('id', ids) : { data: [] };
      const byId = Object.fromEntries((ls || []).map(l => [String(l.id), l]));
      const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
      const today = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
      const { data: imp } = slots.length ? await supabase.from('featured_food_impressions').select('slot_id, day, shown, picked').in('slot_id', slots.map(x => x.id)).gte('day', since) : { data: [] };
      const tot = {};
      for (const r of imp || []) {
        const t = tot[r.slot_id] || (tot[r.slot_id] = { shown30: 0, picked30: 0, shown_today: 0, picked_today: 0 });
        t.shown30 += r.shown; t.picked30 += r.picked;
        if (r.day === today) { t.shown_today += r.shown; t.picked_today += r.picked; }
      }
      return json(200, { today, slots: slots.map(x => {
        const l = byId[String(x.listing_id)] || {};
        return { ...x, name: l.name || '(listing not found)', island: l.island || '', has_menu: Array.isArray(l.menu_items) && l.menu_items.length > 0, has_hours: !!l.opening_hours,
          ...(tot[x.id] || { shown30: 0, picked30: 0, shown_today: 0, picked_today: 0 }) };
      }) });
    }

    if (event.httpMethod === 'GET' && action === 'search') {
      const q = String(params.q || '').trim().slice(0, 60);
      if (q.length < 2) return json(200, { results: [] });
      const { data, error } = await supabase.from('directory_listings').select('id, name, island, address, category, menu_items, opening_hours')
        .eq('status', 'active').in('category', ['restaurant', 'bakery', 'cafe']).ilike('name', `%${q.replace(/[%_]/g, ' ')}%`).limit(15);
      if (error) throw error;
      return json(200, { results: (data || []).map(l => ({ id: l.id, name: l.name, island: l.island, address: l.address, has_menu: Array.isArray(l.menu_items) && l.menu_items.length > 0, has_hours: !!l.opening_hours })) });
    }

    if (event.httpMethod === 'POST' && ['add', 'toggle', 'delete'].includes(action)) {
      const body = JSON.parse(event.body || '{}');
      if (action === 'add') {
        if (!body.listing_id) return json(400, { error: 'Choose a restaurant first.' });
        if (body.starts_on && !isDate(body.starts_on)) return json(400, { error: 'Start date must look like 2026-12-21.' });
        if (body.ends_on && !isDate(body.ends_on)) return json(400, { error: 'End date must look like 2026-12-28.' });
        if (body.starts_on && body.ends_on && body.ends_on < body.starts_on) return json(400, { error: 'The end date is before the start date.' });
        const { data: l } = await supabase.from('directory_listings').select('id').eq('id', body.listing_id).maybeSingle();
        if (!l) return json(404, { error: 'That restaurant was not found.' });
        const { error } = await supabase.from('featured_food_slots').insert({ listing_id: String(body.listing_id), starts_on: body.starts_on || null, ends_on: body.ends_on || null, note: String(body.note || '').slice(0, 200) || null, active: true });
        if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? 'The featured tables are not set up yet. Run tools/sql/whatsapp-food.sql in Supabase first.' : error.message });
        return json(200, { ok: true });
      }
      if (!body.id) return json(400, { error: 'Missing id' });
      if (action === 'toggle') {
        const { error } = await supabase.from('featured_food_slots').update({ active: !!body.active }).eq('id', body.id);
        if (error) throw error;
        return json(200, { ok: true });
      }
      const { error } = await supabase.from('featured_food_slots').delete().eq('id', body.id);
      if (error) throw error;
      return json(200, { ok: true });
    }
    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-featured error:', err);
    return json(500, { error: err.message });
  }
};
