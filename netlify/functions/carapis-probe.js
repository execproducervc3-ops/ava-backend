// TEMPORARY (Dec 2026): one-off test of the Carapis vehicle feed for the Japan car landed-cost idea.
// Runs ONCE: the first call spends at most 4 Carapis requests (free key: 10/day) and stores the result;
// every later call returns that stored result without touching Carapis. ?fresh=<token> runs it again.
// The key lives only in the Netlify env var CARAPIS_API_KEY and is never returned. Delete this file after the test.
const { getStore, connectLambda } = require('@netlify/blobs');

const TOKEN = 'k7Qm2xVd9Rp4';
const HOST = 'https://api.carapis.com';
const KEY = 'carapis/probe-v1';

async function hit(url, out) {
  const t0 = Date.now();
  let status = 0, body = null, text = '', headers = {};
  try {
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + process.env.CARAPIS_API_KEY, Accept: 'application/json' } });
    status = r.status;
    r.headers.forEach((v, k) => { if (/rate|limit|quota|remaining|reset|retry/i.test(k)) headers[k] = v; });
    text = await r.text();
    try { body = JSON.parse(text); } catch (e) { body = null; }
  } catch (e) { text = 'fetch failed: ' + e.message; }
  const rec = { url: url.replace(HOST, ''), status, ms: Date.now() - t0, limitHeaders: headers, body: body != null ? body : text.slice(0, 2000) };
  out.calls.push(rec);
  return rec;
}

const listOf = (b) => (b && (b.results || b.data || b.items || b.vehicles || (Array.isArray(b) ? b : null))) || [];
const stop = (s) => s === 401 || s === 402 || s === 403 || s === 429;

exports.handler = async (event) => {
  try { connectLambda(event); } catch (e) {}
  const q = event.queryStringParameters || {};
  if (q.token !== TOKEN) return { statusCode: 404, body: 'Not found' };
  const st = getStore({ name: 'greenlane', consistency: 'strong' });
  const cached = await st.get(KEY, { type: 'json' });
  if (cached && q.fresh !== TOKEN) return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cached: true, ...cached }, null, 1) };
  if (!process.env.CARAPIS_API_KEY) return { statusCode: 500, body: 'CARAPIS_API_KEY is not set' };

  const out = { at: new Date().toISOString(), calls: [] };
  const src = await hit(HOST + '/apix/api/sources/', out);
  if (!stop(src.status)) {
    let list = await hit(HOST + '/apix/api/vehicles/?source=be-forward&limit=5', out);
    if (list.status === 404) list = await hit(HOST + '/v2/listings?source=be-forward&limit=5', out);
    const first = listOf(list.body)[0];
    const id = first && (first.id || first.vehicle_id || first.uuid);
    if (id && !stop(list.status)) await hit(HOST + '/apix/api/vehicles/' + encodeURIComponent(id) + '/', out);
  }
  out.requestsUsed = out.calls.length;
  await st.setJSON(KEY, out);
  return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out, null, 1) };
};
