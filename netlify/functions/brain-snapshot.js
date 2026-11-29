// One download of AVA's PUBLIC data for her own brain on the MacBook to practise against offline
// (nightly self-quiz): restaurant menus, store prices of subscribed businesses (approved only),
// directory basics, ferries, official bus and taxi fares, places of interest, upcoming events and
// the published knowledge library. Nothing here isn't already shown on askvincy.com. GET /api/brain-snapshot
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const svgToday = () => new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);

async function all(build, max = 40000) {
  const out = [];
  for (let from = 0; from < max; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

exports.handler = async () => {
  try {
    const listings = await all(() => supabase.from('directory_listings')
      .select('id, name, category, island, address, phone, is_top_pick, top_pick_note, subscribed_until, menu_items').eq('status', 'active').order('id'));
    const today = svgToday();
    const subscribed = new Set(listings.filter(l => l.subscribed_until && l.subscribed_until >= today).map(l => l.id));
    const byId = Object.fromEntries(listings.map(l => [l.id, l]));

    const offers = await all(() => supabase.from('retail_offers')
      .select('listing_id, item_name, price, unit, price_per_standard_unit, standard_unit_type, tags')
      .in('review_status', ['approved', 'auto_published']).order('id'));
    const prices = offers.filter(o => subscribed.has(o.listing_id) && !(o.tags || []).includes('out')).map(o => ({
      store: byId[o.listing_id] ? byId[o.listing_id].name : null, listing_id: o.listing_id, item: o.item_name, price: Number(o.price),
      unit: o.unit, per_unit: o.price_per_standard_unit, unit_type: o.standard_unit_type,
      dept: ((o.tags || []).find(t => t.startsWith('dept:')) || '').slice(5) || null,
      source: ((o.tags || []).find(t => t.startsWith('import:')) || '').slice(7) || null,
    }));

    const menus = listings.filter(l => Array.isArray(l.menu_items) && l.menu_items.length).map(l => ({
      id: l.id, name: l.name, island: l.island, address: l.address, phone: l.phone, sections: l.menu_items,
    }));
    const directory = listings.map(({ menu_items, subscribed_until, ...l }) => l);

    // The rest of AVA's public data. Each part is optional: a table that isn't there just comes back empty.
    const opt = async (fn) => { try { return await fn(); } catch (e) { console.error('brain-snapshot part:', e.message); return []; } };
    const ferries = await opt(async () => {
      const routes = await all(() => supabase.from('ferry_routes').select('id, operator_name, origin_port, destination_port').eq('active', true).order('id'));
      const byRoute = Object.fromEntries(routes.map(r => [r.id, r]));
      const sched = await all(() => supabase.from('ferry_schedules').select('route_id, day_of_week, departure_time, fare_economy').in('route_id', routes.map(r => r.id)).order('route_id'));
      return sched.filter(x => byRoute[x.route_id]).map(x => ({ operator: byRoute[x.route_id].operator_name, from: byRoute[x.route_id].origin_port,
        to: byRoute[x.route_id].destination_port, day: x.day_of_week, time: String(x.departure_time || '').slice(0, 5), fare: x.fare_economy == null ? null : Number(x.fare_economy) }));
    });
    const bus_fares = await opt(() => all(() => supabase.from('bus_fares_official').select('hub, places, regular_fare').order('hub')));
    const taxi_fares = await opt(() => all(() => supabase.from('taxi_fares_official').select('places, regular_fare, after_hours_fare, origin_type, passenger_tier, trip_type').order('origin_type')));
    const places = await opt(() => all(() => supabase.from('points_of_interest').select('name, category, island, description').eq('active', true).order('name')));
    const events = await opt(async () => {
      const rows = await all(() => supabase.from('events')
        .select('title, description, starts_at, venue, island, ticket_price, directory_listings!inner(name, subscribed_until)')
        .in('review_status', ['auto_published', 'approved']).gte('starts_at', new Date().toISOString()).order('starts_at'), 2000);
      return rows.filter(e => e.directory_listings && e.directory_listings.subscribed_until && e.directory_listings.subscribed_until >= today)
        .map(e => ({ title: e.title, description: (e.description || '').slice(0, 300), starts_at: e.starts_at, venue: e.venue, island: e.island,
          ticket_price: e.ticket_price, host: e.directory_listings.name }));
    });
    const knowledge = await opt(async () => {
      const arts = await all(() => supabase.from('knowledge_articles').select('topic, body, source').eq('review_status', 'published').order('topic'), 3000);
      const refs = await all(() => supabase.from('reference_knowledge').select('category, title, summary').eq('active', true).order('title'), 3000);
      return [...arts.map(a => ({ topic: a.topic, text: String(a.body || '').slice(0, 900), source: a.source || null })),
              ...refs.map(r => ({ topic: r.title, text: String(r.summary || '').slice(0, 900), source: r.category || null }))].filter(k => k.topic && k.text);
    });

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
      body: JSON.stringify({ generated: new Date().toISOString(),
        counts: { directory: directory.length, menus: menus.length, prices: prices.length, ferries: ferries.length, bus_fares: bus_fares.length,
          taxi_fares: taxi_fares.length, places: places.length, events: events.length, knowledge: knowledge.length },
        directory, menus, prices, ferries, bus_fares, taxi_fares, places, events, knowledge }),
    };
  } catch (e) {
    console.error('brain-snapshot error:', e);
    return { statusCode: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: e.message }) };
  }
};
