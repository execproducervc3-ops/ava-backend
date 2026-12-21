// Public: the data for the tour page (/tour/<slug>). Returns the stops and the browser Maps key (that key is meant to be public:
// it is restricted to askvincy.com and to the Maps JavaScript API in Google Cloud).
const tours = require('./tours-core.js');
const H = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=60' };
exports.handler = async (event) => {
  const slug = String((event.queryStringParameters || {}).slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 60);
  if (!slug) return { statusCode: 400, headers: H, body: JSON.stringify({ error: 'Which tour?' }) };
  try {
    const t = await tours.getTour(slug);
    if (!t || !t.stops.length) return { statusCode: 404, headers: H, body: JSON.stringify({ error: 'That tour is not available.' }) };
    return { statusCode: 200, headers: H, body: JSON.stringify({
      title: t.title, description: t.description || '', slug: t.slug, mapsKey: process.env.GOOGLE_MAPS_BROWSER_KEY || null,
      stops: t.stops.map((s) => ({ name: s.name, lat: s.lat, lng: s.lng, heading: s.heading, pitch: s.pitch, story: s.story || '', link: tours.streetViewUrl(s) })),
    }) };
  } catch (e) {
    console.error('tour-data error:', e.message);
    return { statusCode: 500, headers: H, body: JSON.stringify({ error: 'The tour could not be loaded.' }) };
  }
};
