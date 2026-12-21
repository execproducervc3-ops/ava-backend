// Street View tours: walking helpers, the admin API (add a stop by place name, reorder), the public data, what AVA says.
// Run: node tests/tours.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GOOGLE_PLACES_API_KEY = 'places-key';
let pass = 0, fail = 0;
const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${!c && i ? ' — ' + i : ''}`); };
const bcrypt = require('bcryptjs'); const hash = bcrypt.hashSync('pw', 4);
const T = { admin_auth: [{ id: 1, password_hash: hash }], tours: [], tour_stops: [] };
let seq = 0;
function from(name) {
  const rows = () => (T[name] ||= []);
  const mk = (kind, patch) => {
    const f = []; let lim = 1e9, ord = null, one = false;
    const run = async () => {
      let hit = rows().filter((r) => f.every(([c, v]) => r[c] === v));
      if (kind === 'select') {
        if (ord) hit = hit.slice().sort((a, b) => ((a[ord[0]] > b[ord[0]]) ? 1 : -1) * (ord[1] ? 1 : -1));
        hit = hit.slice(0, lim).map((r) => ({ ...r }));
        return one ? { data: hit[0] || null, error: null } : { data: hit, error: null };
      }
      if (kind === 'update') { hit.forEach((r) => Object.assign(r, patch)); return { error: null }; }
      if (kind === 'delete') { T[name] = rows().filter((r) => !hit.includes(r)); if (name === 'tours') T.tour_stops = T.tour_stops.filter((s) => T.tours.some((t) => t.id === s.tour_id)); return { error: null }; }
    };
    const q = { eq: (c, v) => (f.push([c, v]), q), order: (c, o) => (ord = [c, !(o && o.ascending === false)], q), limit: (n) => (lim = n, q), maybeSingle: () => (one = true, run()), then: (res, rej) => run().then(res, rej) };
    return q;
  };
  return { select: () => mk('select'), update: (p) => mk('update', p), delete: () => mk('delete'),
    insert: async (r) => { if (name === 'tours' && rows().some((x) => x.slug === r.slug)) return { error: { code: '23505', message: 'dup' } }; rows().push({ id: 'id' + (++seq), created_at: new Date(2026, 0, ++seq).toISOString(), ...r }); return { error: null }; } };
}
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => ({ from }) } };

const W = require('../public/tour/walk.js');
const C = require('../netlify/functions/tours-core.js');

// geocoding: a pretend Places answer
const PLACES = { 'St George': { lat: 13.1568, lng: -61.2246, name: "St. George's Cathedral" }, 'Cruise': { lat: 13.1546, lng: -61.2327, name: 'Cruise Terminal' }, 'Paris': { lat: 48.85, lng: 2.35, name: 'Paris' }, 'Villa Beach': { lat: 13.1297, lng: -61.1975, name: 'Villa Beach' }, 'Indian Bay': { lat: 13.1305, lng: -61.2020, name: 'Indian Bay Beach' }, 'Fort Charlotte': { lat: 13.1650, lng: -61.2420, name: 'Fort Charlotte' }, 'Dark View': { lat: 13.2200, lng: -61.2400, name: 'Dark View Falls' } };
global.fetch = async (url) => {
  const input = new URL(url).searchParams.get('input'); const k = Object.keys(PLACES).find((p) => input.includes(p));
  return { ok: true, json: async () => ({ candidates: k ? [{ name: PLACES[k].name, formatted_address: 'Kingstown', geometry: { location: { lat: PLACES[k].lat, lng: PLACES[k].lng } } }] : [] }) };
};

(async () => {
  // ---- walking helpers
  const a = { lat: 13.1568, lng: -61.2246 }, b = { lat: 13.1568, lng: -61.2346 };
  ok('distance is about 1.07 km for 0.01 degrees of longitude here', Math.abs(W.distance(a, b) - 1083) < 25, String(W.distance(a, b)));
  ok('bearing west is 270, north is 0', Math.round(W.bearing(a, b)) === 270 && Math.round(W.bearing(a, { lat: 13.2568, lng: -61.2246 })) === 0);
  ok('angle difference wraps around north', W.angleDiff(350, 10) === 20 && W.angleDiff(90, 270) === 180);
  const links = [{ pano: 'n', heading: 0 }, { pano: 'e', heading: 95 }, { pano: 's', heading: 185 }];
  ok('the link closest to the target direction is chosen', W.pickLink(links, 80, new Set(), 110).pano === 'e');
  ok('a visited panorama is not chosen again', W.pickLink(links, 80, new Set(['e']), 110).pano === 'n');
  ok('no link close enough to the right way means none', W.pickLink([{ pano: 's', heading: 180 }], 0, new Set(), 110) === null && W.pickLink([], 0) === null);
  ok('dwell time grows with the story, within 6 to 20 seconds', W.dwellMs('') === 6000 && W.dwellMs('x'.repeat(100)) > 6000 && W.dwellMs('x'.repeat(5000)) === 20000);
  const stops = [{ lat: 13.15, lng: -61.22, heading: 45 }, { lat: 13.16, lng: -61.22 }, { lat: 13.16, lng: -61.23 }];
  ok('arrival facing: own setting, else towards the next stop, else away from the last', W.arrivalHeading(stops, 0) === 45 && Math.round(W.arrivalHeading(stops, 1)) === 270 && Math.round(W.arrivalHeading(stops, 2)) === 270);
  ok('a plain Street View link has the position and facing', /map_action=pano&viewpoint=13\.156800,-61\.224600&heading=90/.test(C.streetViewUrl({ lat: 13.1568, lng: -61.2246, heading: 90 })));

  // ---- admin API
  const h = require('../netlify/functions/admin-tours.js').handler;
  const call = (action, body, method = 'POST', pw = 'pw') => h({ httpMethod: method, headers: { 'x-admin-secret': pw }, queryStringParameters: { action }, body: JSON.stringify(body || {}) }).then((x) => ({ status: x.statusCode, ...JSON.parse(x.body) }));
  ok('admin needs the password', (await call('list', null, 'GET', 'nope')).status === 401);
  ok('a tour needs a title', (await call('add_tour', { title: '' })).status === 400);
  ok('a tour is created with a web address from its title', (await call('add_tour', { title: 'Kingstown walking tour' })).slug === 'kingstown-walking-tour');
  ok('the same address twice is refused', (await call('add_tour', { title: 'Kingstown walking tour' })).status === 409);
  const tour = T.tours[0];
  let r = await call('add_stop', { tour_id: tour.id, name: "St. George's Cathedral", query: "St George's Cathedral, Kingstown", story: 'Built in 1820.' });
  ok('a stop is added by place name and gets its position from the map', r.status === 200 && T.tour_stops[0].lat === 13.1568 && T.tour_stops[0].position === 1, JSON.stringify(r));
  r = await call('add_stop', { tour_id: tour.id, name: 'Nowhere special' });
  ok('a place that cannot be found says so', r.status === 404);
  r = await call('add_stop', { tour_id: tour.id, name: 'Eiffel Tower', query: 'Paris' });
  ok('a place outside Saint Vincent is refused', r.status === 404);
  r = await call('add_stop', { tour_id: tour.id, name: 'Far away', lat: 48.8, lng: 2.3 });
  ok('a typed position outside Saint Vincent is refused', r.status === 400);
  r = await call('add_stop', { tour_id: tour.id, name: 'Exact spot', lat: '13.1600', lng: '-61.2300', heading: '90' });
  ok('a typed position is used as it is', r.status === 200 && T.tour_stops[1].lat === 13.16 && T.tour_stops[1].heading === 90 && T.tour_stops[1].position === 2);
  ok('a bad facing is refused', (await call('add_stop', { tour_id: tour.id, name: 'X', lat: 13.1, lng: -61.2, heading: '400' })).status === 400);
  await call('move_stop', { id: T.tour_stops[1].id, dir: 'up' });
  ok('a stop can be moved up', T.tour_stops.find((s) => s.name === 'Exact spot').position === 1 && T.tour_stops.find((s) => s.name.startsWith('St. George')).position === 2);
  await call('update_stop', { id: T.tour_stops[0].id, story: 'New story', heading: '' });
  ok('story and facing can be edited, empty facing means automatic', T.tour_stops[0].story === 'New story' && T.tour_stops[0].heading === null);
  const sug = await call('suggest', { tour_id: tour.id });
  ok('suggested stops are added when found and the rest are reported', sug.status === 200 && sug.added.length >= 1 && sug.missed.length >= 1 && T.tour_stops.some((s) => /Cruise/.test(s.name)), JSON.stringify(sug));
  const again = await call('suggest', { tour_id: tour.id });
  ok('suggesting again does not repeat stops', again.added.length === 0);
  const lst = await call('list', null, 'GET');
  ok('the list has stops in order, with their Street View links', lst.tours[0].stops.length >= 3 && lst.tours[0].stops.every((s, i, arr) => i === 0 || arr[i - 1].position < s.position) && /map_action=pano/.test(lst.tours[0].stops[0].link) && lst.has_maps_key === false);

  // ---- public data and AVA
  const td = require('../netlify/functions/tour-data.js').handler;
  process.env.GOOGLE_MAPS_BROWSER_KEY = 'browser-key';
  let pub = await td({ queryStringParameters: { slug: 'kingstown-walking-tour' } }); let body = JSON.parse(pub.body);
  ok('the public page data has stops, the link and the browser key', pub.statusCode === 200 && body.stops.length >= 3 && body.mapsKey === 'browser-key' && /map_action=pano/.test(body.stops[0].link));
  ok('the server-side Places key is never sent to the browser', !JSON.stringify(body).includes('places-key'));
  delete process.env.GOOGLE_MAPS_BROWSER_KEY; pub = await td({ queryStringParameters: { slug: 'kingstown-walking-tour' } });
  ok('without a browser key the page still gets the stops', JSON.parse(pub.body).mapsKey === null && JSON.parse(pub.body).stops.length >= 3);
  ok('an unknown tour is a 404', (await td({ queryStringParameters: { slug: 'nope' } })).statusCode === 404);
  const text = C.describeForModel(await C.listTours(), 'show me Kingstown');
  ok('AVA gets the tour link and the stops', text.includes('https://askvincy.com/tour/kingstown-walking-tour') && /Built in 1820|New story|Exact spot/.test(text) && /Never invent/.test(text), text.slice(0, 300));
  ok('no tour published says so and does not invent', /no street-view tour/.test(C.describeForModel({ tours: [] }, 'x')));
  await call('update_tour', { id: tour.id, active: false });
  ok('a hidden tour is not offered', (await C.listTours()).tours.length === 0 && (await td({ queryStringParameters: { slug: 'kingstown-walking-tour' } })).statusCode === 404);
  await call('delete_tour', { id: tour.id }); ok('deleting a tour removes its stops', T.tour_stops.length === 0);
  // ---- walking order: a zigzag list along a straight street comes back in order, with stop 1 kept first
  const pt = (n, lng) => ({ id: n, name: n, position: 0, lat: 13.15, lng });
  const zig = [pt('A', -61.230), pt('D', -61.226), pt('B', -61.229), pt('E', -61.225), pt('C', -61.228)].map((x, i) => ({ ...x, position: i + 1 }));
  ok('walking order follows the street and keeps stop 1 first', C.walkingOrder(zig).map((x) => x.name).join('') === 'ABCDE');
  ok('two stops are left alone', C.walkingOrder(zig.slice(0, 2)).length === 2 && C.walkingOrder([]).length === 0);
  const t2 = (await call('add_tour', { title: 'Order test' })).slug && T.tours.find((x) => x.slug === 'order-test');
  zig.forEach((z, i) => T.tour_stops.push({ id: 'z' + z.name, tour_id: t2.id, name: z.name, lat: z.lat, lng: z.lng, position: i + 1 }));
  const ar = await call('auto_order', { tour_id: t2.id });
  ok('the admin re-orders the saved stops', ar.ok && ar.order.join('') === 'ABCDE' && T.tour_stops.filter((x) => x.tour_id === t2.id).sort((a, b) => a.position - b.position).map((x) => x.name).join('') === 'ABCDE');
  ok('re-order needs a tour', (await call('auto_order', {})).status === 400);

  // ---- beaches and coverage
  const tb = (await call('add_tour', { title: 'St. Vincent beaches' })) && T.tours.find((x) => x.slug === 'st-vincent-beaches');
  const bs = await call('suggest', { tour_id: tb.id, set: 'beaches' });
  ok('the beach list loads the beaches it can find and reports the rest', bs.status === 200 && bs.added.includes('Villa Beach') && bs.added.includes('Indian Bay Beach') && bs.missed.length >= 1 && !T.tour_stops.some((x) => x.tour_id === tb.id && /Cruise/.test(x.name)), JSON.stringify(bs));
  process.env.GOOGLE_MAPS_BROWSER_KEY = 'browser-key';
  const lk = await call('list', null, 'GET');
  ok('the admin list carries the browser key for the coverage check, and says whether it is set', lk.has_maps_key === true && lk.maps_key === 'browser-key');
  delete process.env.GOOGLE_MAPS_BROWSER_KEY; const lk2 = await call('list', null, 'GET');
  ok('without the key the list says so', lk2.has_maps_key === false && !lk2.maps_key);
  await call('delete_tour', { id: tb.id });
  const ts = (await call('add_tour', { title: 'Tourism sites' })) && T.tours.find((x) => x.slug === 'tourism-sites');
  const ss = await call('suggest', { tour_id: ts.id, set: 'sights' });
  ok('the sights set loads the sights it can find, not the Kingstown or beach stops', ss.status === 200 && ss.added.includes('Fort Charlotte') && ss.added.includes('Dark View Falls') && !ss.added.includes('Villa Beach') && !ss.added.some((n) => /Cruise/.test(n)), JSON.stringify(ss));
  ok('an unknown set is refused', (await call('suggest', { tour_id: ts.id, set: 'nonsense' })).status === 400);
  await call('delete_tour', { id: ts.id });

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
