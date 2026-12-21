// Admin API for Street View tours (see tools/sql/tours.sql): tours, their stops, adding a stop by place name, reordering.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const core = require('./tours-core.js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });
const SETUP_MSG = 'The tours tables are not set up yet. Run tools/sql/tours.sql in Supabase first.';
const notReady = (e) => /tours|tour_stops|relation .* does not exist|schema cache/i.test((e && e.message) || '');
const fail = (error) => json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
const num = (v) => (v === '' || v == null ? null : (isNaN(Number(v)) ? undefined : Number(v)));

// Well-known Kingstown places to start a walking tour. The map position of each is found when they are loaded; any that cannot be found are skipped and reported.
const SUGGESTED = [
  ['Kingstown Cruise Ship Terminal', 'Cruise Ship Terminal, Kingstown'],
  ['Kingstown Fish Market', 'Fish Market, Kingstown'],
  ['Heritage Square', 'Heritage Square, Kingstown'],
  ['St. George\'s Cathedral', 'St George\'s Cathedral, Kingstown'],
  ['St. Mary\'s Cathedral', 'St Mary\'s Roman Catholic Cathedral, Kingstown'],
  ['Kingstown Public Market', 'Kingstown Market Square'],
  ['Carnegie Library', 'Carnegie Library, Kingstown'],
  ['Court House and Parliament', 'Court House Kingstown Saint Vincent'],
  ['Kingstown Botanic Gardens', 'Botanic Gardens, Kingstown'],
  ['Fort Charlotte', 'Fort Charlotte, Kingstown'],
];

// Mainland beaches, roughly south to north along the leeward coast, then the east. Taken from published beach guides; the map position of each is looked up when loaded.
const SUGGESTED_BEACHES = [
  ['Villa Beach', 'Villa Beach, Saint Vincent'],
  ['Indian Bay Beach', 'Indian Bay Beach, Saint Vincent'],
  ['Questelles Bay Beach', 'Questelles Beach, Saint Vincent'],
  ['Buccament Bay Beach', 'Buccament Bay Beach, Saint Vincent'],
  ['Wallilabou Bay', 'Wallilabou Bay, Saint Vincent'],
  ['Richmond Beach', 'Richmond Beach, Saint Vincent'],
  ['Rawacou Recreation Park', 'Rawacou Recreation Park, Argyle, Saint Vincent'],
];

// Places on roads or at entrances, where Street View is most likely to exist. Positions are looked up when loaded; run "Check Street View coverage" afterwards.
const SUGGESTED_SIGHTS = [
  ['Fort Charlotte', 'Fort Charlotte, Kingstown, Saint Vincent'],
  ['Kingstown Botanic Gardens', 'Botanic Gardens, Kingstown, Saint Vincent'],
  ['Dorsetshire Hill and Chatoyer Monument', 'Chatoyer Monument, Dorsetshire Hill, Kingstown, Saint Vincent'],
  ['Montreal Gardens', 'Montreal Gardens, Saint Vincent'],
  ['Vermont Nature Trail', 'Vermont Nature Trail, Saint Vincent'],
  ['Layou Petroglyph Park', 'Layou Petroglyph Park, Saint Vincent'],
  ['Dark View Falls', 'Dark View Falls, Richmond Vale, Saint Vincent'],
  ['Black Point Tunnel', 'Black Point Tunnel, Saint Vincent'],
];
// The whole island of St Vincent, listed roughly south to north up the leeward coast, round the north, then down the windward side.
// Positions are looked up when loaded; run "Put in walking order" and "Check Street View coverage" afterwards. Loading is done in
// batches if it runs long: press the button again and it carries on where it stopped.
const SUGGESTED_ISLAND = [
  ['Fort Charlotte', 'Fort Charlotte, Kingstown, Saint Vincent'],
  ['Kingstown Cruise Ship Terminal', 'Cruise Ship Terminal, Kingstown'],
  ['Heritage Square', 'Heritage Square, Kingstown'],
  ['St. George\'s Cathedral', 'St George\'s Cathedral, Kingstown'],
  ['St. Mary\'s Cathedral', 'St Mary\'s Roman Catholic Cathedral, Kingstown'],
  ['Kingstown Public Market', 'Kingstown Market Square'],
  ['Court House and Parliament', 'Court House Kingstown Saint Vincent'],
  ['Kingstown Botanic Gardens', 'Botanic Gardens, Kingstown, Saint Vincent'],
  ['Dorsetshire Hill and Chatoyer Monument', 'Chatoyer Monument, Dorsetshire Hill, Kingstown, Saint Vincent'],
  ['Arnos Vale Playing Field', 'Arnos Vale Playing Field, Saint Vincent'],
  ['Calliaqua', 'Calliaqua, Saint Vincent'],
  ['Villa Beach', 'Villa Beach, Saint Vincent'],
  ['Indian Bay Beach', 'Indian Bay Beach, Saint Vincent'],
  ['Blue Lagoon', 'Blue Lagoon, Saint Vincent'],
  ['Questelles Bay Beach', 'Questelles Beach, Saint Vincent'],
  ['Buccament Bay Beach', 'Buccament Bay Beach, Saint Vincent'],
  ['Layou', 'Layou, Saint Vincent'],
  ['Layou Petroglyph Park', 'Layou Petroglyph Park, Saint Vincent'],
  ['Barrouallie', 'Barrouallie, Saint Vincent'],
  ['Wallilabou Bay', 'Wallilabou Bay, Saint Vincent'],
  ['Wallilabou Falls', 'Wallilabou Falls, Saint Vincent'],
  ['Richmond Beach', 'Richmond Beach, Saint Vincent'],
  ['Dark View Falls', 'Dark View Falls, Richmond Vale, Saint Vincent'],
  ['Chateaubelair', 'Chateaubelair, Saint Vincent'],
  ['Fitz Hughes', 'Fitz Hughes, Saint Vincent'],
  ['Soufriere', 'Soufriere, Saint Vincent'],
  ['Orange Hill', 'Orange Hill, Saint Vincent'],
  ['Spring Village', 'Spring Village, Saint Vincent'],
  ['Owia Salt Pond', 'Owia Salt Pond, Saint Vincent'],
  ['Sandy Bay', 'Sandy Bay, Saint Vincent'],
  ['Fancy', 'Fancy, Saint Vincent'],
  ['Rabacca', 'Rabacca, Saint Vincent'],
  ['Georgetown', 'Georgetown, Saint Vincent'],
  ['Colonarie', 'Colonarie, Saint Vincent'],
  ['Byera', 'Byera, Saint Vincent'],
  ['Black Point Tunnel', 'Black Point Tunnel, Saint Vincent'],
  ['Mesopotamia', 'Mesopotamia, Saint Vincent'],
  ['Montreal Gardens', 'Montreal Gardens, Saint Vincent'],
  ['Vermont Nature Trail', 'Vermont Nature Trail, Saint Vincent'],
  ['Argyle International Airport', 'Argyle International Airport, Saint Vincent'],
  ['Rawacou Recreation Park', 'Rawacou Recreation Park, Argyle, Saint Vincent'],
  ['Stubbs', 'Stubbs, Saint Vincent'],
  ['Carnegie Library', 'Kingstown Public Library, Saint Vincent'],
];
const STOP_SETS = { kingstown: SUGGESTED, beaches: SUGGESTED_BEACHES, sights: SUGGESTED_SIGHTS, island: SUGGESTED_ISLAND };

async function checkAuth(pw) {
  const { data } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const hash = data ? data.password_hash : null;
  return !!(hash && pw && await bcrypt.compare(pw, hash));
}

async function nextPosition(tourId) {
  const { data } = await supabase.from('tour_stops').select('position').eq('tour_id', tourId).order('position', { ascending: false }).limit(1);
  return data && data.length ? (data[0].position || 0) + 1 : 1;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const h = event.headers || {};
  if (!(await checkAuth(h['x-admin-secret'] || h['X-Admin-Secret']))) return json(401, { error: 'Unauthorized' });
  try {
    const action = (event.queryStringParameters || {}).action;

    if (event.httpMethod === 'GET' && action === 'list') {
      const [t, s] = await Promise.all([
        supabase.from('tours').select('*').order('created_at', { ascending: true }),
        supabase.from('tour_stops').select('*').order('position', { ascending: true }),
      ]);
      if (t.error) return fail(t.error);
      if (s.error) return fail(s.error);
      return json(200, { tours: (t.data || []).map((x) => Object.assign({}, x, { stops: (s.data || []).filter((st) => st.tour_id === x.id).sort((a, b) => a.position - b.position).map((st) => Object.assign({}, st, { link: core.streetViewUrl(st) })) })), site: core.SITE, has_maps_key: !!process.env.GOOGLE_MAPS_BROWSER_KEY, maps_key: process.env.GOOGLE_MAPS_BROWSER_KEY || null });
    }
    if (event.httpMethod !== 'POST') return json(400, { error: 'Unknown action' });
    const body = JSON.parse(event.body || '{}');

    if (action === 'add_tour') {
      const title = core.text(body.title, 120), slug = core.slugify(body.slug || title);
      if (!title || !slug) return json(400, { error: 'A title is needed.' });
      const { error } = await supabase.from('tours').insert({ slug, title, description: core.text(body.description, 400) || null, active: true });
      if (error) { if (error.code === '23505') return json(409, { error: 'A tour with that web address already exists.' }); return fail(error); }
      return json(200, { ok: true, slug });
    }
    if (action === 'update_tour') {
      if (!body.id) return json(400, { error: 'Missing id' });
      const patch = {};
      if (body.title !== undefined) { const t = core.text(body.title, 120); if (!t) return json(400, { error: 'Title cannot be empty.' }); patch.title = t; }
      if (body.description !== undefined) patch.description = core.text(body.description, 400) || null;
      if (body.active !== undefined) patch.active = !!body.active;
      const { error } = await supabase.from('tours').update(patch).eq('id', body.id);
      return error ? fail(error) : json(200, { ok: true });
    }
    if (action === 'delete_tour') {
      if (!body.id) return json(400, { error: 'Missing id' });
      const { error } = await supabase.from('tours').delete().eq('id', body.id);
      return error ? fail(error) : json(200, { ok: true });
    }

    if (action === 'add_stop') {
      if (!body.tour_id) return json(400, { error: 'Missing tour' });
      const name = core.text(body.name, 120);
      if (!name) return json(400, { error: 'A stop needs a name.' });
      let lat = num(body.lat), lng = num(body.lng), found = null;
      if (lat === undefined || lng === undefined) return json(400, { error: 'Latitude and longitude must be numbers.' });
      if (lat == null || lng == null) {
        found = await core.geocode(core.text(body.query, 160) || (name + ', Saint Vincent'));
        if (!found) return json(404, { error: 'Could not find that place on the map in Saint Vincent and the Grenadines. Try a fuller name, or enter the latitude and longitude.' });
        lat = found.lat; lng = found.lng;
      } else if (!core.inSvg(lat, lng)) return json(400, { error: 'That position is outside Saint Vincent and the Grenadines.' });
      const heading = num(body.heading); if (heading === undefined || (heading != null && (heading < 0 || heading > 360))) return json(400, { error: 'Facing must be a number from 0 to 360, or empty.' });
      const { error } = await supabase.from('tour_stops').insert({ tour_id: body.tour_id, position: await nextPosition(body.tour_id), name, lat, lng, heading, pitch: num(body.pitch) || null, story: core.text(body.story, 1500) || null });
      return error ? fail(error) : json(200, { ok: true, found_as: found ? found.found_as : null });
    }
    if (action === 'update_stop' || action === 'delete_stop' || action === 'move_stop') {
      if (!body.id) return json(400, { error: 'Missing id' });
      if (action === 'delete_stop') { const { error } = await supabase.from('tour_stops').delete().eq('id', body.id); return error ? fail(error) : json(200, { ok: true }); }
      if (action === 'move_stop') {
        const { data: me } = await supabase.from('tour_stops').select('*').eq('id', body.id).maybeSingle();
        if (!me) return json(404, { error: 'Stop not found.' });
        const { data: all } = await supabase.from('tour_stops').select('*').eq('tour_id', me.tour_id).order('position', { ascending: true });
        const list = (all || []).sort((a, b) => a.position - b.position), i = list.findIndex((x) => x.id === me.id), j = body.dir === 'up' ? i - 1 : i + 1;
        if (j < 0 || j >= list.length) return json(200, { ok: true });
        [list[i], list[j]] = [list[j], list[i]];
        for (let k = 0; k < list.length; k++) if (list[k].position !== k + 1) { const { error } = await supabase.from('tour_stops').update({ position: k + 1 }).eq('id', list[k].id); if (error) return fail(error); }
        return json(200, { ok: true });
      }
      const patch = {};
      if (body.name !== undefined) { const n = core.text(body.name, 120); if (!n) return json(400, { error: 'Name cannot be empty.' }); patch.name = n; }
      if (body.story !== undefined) patch.story = core.text(body.story, 1500) || null;
      for (const k of ['heading', 'pitch']) if (body[k] !== undefined) { const v = num(body[k]); if (v === undefined) return json(400, { error: k + ' must be a number or empty.' }); if (k === 'heading' && v != null && (v < 0 || v > 360)) return json(400, { error: 'Facing must be 0 to 360.' }); patch[k] = v; }
      if (body.lat !== undefined || body.lng !== undefined) {
        const lat = num(body.lat), lng = num(body.lng);
        if (lat == null || lng == null || lat === undefined || lng === undefined || !core.inSvg(lat, lng)) return json(400, { error: 'Enter both latitude and longitude, inside Saint Vincent and the Grenadines.' });
        patch.lat = lat; patch.lng = lng;
      }
      const { error } = await supabase.from('tour_stops').update(patch).eq('id', body.id);
      return error ? fail(error) : json(200, { ok: true });
    }

    if (action === 'auto_order') {
      if (!body.tour_id) return json(400, { error: 'Missing tour' });
      const { data: all, error } = await supabase.from('tour_stops').select('*').eq('tour_id', body.tour_id).order('position', { ascending: true });
      if (error) return fail(error);
      const ordered = core.walkingOrder(all || []);
      for (let k = 0; k < ordered.length; k++) if (ordered[k].position !== k + 1) { const { error: e2 } = await supabase.from('tour_stops').update({ position: k + 1 }).eq('id', ordered[k].id); if (e2) return fail(e2); }
      return json(200, { ok: true, order: ordered.map((x) => x.name) });
    }

    if (action === 'suggest') {
      if (!body.tour_id) return json(400, { error: 'Missing tour' });
      const { data: have } = await supabase.from('tour_stops').select('name').eq('tour_id', body.tour_id);
      const names = new Set((have || []).map((x) => x.name.toLowerCase()));
      const added = [], missed = [];
      const list = STOP_SETS[body.set || 'kingstown']; if (!list) return json(400, { error: 'Unknown set of stops.' });
      const started = Date.now(); let more = false;
      for (const [name, query] of list) {
        if (names.has(name.toLowerCase())) continue;
        if (Date.now() - started > 18000) { more = true; break; }
        let g = null; try { g = await core.geocode(query); } catch (e) { return json(500, { error: e.message }); }
        if (!g) { missed.push(name); continue; }
        const { error } = await supabase.from('tour_stops').insert({ tour_id: body.tour_id, position: await nextPosition(body.tour_id), name, lat: g.lat, lng: g.lng });
        if (error) return fail(error);
        added.push(name);
      }
      return json(200, { ok: true, added, missed, more });
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-tours error:', err);
    return json(500, { error: err.message });
  }
};
