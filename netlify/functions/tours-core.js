// Street View tours: an ordered list of stops (name, map position, story). The public page /tour/<slug> walks the street
// view from stop to stop (needs GOOGLE_MAPS_BROWSER_KEY); every stop also has a plain Google Street View link that needs no key.
// Tables: tools/sql/tours.sql.
const SITE = 'https://askvincy.com';
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const wellFormed = (s) => String(s).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').replace(/\u0000/g, '');
const text = (s, n) => wellFormed(clip(s, n));
const slugify = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const inSvg = (lat, lng) => lat >= 12.5 && lat <= 13.5 && lng >= -61.6 && lng <= -60.9;

let _db = null;
function getDb() {
  if (_db) return _db;
  const { createClient } = require('@supabase/supabase-js');
  _db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return _db;
}

// Official keyless Google link that opens Street View at a spot, facing a direction.
function streetViewUrl(stop, heading) {
  const h = heading != null ? heading : (stop.heading != null ? stop.heading : 0);
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${Number(stop.lat).toFixed(6)},${Number(stop.lng).toFixed(6)}&heading=${Math.round(h)}&pitch=${Math.round(stop.pitch || 0)}&fov=90`;
}
const tourUrl = (slug) => `${SITE}/tour/${slug}`;

// Finds a place by name with the server-side Places key (the same lookup the landmarks tool uses). Refuses anything outside SVG.
async function geocode(query, fetchFn, key) {
  const k = key !== undefined ? key : process.env.GOOGLE_PLACES_API_KEY;
  if (!k) throw new Error('Map lookup is not configured (GOOGLE_PLACES_API_KEY).');
  const params = new URLSearchParams({ input: query, inputtype: 'textquery', fields: 'geometry,name,formatted_address', locationbias: 'circle:60000@13.25,-61.20', key: k });
  const res = await (fetchFn || fetch)('https://maps.googleapis.com/maps/api/place/findplacefromtext/json?' + params);
  const data = await res.json();
  const c = data.candidates && data.candidates[0];
  if (!c) return null;
  const { lat, lng } = c.geometry.location;
  if (!inSvg(lat, lng)) return null;
  return { lat, lng, found_as: c.name, address: c.formatted_address };
}

async function getTour(slug, opts) {
  const db = (opts && opts.db) || getDb();
  const { data: tour, error } = await db.from('tours').select('*').eq('slug', slug).eq('active', true).maybeSingle();
  if (error) throw error;
  if (!tour) return null;
  const { data: stops, error: e2 } = await db.from('tour_stops').select('*').eq('tour_id', tour.id).order('position', { ascending: true });
  if (e2) throw e2;
  return Object.assign({}, tour, { stops: (stops || []).sort((a, b) => a.position - b.position) });
}
async function listTours(opts) {
  const db = (opts && opts.db) || getDb();
  const { data: tours, error } = await db.from('tours').select('*').eq('active', true).order('created_at', { ascending: true });
  if (error) return { tours: [], error: error.message };
  const out = [];
  for (const t of tours || []) {
    const { data: stops } = await db.from('tour_stops').select('*').eq('tour_id', t.id).order('position', { ascending: true });
    if ((stops || []).length) out.push(Object.assign({}, t, { stops: stops.sort((a, b) => a.position - b.position) }));
  }
  return { tours: out };
}

// For AVA: the tour link and a short list of stops. A tour with no stops is not offered.
function describeForModel(res, query) {
  const q = String(query || '').toLowerCase().trim();
  let tours = res.tours || [];
  if (q) {
    const words = q.split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !['the', 'tour', 'tours', 'walk', 'walking', 'show', 'street', 'view', 'virtual', 'visual', 'around', 'through', 'take', 'sightseeing', 'svg'].includes(w));
    const hit = words.length ? tours.filter((t) => words.some((w) => (t.title + ' ' + t.slug + ' ' + (t.description || '')).toLowerCase().includes(w))) : [];
    if (hit.length) tours = hit;
  }
  if (!tours.length) return 'AVA has no street-view tour published yet. Say so plainly and do not invent one or a link.';
  return tours.slice(0, 3).map((t) => {
    const stops = t.stops.map((s, i) => `${i + 1}. ${s.name}${s.story ? ': ' + clip(s.story, 140) : ''}`).join('\n');
    return `Tour: "${t.title}"${t.description ? ' - ' + t.description : ''}\nOpen it (a street-level walk with a short story at each stop): ${tourUrl(t.slug)}\nStops:\n${stops}`;
  }).join('\n\n') + '\n\nGive the person the tour link exactly as written and a one-line taste of the stops. Never invent a link or a stop. If they ask about one stop, answer from the stop text above and do not add facts that are not there.';
}

// A sensible walking order: keep the first stop as the start, then always go to the nearest unvisited stop, then
// untangle any crossing legs (2-opt). Straight-line distances from the saved positions, so it is a good first
// draft to nudge by hand, not a street route.
function walkingOrder(stops) {
  const list = (stops || []).slice().sort((a, b) => (a.position || 0) - (b.position || 0));
  if (list.length < 3) return list;
  const R = 6371000, rad = (d) => d * Math.PI / 180;
  const d = (a, b) => { const x = rad(b.lng - a.lng) * Math.cos(rad((a.lat + b.lat) / 2)), y = rad(b.lat - a.lat); return R * Math.sqrt(x * x + y * y); };
  const path = [list[0]], left = list.slice(1);
  while (left.length) {
    const here = path[path.length - 1]; let bi = 0;
    for (let i = 1; i < left.length; i++) if (d(here, left[i]) < d(here, left[bi])) bi = i;
    path.push(left.splice(bi, 1)[0]);
  }
  const len = (p) => p.slice(1).reduce((t, s, i) => t + d(p[i], s), 0);
  let better = true, guard = 0;
  while (better && guard++ < 50) {
    better = false;
    for (let i = 1; i < path.length - 1; i++) for (let j = i + 1; j < path.length; j++) {
      const cand = path.slice(0, i).concat(path.slice(i, j + 1).reverse(), path.slice(j + 1));
      if (len(cand) + 1e-6 < len(path)) { path.splice(0, path.length, ...cand); better = true; }
    }
  }
  return path;
}

module.exports = { walkingOrder, text, slugify, inSvg, streetViewUrl, tourUrl, geocode, getTour, listTours, describeForModel, getDb, SITE };
