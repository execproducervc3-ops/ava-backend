// One download of AVA's PUBLIC data for her own brain on the MacBook to practise against offline
// (nightly self-quiz): restaurant menus, store prices of subscribed businesses (approved only),
// and directory basics. Nothing here isn't already shown on askvincy.com. GET /api/brain-snapshot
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
    const prices = offers.filter(o => subscribed.has(o.listing_id)).map(o => ({
      store: byId[o.listing_id] ? byId[o.listing_id].name : null, listing_id: o.listing_id, item: o.item_name, price: Number(o.price),
      unit: o.unit, per_unit: o.price_per_standard_unit, unit_type: o.standard_unit_type,
      dept: ((o.tags || []).find(t => t.startsWith('dept:')) || '').slice(5) || null,
      source: ((o.tags || []).find(t => t.startsWith('import:')) || '').slice(7) || null,
    }));

    const menus = listings.filter(l => Array.isArray(l.menu_items) && l.menu_items.length).map(l => ({
      id: l.id, name: l.name, island: l.island, address: l.address, phone: l.phone, sections: l.menu_items,
    }));
    const directory = listings.map(({ menu_items, subscribed_until, ...l }) => l);

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
      body: JSON.stringify({ generated: new Date().toISOString(), counts: { directory: directory.length, menus: menus.length, prices: prices.length }, directory, menus, prices }),
    };
  } catch (e) {
    console.error('brain-snapshot error:', e);
    return { statusCode: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: e.message }) };
  }
};
