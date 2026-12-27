// Admin API for "What AVA knows": how many entries each of her stores holds, grouped. Read-only. Needs the admin password.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });

// group -> stores. Each store is a table; "where" narrows it to what AVA actually holds (not drafts, markers or logs).
const GROUPS = [
  { key: 'knowledge', title: 'What she knows', note: 'Reference entries, long-form deep dives and articles she can quote.', stores: [
    { table: 'reference_knowledge', label: 'Reference entries' },
    { table: 'knowledge_deep_dives', label: 'Deep dives (long-form)' },
    { table: 'knowledge_articles', label: 'Articles' },
    { table: 'guide_species', label: 'Species guide' },
    { table: 'legal_review', label: 'Legal guides and laws' },
    { table: 'scholarships', label: 'Scholarships' } ] },
  { key: 'places', title: 'Places and people', note: 'Businesses, offices, sights and tours.', stores: [
    { table: 'directory_listings', label: 'Business directory' },
    { table: 'public_services', label: 'Public offices and numbers' },
    { table: 'points_of_interest', label: 'Points of interest' },
    { table: 'landmarks', label: 'Landmarks' },
    { table: 'tours', label: 'Tours' },
    { table: 'tour_stops', label: 'Tour stops' },
    { table: 'events', label: 'Events' },
    { table: 'live_streams', label: 'Live streams' },
    { table: 'jobs', label: 'Jobs' } ] },
  { key: 'prices', title: 'Prices and stock', note: 'What things cost and where.', stores: [
    { table: 'retail_offers', label: 'Shop offers' },
    { table: 'canonical_products', label: 'Products' },
    { table: 'retailer_profile', label: 'Retailers' },
    { table: 'stock_sources', label: 'Stock sources' },
    { table: 'price_changes', label: 'Price changes logged' } ] },
  { key: 'travel', title: 'Getting around', note: 'Ferries, taxis, buses and the cruise schedule.', stores: [
    { table: 'ferry_routes', label: 'Ferry routes' },
    { table: 'ferry_schedules', label: 'Ferry sailings' },
    { table: 'taxi_fares_official', label: 'Taxi fares' },
    { table: 'bus_fares_official', label: 'Bus fares' },
    { table: 'port_cruise_visits', label: 'Cruise ship calls' } ] },
  { key: 'watch', title: 'What she watches and misses', note: 'Pages she keeps an eye on, and questions she could not answer.', stores: [
    { table: 'watched_sources', label: 'Pages watched for changes' },
    { table: 'source_changes', label: 'Changes noticed' },
    { table: 'unanswered_queries', label: 'Questions she could not answer' } ] },
  { key: 'waiting', title: 'Waiting for you', note: 'Drafts and reviews that are not part of her knowledge until you approve them.', stores: [
    { table: 'agent_drafts', label: 'Drafts to review', where: [['status', 'pending'], ['neq', 'subject', '__key__']], hideMarkers: true },
    { table: 'review_queue', label: 'Review queue' } ] },
];

async function countOf(db, s) {
  let q = db.from(s.table).select('*', { count: 'exact', head: true });
  (s.where || []).forEach((w) => { q = w.length === 3 ? q.neq(w[1], w[2]) : q.eq(w[0], w[1]); });
  if (s.hideMarkers) q = q.is('payload->>merged_into', null);
  const { count, error } = await q;
  if (error) return { count: null, missing: true };
  return { count: count || 0 };
}

async function overview(db) {
  const groups = [];
  for (const g of GROUPS) {
    const stores = await Promise.all(g.stores.map(async (s) => Object.assign({ table: s.table, label: s.label }, await countOf(db, s))));
    groups.push({ key: g.key, title: g.title, note: g.note, stores, total: stores.reduce((n, s) => n + (s.count || 0), 0) });
  }
  const knows = groups.filter((g) => g.key !== 'waiting' && g.key !== 'watch');
  return { groups, total_known: knows.reduce((n, g) => n + g.total, 0), as_of: new Date().toISOString() };
}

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
    if (event.httpMethod === 'GET' && (event.queryStringParameters || {}).action === 'overview') return json(200, await overview(supabase));
    return json(400, { error: 'Unknown action' });
  } catch (err) { return json(500, { error: err.message }); }
};
exports.overview = overview; exports.GROUPS = GROUPS;
