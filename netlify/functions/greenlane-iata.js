// Green Lane: send IATA Cargo-XML messages (house air waybills, XFZB) to an ASYCUDA World IATA web service and read the XFNM reply.
// Two ways in, both published by ASYCUDA countries:
//  - "rest": the newer ASYCUDA IATA REST service (Aruba): GET <base>token with HTTP Basic -> a 5-minute Bearer token, then
//            POST <base>sendMessageXFZB with JSON { airline, messageXML (Base64), structure: 4 } -> { success, idDocument, xmlPayload (Base64 XFNM), errorMessage }
//  - "soap": the older asyws2iata SOAP service (Bangladesh, Angola): POST the WSDL endpoint with sendMessageXFZB(airline, xfzb) -> xfnm
// SVG Customs has not said which (if either) it runs, so nothing is sent unless the service is set up in Netlify settings:
//   GL_IATA_MODE (rest | soap), GL_IATA_URL (base or endpoint), GL_IATA_USER, GL_IATA_PASS, GL_IATA_AIRLINE (default airline code)
// Logins stay in Netlify's environment; they never reach the page or the repo.
const X = require('../../public/greenlane/xfzb.js');

const STRUCTURE = { XFFM: 1, XFWB: 2, XFHL: 3, XFZB: 4, XTMV: 6 };
const tokens = new Map();   // per base+user: { token, until }

function config(env) {
  env = env || process.env;
  const mode = String(env.GL_IATA_MODE || '').toLowerCase(), url = String(env.GL_IATA_URL || '').trim();
  if (!mode || !url) return null;
  if (!/^(rest|soap)$/.test(mode)) return { error: `GL_IATA_MODE must be rest or soap, not "${mode}"` };
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(url)) return { error: 'GL_IATA_URL must be https' };
  return { mode, url: mode === 'rest' && !url.endsWith('/') ? url + '/' : url, user: env.GL_IATA_USER || '', pass: env.GL_IATA_PASS || '', airline: env.GL_IATA_AIRLINE || '' };
}

const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
const unb64 = s => Buffer.from(String(s || ''), 'base64').toString('utf8');

async function timed(fetchFn, url, init, ms) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms || 60000);
  try { return await fetchFn(url, { ...init, signal: ac.signal }); }
  finally { clearTimeout(t); }
}

async function restToken(cfg, fetchFn, now) {
  const key = cfg.url + '|' + cfg.user, hit = tokens.get(key);
  if (hit && hit.until > now) return hit.token;
  const r = await timed(fetchFn, cfg.url + 'token', { method: 'GET', headers: { Authorization: 'Basic ' + b64(`${cfg.user}:${cfg.pass}`) } }, 20000);
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok || !j.access_token) return { error: `Customs refused the login (${j.errorMessage || r.status})` };
  tokens.set(key, { token: j.access_token, until: now + Math.max(30, (Number(j.expires_in) || 300) - 30) * 1000 });
  return j.access_token;
}

// send one message. kind: 'XFZB' (default). Returns { ok, document, status, reason, accepted, waiting, rejected, raw } or { error }
async function send(xml, opts) {
  opts = opts || {};
  const cfg = opts.config || config(opts.env);
  if (!cfg) return { error: 'The Customs IATA service is not set up yet (no address or login). Download the files instead.', notSetUp: true };
  if (cfg.error) return { error: cfg.error };
  const fetchFn = opts.fetch || fetch, now = opts.now || Date.now(), kind = (opts.kind || 'XFZB').toUpperCase();
  const airline = String(opts.airline || cfg.airline || '').toUpperCase();
  if (!/^[A-Z0-9]{2}$/.test(airline)) return { error: 'No airline code (2 characters, e.g. AA) for this flight' };
  if (!STRUCTURE[kind]) return { error: `Unknown message ${kind}` };
  try {
    if (cfg.mode === 'rest') {
      const tok = await restToken(cfg, fetchFn, now);
      if (tok && tok.error) return tok;
      const body = { airline, messageXML: b64(xml), structure: STRUCTURE[kind] };
      if (kind === 'XFHL') body.master = opts.master || '';
      const r = await timed(fetchFn, cfg.url + 'sendMessage' + kind, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, opts.timeoutMs || 20000);
      if (r.status === 401) tokens.delete(cfg.url + '|' + cfg.user);
      let j = {}; try { j = await r.json(); } catch (e) {}
      if (!j.success) return { error: j.errorMessage || `Customs answered ${r.status}`, correlation: j.correlationId };
      const xfnm = unb64(j.xmlPayload), p = X.parseXFNM(xfnm);
      return { ...p, ok: !p.error, document: j.idDocument || p.document, correlation: j.correlationId, raw: xfnm };
    }
    // soap
    const op = 'sendMessage' + kind, field = kind.toLowerCase();
    const env = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:api="http://www.asycuda.org/api2"><soapenv:Header/><soapenv:Body><api:${op}><airline>${airline}</airline><${field}><![CDATA[${String(xml).replace(/]]>/g, ']]]]><![CDATA[>')}]]></${field}></api:${op}></soapenv:Body></soapenv:Envelope>`;
    const headers = { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '' };
    if (cfg.user) headers.Authorization = 'Basic ' + b64(`${cfg.user}:${cfg.pass}`);
    const r = await timed(fetchFn, cfg.url.replace(/\?wsdl$/i, ''), { method: 'POST', headers, body: env }, opts.timeoutMs || 20000);
    const text = await r.text();
    if (!r.ok) { const f = /<faultstring[^>]*>([\s\S]*?)<\/faultstring>/i.exec(text); return { error: f ? f[1].trim() : `Customs answered ${r.status}` }; }
    const m = /<(?:\w+:)?xfnm[^>]*>([\s\S]*?)<\/(?:\w+:)?xfnm>/i.exec(text);
    let inner = m ? m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '') : text;
    if (/&lt;/.test(inner)) inner = inner.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const p = X.parseXFNM(inner);
    return { ...p, ok: !p.error, raw: inner };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'No reply from Customs in time' : 'Could not reach Customs: ' + e.message };
  }
}

module.exports = { config, send, STRUCTURE, _tokens: tokens };
