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


// ---- coverage check: how many words of written knowledge, and how well each subject is covered
const CHECKLIST = [
  { group: 'Places', items: [
    ['Kingstown', ['kingstown']], ['Charlotte parish', ['charlotte']], ['St Andrew parish', ['st andrew', 'saint andrew']], ['St David parish', ['st david', 'saint david']],
    ['St George parish', ['st george', 'saint george']], ['St Patrick parish', ['st patrick', 'saint patrick']], ['Bequia', ['bequia']], ['Mustique', ['mustique']], ['Canouan', ['canouan']],
    ['Mayreau', ['mayreau']], ['Union Island', ['union island']], ['Tobago Cays', ['tobago cays']], ['Palm Island', ['palm island']], ['Petit St Vincent', ['petit st vincent', 'petit saint vincent']],
    ['Layou', ['layou']], ['Georgetown', ['georgetown']], ['Barrouallie', ['barrouallie']], ['Chateaubelair', ['chateaubelair']], ['Argyle', ['argyle']],
    ['Botanical Gardens', ['botanical garden']], ['Fort Charlotte', ['fort charlotte']], ['Dark View Falls', ['dark view']], ['Wallilabou', ['wallilabou']] ] },
  { group: 'History', items: [
    ['Kalinago / Carib', ['kalinago', 'carib']], ['Garifuna / Black Caribs', ['garifuna', 'black carib']], ['Joseph Chatoyer', ['chatoyer']], ['Carib wars', ['carib war']],
    ['British and French rule', ['treaty of paris', 'french rule', 'british rule']], ['Slavery and abolition', ['abolition', 'enslaved']], ['Indentured workers', ['indentured', 'portuguese', 'east indian']],
    ['1979 independence', ['independence']], ['Soufriere eruptions', ['1902', '1979 eruption', '2021 eruption', 'eruption']], ['Hurricanes and floods', ['hurricane', 'tropical storm', 'flood']],
    ['Colonial governors', ['governor']], ['National heroes', ['national hero']] ] },
  { group: 'Government and law', items: [
    ['Constitution', ['constitution']], ['Parliament', ['parliament', 'house of assembly']], ['Prime ministers', ['prime minister']], ['Elections', ['election']], ['Political parties', ['ndp', 'ulp', 'political part']],
    ['Courts and judiciary', ['court', 'judiciary', 'magistrate']], ['Police and defence', ['police', 'coast guard']], ['Laws and Acts', [' act ', 'laws of saint vincent', 'revised laws']],
    ['Ministries', ['ministry of']], ['Taxes and customs', ['customs', 'vat', 'inland revenue']], ['Immigration and passports', ['immigration', 'passport']], ['Electoral Office and ID cards', ['electoral office', 'id card']] ] },
  { group: 'Economy', items: [
    ['Agriculture, arrowroot and bananas', ['arrowroot', 'banana', 'agricultur']], ['Fishing', ['fishing', 'fisher']], ['Tourism', ['tourism']], ['Banking and finance', ['bank', 'eccb', 'credit union']],
    ['Electricity (VINLEC)', ['vinlec', 'electricity']], ['Telecoms', ['digicel', 'flow', 'telecom']], ['Shipping and ports', ['port', 'shipping', 'ferry']], ['Argyle International Airport', ['argyle international', 'argyle airport']], ['Bequia airport (J. F. Mitchell)', ['mitchell airport', 'bequia airport']], ['Mustique airport', ['mustique airport']], ['Canouan airport', ['canouan airport']], ['Union Island airport', ['union island airport']],
    ['Cost of living and prices', ['price', 'cost of living']], ['Employment and wages', ['wage', 'employment', 'unemployment']], ['Real estate and land', ['land', 'real estate']], ['Cruise ships', ['cruise']] ] },
  { group: 'Culture and people', items: [
    ['Vincy Mas', ['vincy mas']], ['Nine Mornings', ['nine mornings']], ['Calypso and soca', ['calypso', 'soca']], ['Steelpan', ['steelpan', 'pan ']], ['Big Drum', ['big drum']], ['Food and cuisine', ['breadfruit', 'jackfish', 'cuisine']],
    ['Whaling', ['whal']], ['Petroglyphs', ['petroglyph']], ['Religion and churches', ['church', 'christian', 'spiritual baptist']], ['Language and Vincentian Creole', ['creole', 'dialect']],
    ['Literature and writers', ['writer', 'poet', 'author']], ['Famous Vincentians', ['famous', 'notable']] ] },
  { group: 'Everyday life', items: [
    ['Health care and hospitals', ['hospital', 'health']], ['Schools and education', ['school', 'education']], ['Community college and university', ['community college', 'university']],
    ['Buses and taxis', ['minibus', 'taxi', 'bus fare']], ['Entry and visas', ['entry permit', 'visa']], ['Emergency and safety', ['emergency', 'disaster', 'nemo']], ['Sports: cricket and football', ['cricket', 'football']],
    ['Motorsports', ['motorsport', 'drag rac']], ['Wildlife and nature', ['parrot', 'gecko', 'wildlife']], ['Water and utilities', ['cwsa', 'water supply']], ['Religion holidays and public holidays', ['public holiday', 'holiday']] ] },
];

const words = (s) => (s ? String(s).trim().split(/\s+/).filter(Boolean).length : 0);
async function pageAll(db, table, cols, where, cap) {
  const out = [];
  for (let from = 0; from < cap; from += 1000) {
    let q = db.from(table).select(cols);
    (where || []).forEach((w) => { q = q.eq(w[0], w[1]); });
    const { data, error } = await q.range(from, from + 999);
    if (error) return { rows: out, missing: out.length === 0 };
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return { rows: out };
}

async function coverage(db) {
  const [arts, deeps, refs] = await Promise.all([
    pageAll(db, 'knowledge_articles', 'topic, body', [['review_status', 'published']], 20000),
    pageAll(db, 'knowledge_deep_dives', 'title, body', null, 5000),
    pageAll(db, 'reference_knowledge', 'title, summary', null, 1000),
  ]);
  const docs = [];
  arts.rows.forEach((r) => docs.push({ kind: 'articles', text: ((r.topic || '') + ' ' + (r.body || '')).toLowerCase(), w: words(r.body) }));
  deeps.rows.forEach((r) => docs.push({ kind: 'deep', text: ((r.title || '') + ' ' + (r.body || '')).toLowerCase(), w: words(r.body) }));
  refs.rows.forEach((r) => docs.push({ kind: 'ref', text: ((r.title || '') + ' ' + (r.summary || '')).toLowerCase(), w: words(r.summary) }));
  const sum = (k) => docs.filter((d) => d.kind === k).reduce((n, d) => n + d.w, 0);
  const groups = CHECKLIST.map((g) => ({ group: g.group, items: g.items.map(([label, terms]) => {
    const hits = docs.filter((d) => terms.some((t) => d.text.includes(t))).length;
    return { label, docs: hits, level: hits === 0 ? 'none' : hits < 3 ? 'thin' : hits < 10 ? 'ok' : 'strong' };
  }) }));
  const all = groups.flatMap((g) => g.items);
  return {
    words: { articles: sum('articles'), deep_dives: sum('deep'), reference: sum('ref'), total: docs.reduce((n, d) => n + d.w, 0) },
    documents: { articles: arts.rows.length, deep_dives: deeps.rows.length, reference: refs.rows.length },
    groups, checked: all.length, none: all.filter((i) => i.level === 'none').length, thin: all.filter((i) => i.level === 'thin').length,
    as_of: new Date().toISOString(),
  };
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
    const action = (event.queryStringParameters || {}).action;
    if (event.httpMethod === 'GET' && action === 'overview') return json(200, await overview(supabase));
    if (event.httpMethod === 'GET' && action === 'coverage') return json(200, await coverage(supabase));
    return json(400, { error: 'Unknown action' });
  } catch (err) { return json(500, { error: err.message }); }
};
exports.overview = overview; exports.coverage = coverage; exports.CHECKLIST = CHECKLIST; exports.GROUPS = GROUPS;
