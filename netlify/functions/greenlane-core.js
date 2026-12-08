// Green Lane: the Broker Assistant for SVG customs entries (ASYCUDA World 4.4.0).
// Shared by greenlane.js (quick actions) and greenlane-work-background.js (photo reading, classification).
// Green Lane prepares entries; a registered broker/declarant reviews and lodges them in ASYCUDA.
const path = require('path');
const fs = require('fs');
const { checkAuth } = require('./pal-core');
const { assessEntry, assessItem, r2 } = require('./greenlane-calc');
const VEH = require('./greenlane-vehicle');
const MATCH = require('./greenlane-match');
const { buildSadXml } = require('./greenlane-sad');
const { weightCheck } = require('./greenlane-weight');

const MODEL = 'claude-sonnet-5-5';

// ------------------------------------------------------------------ tariff (SVG HS 2022 with rates, 7,147 lines)
let TARIFF = null;
function tariff() {
  if (TARIFF) return TARIFF;
  const candidates = [
    path.join(__dirname, 'greenlane-data', 'svg-tariff-hs2022.json'),
    path.join(process.env.LAMBDA_TASK_ROOT || '', 'netlify/functions/greenlane-data/svg-tariff-hs2022.json'),
  ];
  for (const p of candidates) { try { TARIFF = JSON.parse(fs.readFileSync(p, 'utf8')).lines; break; } catch (e) {} }
  if (!TARIFF) throw new Error('tariff file missing');
  // Customs' online tariff search where it differs from the PDF (rates, national lines the PDF lacks, lines it no longer has)
  try { const ON = dataFile('svg-tariff-online.json');
    for (const c of ON.removed || []) delete TARIFF[c];
    for (const [c, r] of Object.entries(ON.rates || {})) if (TARIFF[c]) { const was = {}; for (const k of Object.keys(r)) was[k] = TARIFF[c][k]; TARIFF[c] = { ...TARIFF[c], ...r, online: { was } }; }
    for (const [c, l] of Object.entries(ON.added || {})) if (!TARIFF[c]) TARIFF[c] = { ...l, online: { added: true } };
  } catch (e) { /* no online differences file */ }
  // tariff orders newer than the published tariff (e.g. S.R.&O. 14 of 2026 on pasta), while they're in force
  const today = new Date().toISOString().slice(0, 10);
  for (const o of ordersData().orders || []) if (today >= o.from && (!o.to || today < o.to))
    for (const [code, l] of Object.entries(o.lines)) TARIFF[code] = { surcharge: null, excise: null, epa: null, ...l, order: { ref: o.ref, title: o.title, notice: o.notice } };
  return TARIFF;
}
let ORDERS = null;
function ordersData() { if (ORDERS) return ORDERS; try { ORDERS = dataFile('svg-tariff-orders.json'); } catch (e) { ORDERS = { orders: [] }; } return ORDERS || { orders: [] }; }
// CARICOM's less and more developed countries (Revised Treaty of Chaguaramas), for orders that charge them differently
const CARICOM_LDC = new Set(['AG', 'BZ', 'DM', 'GD', 'HT', 'MS', 'KN', 'LC', 'VC']), CARICOM_MDC = new Set(['BS', 'BB', 'GY', 'JM', 'SR', 'TT']);
const caricomGroup = (o) => CARICOM_LDC.has(o) ? 'LDC' : CARICOM_MDC.has(o) ? 'MDC' : null;
// Official HS 2022 heading/subheading texts, so a line that only says "Other" still carries its full meaning.
let HSD = null;
function hsDesc(code) {
  if (!HSD) { try { HSD = JSON.parse(fs.readFileSync(path.join(__dirname, 'greenlane-data', 'hs2022-desc.json'), 'utf8')); } catch (e) { try { HSD = JSON.parse(fs.readFileSync(path.join(process.env.LAMBDA_TASK_ROOT || '', 'netlify/functions/greenlane-data/hs2022-desc.json'), 'utf8')); } catch (e2) { HSD = {}; } } }
  const c = String(code || ''); return { heading: HSD[c.slice(0, 4)] || '', subheading: HSD[c.slice(0, 6)] || '' };
}
// Facts learned from real ASYCUDA entries (tools/asycuda-learn): ASYCUDA's live tariff is the authority where the
// published PDF lags (national lines it lacks, changed rates, excise kind, bottle levy, supplementary units).
let AW = null;
const awLines = () => AW || (AW = (dataFile('svg-tariff-asycuda.json').lines) || {});
// Excise kind where no entry has shown it yet: beverages of 2203-2208 are charged per litre, fuels per unit; the rest % of value.
const SPECIFIC_EXCISE = /^(220[3-8]|2710|2711)/;
function exciseOf(code, rate, aw) {
  if (aw && aw.excise) return aw.excise;
  if (rate == null) return null;
  if (SPECIFIC_EXCISE.test(code) || (/^2402/.test(code) && rate < 1)) return { kind: 'per', rate, unit: /^22/.test(code) ? 'LTR' : null };
  return { kind: 'pct', rate };
}
// Lines that have more specific lines under them in the tariff (e.g. 2001.90.00.000 "Other:" beside 2001.90.10 and 2001.90.90):
// only the specific lines can be declared, so the general one is never offered and is stopped if entered.
let PARENTS = null;
function parentsOf() {
  if (PARENTS) return PARENTS; PARENTS = new Map(); const all = [...new Set([...Object.keys(tariff()), ...Object.keys(awLines())])];
  for (const c of all) { const kids = [...(c.slice(6) === '00000' ? all.filter(x => x !== c && x.startsWith(c.slice(0, 6)) && x.slice(6, 8) !== '00') : []), ...(c.slice(8) === '000' ? all.filter(x => x !== c && x.startsWith(c.slice(0, 8)) && x.slice(8) !== '000') : [])];
    if (kids.length) PARENTS.set(c, kids.sort()); }
  return PARENTS;
}
function line(code) {
  const t = tariff()[code], aw = awLines()[code];
  if (!t && !aw) return null;
  const h = hsDesc(code), b = t || {}, seen = aw && aw.seen > 0;
  const duty = seen && aw.duty != null ? aw.duty : (b.import_duty ?? 0), vat = seen && aw.vat != null ? aw.vat : (b.vat ?? 16);
  const ex = exciseOf(code, aw && aw.excise ? aw.excise.rate : b.excise, aw);
  const differs = seen && t && ((b.import_duty ?? 0) !== aw.duty || (b.vat ?? 16) !== aw.vat);
  return { code, desc: (aw && aw.desc) || b.desc || h.subheading || '', hs: [h.heading, h.subheading].filter(Boolean).join(' › '), duty, excise: ex ? ex.rate : null, exciseKind: ex ? ex.kind : null, exciseUnit: ex ? ex.unit : null,
    surcharge: b.surcharge, csc: seen && aw.csc != null ? aw.csc : (b.csc ?? 6), vat,
    // an EPA rate above the general rate is a misread in the published tariff: never used
    epa: b.epa != null && b.epa < duty ? b.epa : null,
    // a duty rate no tariff line can have (e.g. 3000%) is a misread too: the broker gives ASYCUDA's rate
    suspect: duty > 100 ? `the tariff data gives ${duty}% duty, which can't be right` : undefined,
    subLines: parentsOf().get(code), dbl: aw && aw.dbl ? aw.dbl.rate : (BOTTLE_LINE.test(code + ' ' + (b.desc || '')) ? 0.5 : null),
    online: b.online, order: b.order, caricomRates: (aw && aw.caricom) || b.caricom, caricomOnly: b.caricomOnly, thirdCountry: b.thirdCountry, caricomLine: b.caricomLine, thirdCountryLine: b.thirdCountryLine,
    units: (aw && aw.units) || ['NMB'], fromAsycuda: !!seen, notInPdf: !t, pdfDuty: differs ? (b.import_duty ?? 0) : undefined, pdfVat: differs ? (b.vat ?? 16) : undefined };
}
// Bottle deposit levy (Environmental Levy Act Cap. 427: beer, stout, malt, ale, aerated drinks, juices, water in non-returnable
// bottles or cans), EC$0.50 a container as ASYCUDA charges it: tariff lines that say bottles or cans, and beer (2203).
const BOTTLE_LINE = /^2203|^22\d{9} .*bottles or cans/i;
function linesUnder(hs6) { return [...new Set([...Object.keys(tariff()), ...Object.keys(awLines())])].filter(k => k.startsWith(hs6) && !parentsOf().has(k)).sort().map(line); }

// ------------------------------------------------------------------ store (Netlify Blobs)
// Strong consistency first; where Netlify can't serve it ("uncachedEdgeURL"), the normal store (catches up within a minute).
function store(getStore) {
  const strong = getStore({ name: 'greenlane', consistency: 'strong' });
  let normal = null;
  const plain = () => normal || (normal = getStore({ name: 'greenlane' }));
  const noStrong = e => /uncachedEdgeURL|strong consistency/i.test(String(e && e.message || e));
  const run = async fn => { try { return await fn(strong); } catch (e) { if (noStrong(e)) return fn(plain()); throw e; } };
  return {
    get: k => run(st => st.get(k, { type: 'json' })).catch(() => null),
    set: (k, v) => run(st => st.setJSON(k, v)),
    del: k => run(st => st.delete(k)),
    list: async p => (await run(st => st.list({ prefix: p }))).blobs.map(b => b.key),
    // Atomic conditional writes (for the shared-batch live lock). getMeta hands back the value + its etag;
    // setIf writes only if the key is still untouched since then (onlyIfMatch) or still absent (onlyIfNew),
    // returning { modified } so the caller knows whether it won the race. Airtight even on simultaneous clicks.
    // A real store error propagates (callers must not mistake an outage for "nobody holds this"). A store without etags
    // (a plain test double) reads normally with etag null, and callers fall back to a plain write.
    getMeta: async k => { const r = await run(st => typeof st.getWithMetadata === 'function' ? st.getWithMetadata(k, { type: 'json' }) : st.get(k, { type: 'json' }).then(d => (d == null ? null : { data: d, etag: null }))); return r ? { data: r.data, etag: r.etag || null } : { data: null, etag: null }; },
    setIf: (k, v, opt) => run(st => typeof st.getWithMetadata === 'function'
      ? st.setJSON(k, v, (opt && opt.etag) ? { onlyIfMatch: opt.etag } : { onlyIfNew: true })
      : st.setJSON(k, v).then(() => ({ modified: true }))),   // a store without etags can't compare-and-set: plain write
  };
}
const memKey = (desc) => 'memory/' + String(desc || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(w => w.length > 1).slice(0, 12).join('-').slice(0, 120);

// ------------------------------------------------------------------ auth
// Signed in with the AVA admin password (the temporary test pass was removed on 2 Dec 2026; testers get their own accounts).
async function authed(event) {
  const pw = (event.headers && (event.headers['x-gl-pass'] || event.headers['X-GL-Pass'])) || '';
  if (!pw) return false;
  return checkAuth(pw);
}

// ------------------------------------------------------------------ Claude
// AI usage meter: every Claude call made while a request runs adds its tokens to that request's meter
// (owner-only cost view in the Monitor). Prices: US$ per million tokens for MODEL.
// (in the browser's offline engine there is no AI and no async_hooks: the meter does nothing there)
let METER; try { METER = new (require('async_hooks').AsyncLocalStorage)(); } catch (e) { METER = { run: (m, fn) => fn(), getStore: () => null }; }
const PRICE = { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 };
const usdOf = m => ((m.in || 0) * PRICE.in + (m.out || 0) * PRICE.out + (m.cacheRead || 0) * PRICE.cacheRead + (m.cacheWrite || 0) * PRICE.cacheWrite) / 1e6;
async function metered(fn) { const m = { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }; const r = await METER.run(m, fn); return [r, m]; }
const meterHere = () => METER.getStore() || null;
async function claude(system, content, { maxTokens = 4000, ms = 240000 } = {}) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('no ANTHROPIC_API_KEY');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
    });
    const j = await r.json();
    const m = METER.getStore(), u = j && j.usage;
    if (m && u) { m.calls++; m.in += u.input_tokens || 0; m.out += u.output_tokens || 0; m.cacheRead += u.cache_read_input_tokens || 0; m.cacheWrite += u.cache_creation_input_tokens || 0; }
    if (!r.ok) throw new Error((j.error && j.error.message) || 'Claude error ' + r.status);
    return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
  } finally { clearTimeout(t); }
}
// Ask for JSON; if the reply doesn't parse (an unescaped quote, a stray comma), ask once more.
// Each call must finish within Netlify's 26 s, so the retry only uses the time that's left.
async function askJSON(system, content, opts = {}) {
  const t0 = Date.now(), budget = 24000;
  const t1 = await claude(system, content, { ...opts, ms: budget - 500 });
  try { return json(t1); } catch (e) {
    const left = budget - (Date.now() - t0);
    if (left < 5000) throw new Error('The AI reply was cut short; please try again');
    const retry = [...content, { type: 'text', text: 'Your previous reply was not valid JSON (' + e.message + '). Reply again with the same content as strictly valid JSON only. Escape any double quotes inside strings (write 8-10 in, not 8-10").' }];
    const t2 = await claude(system, retry, { ...opts, ms: left });
    try { return json(t2); } catch (e2) { const m = /position (\d+)/.exec(e2.message); const at = m ? +m[1] + t2.indexOf('{') : 0; throw new Error(`${e2.message} | near: ${t2.slice(Math.max(0, at - 160), at + 60).replace(/\s+/g, ' ')}`); }
  }
}
// Take the first complete {...} object (replies sometimes add a second object or notes after it),
// then tolerate trailing commas.
function json(text) {
  const s = text.indexOf('{'); if (s < 0) throw new Error('reader gave no JSON');
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = s; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) { end = i; break; }
  }
  const raw = text.slice(s, end > 0 ? end + 1 : text.lastIndexOf('}') + 1);
  try { return JSON.parse(raw); } catch (err) { return JSON.parse(raw.replace(/,\s*([}\]])/g, '$1')); }
}

// ------------------------------------------------------------------ 1. read the documents
const READ_SYSTEM = `You read shipping documents photographed by a customs broker in St Vincent and the Grenadines: supplier invoices, air waybills, bills of lading, import permits and certificates. Extract exactly what is printed. Never invent values: if something is missing, use null. Each call may receive only ONE of the shipment's documents, so never report other documents as missing (no "no air waybill photographed", no "permit not provided"). Put in "uncertain" ONLY values that are printed on THIS document but are hard to read or ambiguous (blurred digits, cut-off text, unclear decimal point, conflicting totals). Do not list values that simply aren't on the document, and ignore watermarks, TEST/SPECIMEN marks, stamps and blank signature lines. Numbers as plain numbers (no commas or currency signs). Dates as YYYY-MM-DD. Country and origin as ISO 2-letter codes. A line's origin is where the goods were made: "T/T" or "TT" in the payment terms means telegraphic transfer, never an origin. An "ASYCUDA waybill" is Customs' own printout of a manifested waybill or bill of lading (from ASYCUDA World: manifest/registration reference, office, voyage or flight, waybill/B-L reference and line number, packages and package code, gross mass, marks, location of goods): put it in "manifest", not "transport" — the carrier's own air waybill or bill of lading goes in "transport". A document granting relief from duties or taxes (Cabinet decision or waiver letter, Hotels Aid or Fiscal Incentives order, returning national approval, diplomatic note, Ministry approval) goes in "approvals": its reference number, who issued it, who it benefits, the percentage RELIEVED and the taxes it relieves, and the goods it covers. "percent" is always the share waived: if the document says what is payable (e.g. "25% of duty payable"), record 100 minus that (75); taxes that stay payable in full (e.g. "CSC payable in full") are not listed in "taxes". An import permit stays in "permits". List every charge, fee and discount printed below the goods in "charge_lines", one per printed line, with its own label and amount. Invoice charges: every transport charge from the supplier's door to arrival in St Vincent is freight — air/ocean freight, fuel surcharge, security fee, handling, terminal, documentation and forwarder fees go in "external_freight" (add them up); trucking or delivery from the supplier to the port/airport of export goes in "internal_freight". "other" is only for non-transport costs (packing, certificates, inspection fees, royalties); "discount" for a discount shown as a separate line. Reply with ONE JSON object only, no prose.`;
const READ_SHAPE = `{
 "documents":[{"photo":1,"type":"invoice|awb|bl|asycuda_waybill|permit|approval|certificate|other","title":"..."}],
 "approvals":[{"kind":"cabinet_waiver|hotels_aid_order|fiscal_incentives_order|returning_national|diplomatic|ministry_approval|government_contract|statutory_body|other","reference":"","date":"","expires":"","issued_by":"","beneficiary":"","percent":null,"taxes":["import duty|excise|CSC|VAT|vehicle surcharge|all taxes"],"goods":"what the approval covers, as written","quantity_limit":"","conditions":["..."],"procedure_code":"if a customs procedure code (e.g. 4300 T01) is printed"}],
 "invoice":{"number":"","date":"","currency":"ISO 4217 code, e.g. USD, TTD, BBD, DKK","currency_printed":"the currency exactly as printed on the invoice: symbol or code, e.g. $, US$, TT$, USD","incoterm":"FOB|CFR|CIF|EXW|CPT|...","incoterm_place":"","seller":{"name":"","address":"","country":""},"buyer":{"name":"","address":"","account":"the customer's account, suite or box number with a forwarder, if printed (e.g. SPX 1234, Suite 1234)"},"ship_to":{"name":"","address":""},
   "lines":[{"description":"","hs_on_invoice":null,"origin":"","quantity":0,"unit":"","unit_price":0,"amount":0,"net_kg":null,"year":"for a motor vehicle only: year of manufacture, else null","engine_cc":"motor vehicle only: engine size in cc (2.0L = 2000), else null","fuel":"motor vehicle only: gasoline|diesel|hybrid|electric, else null","vehicle":"motor vehicle only, else null: {\"chassis\":\"chassis or frame number\",\"vin\":\"17-character VIN if printed\",\"engineNo\":\"engine number\",\"make\":\"\",\"model\":\"\",\"colour\":\"\",\"odometer\":km as a number,\"steering\":\"RHD|LHD\",\"seats\":null,\"doors\":null,\"used\":true|false}"}],
   "subtotal":0,"charge_lines":[{"label":"each charge or discount printed below the goods, as written","amount":0}],"charges":{"external_freight":null,"internal_freight":null,"insurance":null,"other":null,"other_label":null,"discount":null},"total":0,"packages":"","gross_kg":null,"references":["shipping references printed on the invoice: waybill, tracking, mailbox or account numbers, as printed"]},
 "transport":{"kind":"awb|bl|null","number":"","date":"","carrier":"","shipper":"","consignee":"","from":"airport or port of departure as printed (code or name)","to":"","flight_or_vessel":"","pieces":null,"packaging":"","gross_kg":null,"freight":null,"freight_currency":"currency of the freight figure as printed, ISO code, e.g. USD","insurance":null,"freight_terms":"PREPAID|COLLECT|null","invoice_ref":null,"container":null},
 "manifest":{"manifest_ref":"year and number as printed, e.g. 2026 38","office":"","voyage_or_flight":"","arrival_date":"","bol_reference":"","master_bol":"master/consolidation B-L if printed","line_number":null,"bol_nature":"","consignee":"","consignee_code":"importer code printed with the consignee, e.g. C0001007","exporter":"","packages":null,"package_code":"","gross_kg":null,"marks":"","description":"","location_code":"","departure_code":"place of loading code if printed","departure":"place/port of loading as printed, e.g. Aguadilla","destination_code":"","freight":null,"freight_currency":"","freight_terms":"PP|CC|null"},
 "permits":[{"number":"","type":"","authority":"","importer":"","issued":"","expires":"","port":"","invoice_ref":null,"goods":[{"what":"","max":null,"unit":""}],"requires_documents":["documents that must accompany the goods, e.g. phytosanitary certificate"],"conditions":["other conditions, e.g. inspection on arrival"]}],
 "uncertain":[{"field":"","reason":""}]
}`;
// ------------------------------------------------------------------ 1b. a manifest, one page at a time
// A forwarder's consolidated manifest lists many house waybills. Each page (or each chunk of a spreadsheet) is read on
// its own, in a background job, and the page puts the rows back together (public/greenlane/manifest-merge.js).
const MANIFEST_SYSTEM = `You read one page of a cargo manifest for a customs broker in St Vincent and the Grenadines. The page usually lists many house waybills or bills of lading (a forwarder's consolidated manifest, a carrier's manifest, an ASYCUDA manifest printout or a spreadsheet export). It may also be a single ASYCUDA waybill printout or a single air waybill / bill of lading: then return that one waybill as the only row.
Copy what is printed, row by row, in the order printed. Never invent values: leave a field out if it isn't on the page. Waybill and consignee codes must be copied character for character (keep letters, digits and dashes exactly; don't "correct" them). Numbers as plain numbers (no commas or currency signs). Skip column headings, page headers repeated on each page, subtotal and "carried forward" lines.
If a row is cut by the top of the page (it starts without its waybill number, continuing the previous page), set first_continues true and give that row first with whatever it shows. If the last row runs off the bottom of the page, set last_continues true.
In "u" list the keys of values printed on THIS page that are hard to read (blurred digits, cut-off text, unclear decimal point). Don't list values that simply aren't printed.
"totals": only if this page prints totals for the whole manifest (number of waybills or B/Ls, total packages, total gross weight); otherwise null.
Reply with JSON only, no notes.`;
const MANIFEST_SHAPE = `{"header":{"manifest_ref":"","voyage_or_flight":"","office":"","departure":""},"totals":{"waybills":null,"packages":null,"gross_kg":null},"first_continues":false,"last_continues":false,
"rows":[{"n":"manifest line number","b":"house waybill / B-L number","m":"master waybill if shown","c":"consignee name","cc":"consignee code / TIN if shown","acct":"the customer's account, suite or box number with the forwarder, if shown","p":0,"pc":"package type code or word","kg":0,"f":"freight amount if shown","fc":"freight currency","d":"goods, short","from":"place of loading","loc":"location of goods code","u":[]}]}`;
// Spreadsheet reading, hardened: SheetJS is installed from its own site (0.20.3; the npm copy stopped at 0.18.5, which has
// open advisories). Uploads are still size-capped, must look like a real spreadsheet, are read with a row limit, and checked.
const SHEET_MAX_BYTES = 8 * 1024 * 1024, SHEET_MAX_ROWS = 3000;
function readSheet(im) {
  const XLSX = require('xlsx');
  const buf = Buffer.from(String(im.data || ''), 'base64');
  if (!buf.length) throw new Error('That spreadsheet is empty.');
  if (buf.length > SHEET_MAX_BYTES) throw new Error('That spreadsheet is too large. Please send a file under 8 MB.');
  const zip = buf[0] === 0x50 && buf[1] === 0x4b, ole = buf[0] === 0xd0 && buf[1] === 0xcf;
  const head = buf.slice(0, 2000).toString('latin1');
  const text = !zip && !ole && !/[\x00-\x08\x0e-\x1f]/.test(head);
  if (!zip && !ole && !text) throw new Error('That file does not look like a spreadsheet.');
  const before = Object.getOwnPropertyNames(Object.prototype).length;
  let wb;   // a damaged file makes the library throw bare strings: always answer with a plain, readable error
  try { wb = XLSX.read(buf, { type: 'buffer', sheetRows: SHEET_MAX_ROWS, bookVBA: false, cellStyles: false, cellHTML: false, cellFormula: false }); }
  catch (e) { throw new Error('That spreadsheet is damaged and could not be read. Save it again from Excel and send the new file.'); }
  if (!wb || !Array.isArray(wb.SheetNames)) throw new Error('That spreadsheet is damaged and could not be read. Save it again from Excel and send the new file.');
  if (Object.getOwnPropertyNames(Object.prototype).length !== before) throw new Error('That spreadsheet could not be read safely.');
  return { XLSX, wb };
}
const SHEET_ROWS = 60;   // spreadsheet rows read per call
function sheetChunks(im) {
  const { XLSX, wb } = readSheet(im);
  const out = [];
  for (const n of wb.SheetNames.slice(0, 5)) {
    const lines = XLSX.utils.sheet_to_csv(wb.Sheets[n]).split('\n').filter(l => l.replace(/,/g, '').trim());
    if (!lines.length) continue;
    // the column headings (the first row as wide as most rows) and anything above them go with every part, so each can be read on its own
    const filled = l => l.split(',').filter(c => c.trim()).length, cnt = {};
    for (const l of lines) cnt[filled(l)] = (cnt[filled(l)] || 0) + 1;
    const width = +Object.entries(cnt).sort((x, y) => y[1] - x[1] || y[0] - x[0])[0][0];
    const hi = Math.max(0, lines.slice(0, 25).findIndex(l => filled(l) >= width));
    const head = lines.slice(0, hi + 1).join('\n'), body = lines.slice(hi + 1);
    for (let i = 0; i < Math.max(1, body.length); i += SHEET_ROWS) out.push(`Sheet "${n}", rows ${i + 1}-${Math.min(body.length, i + SHEET_ROWS)} of ${body.length}${i + SHEET_ROWS < body.length ? ' (more rows follow in the next part)' : ' (last part)'}:\n${head}\n${body.slice(i, i + SHEET_ROWS).join('\n')}`);
  }
  return out;
}
async function readManifestPart(content) {
  const t = await claude(MANIFEST_SYSTEM, [...content, { type: 'text', text: `Read every row. JSON in this shape:\n${MANIFEST_SHAPE}` }], { maxTokens: 16000, ms: 240000 });
  try { return json(t); } catch (e) {
    const t2 = await claude(MANIFEST_SYSTEM, [...content, { type: 'text', text: `Read every row. Reply with strictly valid JSON only (escape double quotes inside strings), in this shape:\n${MANIFEST_SHAPE}` }], { maxTokens: 16000, ms: 240000 });
    return json(t2);
  }
}
// one uploaded page (an image or a one-page PDF), or a whole spreadsheet read in parts; always returns { pages: [...] }
async function readManifest(im) {
  if (/sheet|excel|csv/i.test(im.mediaType || '') || /\.(xlsx|xls|csv)$/i.test(im.name || '')) {
    const pages = []; for (const text of sheetChunks(im)) pages.push(await readManifestPart([{ type: 'text', text }]));
    return { pages };
  }
  const doc = im.mediaType === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: im.data } } : { type: 'image', source: { type: 'base64', media_type: im.mediaType || 'image/jpeg', data: im.data } };
  return { pages: [await readManifestPart([{ type: 'text', text: `Page${im.page ? ' ' + im.page + (im.of ? ' of ' + im.of : '') : ''}${im.name ? ' (' + im.name + ')' : ''}:` }, doc])] };
}

async function readDocuments(images) {
  const content = [];
  images.forEach((im, i) => {
    content.push({ type: 'text', text: `Photo ${i + 1}${im.name ? ' (' + im.name + ')' : ''}:` });
    if (im.mediaType === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: im.data } });
    else if (/sheet|excel|csv/i.test(im.mediaType || '') || /\.(xlsx|xls|csv)$/i.test(im.name || '')) {
      // Spreadsheet invoices/packing lists: turned into plain text tables for the reader.
      const { XLSX, wb } = readSheet(im);
      const text = wb.SheetNames.slice(0, 5).map(n => `Sheet "${n}":\n` + XLSX.utils.sheet_to_csv(wb.Sheets[n]).split('\n').slice(0, 400).join('\n')).join('\n\n');
      content.push({ type: 'text', text: text.slice(0, 60000) });
    }
    else content.push({ type: 'image', source: { type: 'base64', media_type: im.mediaType || 'image/jpeg', data: im.data } });
  });
  content.push({ type: 'text', text: `Read every photo. Combine them into this JSON shape (leave out sections with no document; several invoices -> use the first and note the rest in "uncertain"):\n${READ_SHAPE}` });
  return sortCharges(await askJSON(READ_SYSTEM, content, { maxTokens: 4000, ms: 12500 }));
}

// ------------------------------------------------------------------ 2. classify
const CLASSIFY_A = `You are a customs classification specialist applying the WCO Harmonized System (HS 2022) and its General Rules of Interpretation. For each invoice line give the most likely HS 2022 six-digit subheading and a serious alternative where one exists. Use GRI 1 (heading texts and section/chapter notes) first, then GRI 3 and GRI 6. Supplier HS codes are hints only (often another country's national code). Where a neighbouring heading could apply (for example precious-metal vs other watch cases, LED lamps vs other lamps or luminaires, toilet paper vs other household paper), name it in also_consider. List the facts that would change the answer. Where an item has known_facts (the broker's answers), apply them, and don't ask those again. Where an item has not_these_lines, the broker wants another option: give the next most likely subheading (it may be the same six digits only if other national lines under it remain). Reply with JSON only.`;
const CLASSIFY_B = `You are finishing tariff classification for St Vincent and the Grenadines. Each line comes with candidate SVG national tariff lines (11 digits = HS6 + 2 + 3 national digits), their rates, and "hs": the official HS 2022 heading › subheading text. Check every condition in the hs text against the item (material, case metal, LED or not, retail packing, fat content, ply) before choosing; the SVG desc only adds the national split. Pick exactly one line from the candidates for each item, using the facts given (packaging, retail or not, material, use). Explain briefly with the heading and the deciding note or rule. Give confidence 0-1. Give one alternative line from the candidates (or null) where a reasonable officer could choose differently. Where an item has known_facts (the broker's answers), decide on them and don't repeat those questions; ask only what is still unknown. Reply with JSON only.`;

// Lines go out two at a time in parallel, so a long invoice can't run past Netlify's time limit.
// Each item keeps its original n, so answers map back regardless of chunk.
async function inChunks(list, ask, size = 2) {
  const parts = []; for (let i = 0; i < list.length; i += size) parts.push(list.slice(i, i + size));
  const t0 = Date.now();
  const res = await Promise.all(parts.map(p => ask(p).catch((e) => Date.now() - t0 > 13000 ? Promise.reject(e) : Promise.all(p.map(one => ask([one]).catch(() => ({ lines: [] })))).then(rs => ({ lines: rs.flatMap(r => r.lines || []) })))));
  return res.flatMap(r => (r && r.lines) || []);
}
// Stage A (parallel quick calls): memory hits, else HS 2022 six-digit picks + SVG candidate lines.
async function classifyA(items, getMemory) {
  const out = items.map(() => null), todo = [];
  for (let i = 0; i < items.length; i++) {
    const m = items[i].fresh || (items[i].answers || []).length || (items[i].exclude || []).length ? null : await getMemory(items[i].description);
    if (m && m.code && line(m.code)) out[i] = { final: { code: m.code, confidence: 1, source: m.source, reason: `${m.source === 'customs' ? 'Customs decided' : 'Broker confirmed'} this line for "${m.description}" on ${String(m.at).slice(0, 10)}.${m.note ? ' ' + m.note : ''}`, confirmedOn: m.answers || [], alternative: null, questions: [] } };
    else todo.push(i);
  }
  if (todo.length) {
    const listA = todo.map((i, n) => ({ n, description: items[i].description, origin: items[i].origin, unit: items[i].unit, quantity: items[i].quantity, unit_price: items[i].unit_price, hs_on_invoice: items[i].hs_on_invoice, known_facts: items[i].answers || undefined, not_these_lines: (items[i].exclude || []).length ? items[i].exclude : undefined }));
    const a = { lines: await inChunks(listA, (part) => askJSON(CLASSIFY_A, [{ type: 'text', text: `Lines:\n${JSON.stringify(part)}\n\nJSON: {"lines":[{"n":0,"hs6":"######","alt_hs6":"######|null","also_consider":["######"],"reason":"heading and rule, one sentence","facts_needed":["..."]}]}` }], { maxTokens: 3000 })) };
    for (const r of a.lines || []) {
      const i = todo[r.n]; if (i === undefined) continue;
      // candidates: the chosen subheadings first, then their siblings in the same heading, then any heading named in also_consider (max 45)
      const six = [r.hs6, r.alt_hs6, ...(r.also_consider || [])].map(x => String(x || '').replace(/\D/g, '').slice(0, 6)).filter(x => x.length === 6);
      const seen = new Set(), cands = [];
      const push = arr => { for (const c of arr) if (c && !seen.has(c.code) && cands.length < 45) { seen.add(c.code); cands.push(c); } };
      for (const h of six) push(linesUnder(h));
      for (const h of six) push(linesUnder(h.slice(0, 4)));
      const ex = new Set(items[i].exclude || []);
      const left = cands.filter(c => !ex.has(c.code)); if (left.length) cands.length = 0, cands.push(...left);
      out[i] = { stageA: { hs6: r.hs6, alt_hs6: r.alt_hs6, reason: r.reason, facts_needed: r.facts_needed || [], candidates: cands.map(c => ({ code: c.code, desc: c.desc, hs: c.hs, duty: c.duty, vat: c.vat })) } };
    }
  }
  return out;
}
// Stage B (one quick call): pick the 11-digit SVG line from the candidates.
async function classifyB(items) {
  const listB = items.map((it, n) => ({ n, description: it.description, origin: it.origin, unit: it.unit, hs6_reason: it.stageA.reason, facts_needed: it.stageA.facts_needed, known_facts: it.answers || undefined, candidates: it.stageA.candidates.filter(c => !(it.exclude || []).includes(c.code)) }));
  const b = { lines: await inChunks(listB, (part) => askJSON(CLASSIFY_B, [{ type: 'text', text: `Items:\n${JSON.stringify(part)}\n\nJSON: {"lines":[{"n":0,"code":"###########","reason":"one or two sentences","confidence":0.0,"alternative":"###########|null","alt_reason":"...","questions":["question for the broker if a deciding fact is unknown"]}]}` }], { maxTokens: 1500 })) };
  return items.map((it, n) => {
    const r = (b.lines || []).find(x => x.n === n) || {};
    if (line(r.code) && !(it.exclude || []).includes(r.code)) return { code: r.code, reason: `${it.stageA.reason || ''} ${r.reason || ''}`.trim(), confidence: r.confidence, alternative: line(r.alternative || '') && r.alternative !== r.code ? r.alternative : null, alt_reason: r.alt_reason, questions: r.questions || [], answers: it.answers || undefined, source: 'suggested' };
    const c0 = it.stageA.candidates.find(c => !(it.exclude || []).includes(c.code));
    return { code: c0 ? c0.code : null, reason: 'No SVG line chosen; first candidate shown. Broker to choose.', confidence: 0.2, alternative: null, questions: [], source: 'suggested' };
  });
}

// ------------------------------------------------------------------ 3. checks
// numbers as documents print them: "1,240.00", "US$ 486", "(20.00)" for a credit, "2 095,5" stays unread rather than guessed
const num = (v) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let t = String(v).trim(); const neg = /^\(.*\)$/.test(t) || /^-/.test(t.replace(/^[^\d\-(]+/, ''));
  t = t.replace(/[()]/g, '').replace(/^[A-Za-z$€£\s.:]*?(?=[\d\-])/, '').replace(/\s?[A-Za-z$€£]+\.?$/, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) || /^-?\d+(\.\d+)?$/.test(t)) { const n = Number(t.replace(/,/g, '')); return Number.isFinite(n) ? (neg && n > 0 ? -n : n) : null; }
  return null;
};
// Names match if one contains the other once spacing and punctuation are ignored (documents add addresses after the name).
const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const GENERIC = new Set(['seed', 'plant', 'live', 'fresh', 'frozen', 'other', 'good', 'product', 'assorted', 'mixed', 'item', 'various', 'general', 'material', 'sterile', 'base', 'based']);
const PACK = /(\d+(?:\.\d+)?)\s*(kgs?|kilos?|g|gm|grams?|lbs?|pounds?|oz)\b/i;
const packKg = (desc) => { const m = String(desc || '').match(PACK); if (!m) return null; const n = Number(m[1]), u = m[2].toLowerCase();
  return /^k/.test(u) ? n : /^(g|gm|gram)/.test(u) ? n / 1000 : /^(lb|pound)/.test(u) ? n * 0.45359 : n * 0.02835; };
const SUFFIX = [[/\blimited\b/g, 'ltd'], [/\bincorporated\b/g, 'inc'], [/\bcompany\b/g, 'co'], [/\bcorporation\b/g, 'corp'], [/&/g, 'and'], [/\bthe\b/g, '']];
const nameKey = (x) => { let t = String(x || '').toLowerCase().split(/[,\n]/)[0]; for (const [re, r] of SUFFIX) t = t.replace(re, r); return norm(t); };
const nameMatch = (a, b) => { const x = nameKey(a), y = nameKey(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };
const same = (a, b) => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '') === String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Location of goods codes (box 30): Customs doesn't publish them, so Green Lane learns them from the waybills and manifests it reads.
// Seeds: KTNCPA and TSHED (Customs' sample manifests), AIACS (a UAT entry). A new code is confirmed once by the broker, then remembered.
// From Customs' location list (via a broker, Dec 2026) and real entries.
const LOCATION_NAMES = { TSHED: 'Transit shed, Kingstown', UISAP: 'Union Island airport shed', ACGQN1: 'Queens1 goods at air cargo', AIACS: 'Argyle air cargo shed', AIACS1: 'Argyle air cargo shed (1)',
  AIPSBG: 'Argyle passenger baggage', BAGRM: 'Baggage room, Kingstown', BEQPE: 'Bequia, Port Elizabeth shed', BEQPF: 'Bequia, Paget Farm', BEQTK: 'Bequia bay tankers', BLATS: 'Blue Lagoon transit shed',
  CANAP: 'Canouan airport', CANGB: 'Canouan transit shed, Grand Bay', CANOU: 'Canouan transit shed', CANTK: 'Canouan bay tankers', KTNCPA: 'Kingstown / Campden Park port' };
const SEED_LOCATIONS = Object.keys(LOCATION_NAMES);
// A shed code, or its name as printed on an ASYCUDA waybill ("ARGYLE AIR CARGO SHED" -> AIACS)
const locCode = (c) => { const up = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); if (up.length <= 7) return up;
  const words = String(c).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); const hit = Object.entries(LOCATION_NAMES).find(([, n]) => n.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === words); return hit ? hit[0] : up; };
const knownLocations = (d) => new Set([...SEED_LOCATIONS, ...(d.knownLocations || []).map(locCode)]);
// the location code this entry confirms (the broker acknowledged it), if it's new
function locationToLearn(d) { const lc = locCode((d.manifest || {}).location_code); return lc && (d.acks || {})['loc-' + lc] && !knownLocations(d).has(lc) ? lc : null; }
// Containers and litres on an invoice line, for the bottle levy and per-litre excise. Broker figures win (line.containers, line.litres).
const VOL = { ml: 0.001, cl: 0.01, l: 1, lt: 1, ltr: 1, litre: 1, liter: 1, litres: 1, liters: 1, oz: 0.0295735, floz: 0.0295735 };
const SINGLE_UNIT = /^(btl|bottle|bottles|can|cans|ea|each|pc|pcs|piece|unit|units|nmb)$/i;
const CASE_UNIT = /^(cs|case|cases|ctn|carton|cartons|box|boxes|pk|pack|packs|tray|trays|crate|crates)$/i;
function packInfo(l) {
  const q = num(l.quantity), out = { containers: num(l.containers), litres: num(l.litres) };
  const txt = String(l.description || '').toLowerCase().replace(/fl\.?\s*oz/g, 'floz');
  const m = txt.match(/(\d+)\s*(?:x|×|\/|\*)\s*(\d+(?:\.\d+)?)\s*(ml|cl|ltr|litres?|liters?|lt|l|floz|oz)\b/) || txt.match(/(\d+(?:\.\d+)?)\s*(ml|cl|ltr|litres?|liters?|lt|l|floz|oz)\b\s*(?:x|×|\*)\s*(\d+)/);
  let per = null, each = null;
  if (m && /^\d+$/.test(m[1]) && m[3] && VOL[m[3]]) { per = Number(m[1]); each = Number(m[2]) * VOL[m[3]]; }
  else if (m && m[2] && VOL[m[2]]) { per = Number(m[3]); each = Number(m[1]) * VOL[m[2]]; }
  else { const v = txt.match(/(\d+(?:\.\d+)?)\s*(ml|cl|ltr|litres?|liters?|lt|l|floz|oz)\b/); if (v && VOL[v[2]]) each = Number(v[1]) * VOL[v[2]]; const k = txt.match(/(?:(\d+)\s*(?:pk|pack|ct|count)\b|case of (\d+)|(\d+)\s*per case)/); if (k) per = Number(k[1] || k[2] || k[3]); }
  const unit = String(l.unit || '').trim();
  if (out.containers === null && q !== null) {
    if (SINGLE_UNIT.test(unit)) out.containers = q;
    else if (per) out.containers = q * per;
    else if (!CASE_UNIT.test(unit) && each) out.containers = q;
  }
  if (out.litres === null && out.containers !== null && each) out.litres = Math.round(out.containers * each * 100) / 100;
  return out;
}
function checks(d) {
  // Every amber check can be dealt with: a figure to enter (fix), a line to look at (go), or "Noted" (ack).
  // A noted check turns green and says so; a stop can only be noted where opt.ack says how (e.g. original presented at Customs).
  const out = [], acks = d.acks || {};
  const add = (level, msg, opt = {}) => {
    const id = opt.id || 'k' + [...msg].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
    const canAck = level === 'check' || (level === 'stop' && opt.ack);
    if (canAck && acks[id]) return out.push({ level: 'ok', msg: `${opt.ack ? opt.ack + ': ' : 'Noted by broker: '}${msg}`, id, undo: true });
    out.push({ level, msg, id, fix: opt.fix, go: opt.go, ack: canAck ? (opt.ack || 'Noted') : undefined, ...(opt.about ? { about: opt.about } : {}) });
  };
  const inv = d.invoice || {}, t = d.transport || {}, lines = inv.lines || [];
  if (!lines.length) add('stop', 'No invoice lines');
  lines.forEach((l, i) => {
    const q = num(l.quantity), p = num(l.unit_price), a = num(l.amount);
    if (q !== null && p !== null && a !== null && Math.abs(r2(q * p) - a) > 0.01) add('stop', `Line ${i + 1}: ${q} × ${p} = ${r2(q * p)}, invoice says ${a}`);
    if (a === null) add('stop', `Line ${i + 1}: no amount`);
  });
  const sub = r2(lines.reduce((s, l) => s + (num(l.amount) || 0), 0));
  if (num(inv.subtotal) !== null && Math.abs(sub - num(inv.subtotal)) > 0.01) add('stop', `Lines add to ${sub.toFixed(2)}, invoice subtotal says ${num(inv.subtotal).toFixed(2)}`);
  const ch = inv.charges || {};
  const chSum = ['external_freight', 'internal_freight', 'insurance', 'other'].reduce((s, k) => s + (num(ch[k]) || 0), 0) - Math.abs(num(ch.discount) || 0);
  if (num(inv.total) !== null && Math.abs(r2(sub + chSum) - num(inv.total)) > 0.01) add('check', `Subtotal + charges = ${r2(sub + chSum).toFixed(2)}, invoice total says ${num(inv.total).toFixed(2)}`);
  // price basis
  const termU = String(inv.incoterm || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!termU) add('check', 'No trade terms (Incoterm) on the invoice: confirm whether prices include freight and insurance', { fix: { path: 'invoice.incoterm', label: 'Terms, e.g. FOB or CIF', text: true } });
  else if (['DAP', 'DPU', 'DDP', 'DAT', 'DDU'].includes(termU)) add('check', `Trade terms ${termU}: the price includes delivery in St Vincent. Duty is on the value up to arrival (CIF), so costs after arrival come off only if the invoice shows them separately — confirm the value`, { ack: 'Value confirmed' });
  // exchange rate sanity (EC$ is pegged at 2.7 to the US dollar)
  const R = num(d.exchangeRate), cur = String(inv.currency || '').toUpperCase();
  if (R) {
    if (cur === 'XCD' && R !== 1) add('stop', 'Invoice is in EC$: the exchange rate must be 1', { fix: { path: 'exchangeRate', label: 'Rate (1 for EC$)' } });
    else if (cur === 'USD' && (R < 2.69 || R > 2.73)) add('check', `US$ rate ${R} is unusual (EC$ is pegged at about 2.70; Customs uses ${'2.7169'}–2.7170)`, { fix: { path: 'exchangeRate', label: 'Rate to EC$' } });
    else if (cur && cur !== 'USD' && cur !== 'XCD' && R >= 2.69 && R <= 2.73) add('check', `Invoice is in ${cur} but the rate ${R} looks like the US$ rate — use Customs' ${cur} rate`, { fix: { path: 'exchangeRate', label: `${cur} rate to EC$` } });
  }
  // a rate filled in from the last one this company used: fine while it's recent, worth a look once it's a couple of weeks old
  for (const [c, m] of Object.entries(d.rateFrom || {})) {
    const days = Math.floor((Date.now() - Date.parse(m.at)) / 864e5), now = c === cur ? num(d.exchangeRate) : num((d.rates || {})[c]);
    if (now !== num(m.rate)) continue;   // the broker has changed it since
    if (m.source === 'customs') { add('ok', `${c} rate ${m.rate}: Customs' rate from Green Lane's table${m.from ? ` (from ${m.from})` : ''}`); continue; }
    if (days >= 14) add('check', `${c} rate ${m.rate} is the one last used, on ${String(m.at).slice(0, 10)} (${days} days ago). Check it against Customs' current ${c} rate`, { id: 'rate' + c, fix: { path: c === cur ? 'exchangeRate' : 'rates.' + c, label: c + ' rate to EC$', value: m.rate }, ack: 'Rate is current' });
    else add('ok', `${c} rate ${m.rate} filled in from the last ${c} entry (${days === 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'})`);
  }
  // invoice date
  const today = new Date().toISOString().slice(0, 10);
  if (inv.date && inv.date > today) add('check', `Invoice dated ${inv.date}, which is in the future`, { fix: { path: 'invoice.date', label: 'Invoice date (YYYY-MM-DD)', text: true } });
  // discounts: a negative line or a discount charge is deducted from the value
  if (d._negLines) add('check', `The invoice has a discount or credit line (${d._negLines.toFixed(2)}): it is taken off the value as a deduction, not entered as an item. Customs accepts a discount only if it is genuine and shown on the invoice`, { ack: 'Discount is on the invoice' });
  // without the waybill, three stops below are usually only waiting for it
  const noBill = !t.number && !(d.manifest || {}).bol_reference;
  if (!t.number) add('check', noBill ? 'No air waybill or bill of lading read yet. Add the waybill (photo, PDF or ASYCUDA file) and Green Lane fills the freight, place of loading, packages and consignee code from it' : 'No air waybill or bill of lading read');
  else {
    if (t.invoice_ref && inv.number && !same(t.invoice_ref, inv.number)) add('stop', `${t.kind === 'bl' ? 'B/L' : 'AWB'} quotes invoice ${t.invoice_ref}, not ${inv.number}`);
    if (t.consignee && inv.buyer && inv.buyer.name && !nameMatch(t.consignee, inv.buyer.name)) add('check', `Consignee differs: invoice "${inv.buyer.name}" / transport "${t.consignee}"`);
    const invPk = num(String(inv.packages || '').match(/\d+/)?.[0]);
    if (num(t.pieces) !== null && invPk !== null && num(t.pieces) !== invPk) add('check', `Packages: invoice ${invPk} / ${t.kind === 'bl' ? 'bill of lading' : 'waybill'} ${num(t.pieces)}`);
    if (num(t.gross_kg) !== null && num(inv.gross_kg) !== null && Math.abs(num(t.gross_kg) - num(inv.gross_kg)) > 1) add('check', `Gross weight: invoice ${inv.gross_kg} kg / transport ${t.gross_kg} kg`);
  }
  // manifest (ASYCUDA waybill or manifest XML) against the carrier's document and the invoice
  const mf = d.manifest || {};
  if (mf.bol_reference || mf.manifest_ref) {
    const key = x => String(x || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (t.number && mf.bol_reference && key(t.number) !== key(mf.bol_reference) && !key(t.number).endsWith(key(mf.bol_reference)) && !key(mf.bol_reference).endsWith(key(t.number)))
      add('stop', `Manifest waybill ${mf.bol_reference} is not the ${t.kind === 'bl' ? 'bill of lading' : 'air waybill'} ${t.number}`, { fix: { path: 'manifest.bol_reference', label: 'Waybill/B-L number on the manifest', text: true } });
    else if (mf.bol_reference) add('ok', `Manifest waybill ${mf.bol_reference}${mf.master_bol ? ' (house waybill under master ' + mf.master_bol + ')' : ''}${mf.manifest_ref ? ' on manifest ' + mf.manifest_ref : ''} matches`);
    if (!mf.manifest_ref) add('check', 'Manifest reference (year and number, e.g. 2026 38) not read — needed for the entry', { fix: { path: 'manifest.manifest_ref', label: 'Manifest reference, e.g. 2026 38', text: true } });
    const mp = num(mf.packages), tp = num(t.pieces);
    if (mp !== null && tp !== null && mp !== tp) add('stop', `Packages: manifest ${mp} / ${t.kind === 'bl' ? 'bill of lading' : 'air waybill'} ${tp} — the entry must declare what is manifested`, { fix: { path: 'transport.pieces', label: 'Packages to declare', text: false } });
    else if (mp !== null) add('ok', `Packages match the manifest (${mp})`);
    const mg = num(mf.gross_kg), tg = num(t.gross_kg);
    if (mg !== null && tg !== null && Math.abs(mg - tg) > Math.max(1, mg * 0.01)) add('check', `Gross weight: manifest ${mg} kg / ${t.kind === 'bl' ? 'bill of lading' : 'air waybill'} ${tg} kg`, { ack: 'Use the manifest weight' });
    if (mf.consignee && inv.buyer && inv.buyer.name && !nameMatch(mf.consignee, inv.buyer.name)) add('check', `Consignee on the manifest "${mf.consignee}" / invoice "${inv.buyer.name}"`, { ack: 'Same importer' });
    if (mf.package_code && t.packaging && pkgCode(t.packaging) !== String(mf.package_code).toUpperCase()) add('check', `Package kind: manifest ${String(mf.package_code).toUpperCase()} / document "${t.packaging}" (${pkgCode(t.packaging)}) — the entry uses the manifest's`);
    if (mf.package_code && codes().packages && !codes().packages[String(mf.package_code).toUpperCase()]) add('check', `Manifest package code ${mf.package_code} isn't a UN/ECE Rec 21 code — check it`);
    const nat = String(mf.bol_nature || '').match(/\d{2}/)?.[0] || (/import/i.test(mf.bol_nature) ? '23' : /export/i.test(mf.bol_nature) ? '22' : /transit/i.test(mf.bol_nature) ? '24' : /tranship/i.test(mf.bol_nature) ? '28' : '');
    if (nat && nat !== '23') add('stop', `The manifest marks this waybill as ${({ 22: 'export', 24: 'transit', 28: 'transhipment' })[nat] || 'nature ' + nat}, not an import (23) — it can't be entered for home use until the carrier amends the manifest`, { fix: { path: 'manifest.bol_nature', label: 'Nature as now manifested (23 = import)', text: true }, go: 'docs' });
    if (!mf.location_code) add('check', 'Location of goods (box 30) not on the manifest read — enter the shed code', { fix: { path: 'manifest.location_code', label: 'Location code, e.g. AIACS', text: true } });
    else { const lc = locCode(mf.location_code); if (!knownLocations(d).has(lc)) add('check', `New location code ${lc}: Green Lane hasn't seen it on a waybill before — check it's the right shed or bond (box 30). Once confirmed it's remembered`, { id: 'loc-' + lc, ack: 'Code is right — remember it', fix: { path: 'manifest.location_code', label: 'Location code', text: true, value: lc } }); else if ((d.acks || {})['loc-' + lc]) add('ok', `Location code ${lc} confirmed and remembered`); }
  } else if (t.number) add('check', 'No ASYCUDA waybill or manifest read: the manifest reference, location of goods and package code come from it', { go: 'docs', ack: 'Enter them in ASYCUDA' });
  if (d._parts) {
    if (d._parts.currencies.length > 1) add('stop', `The invoices on this waybill are in different currencies (${d._parts.currencies.join(', ')}) — an entry has one invoice currency. Convert one invoice, or make separate entries`, { go: 'docs' });
    // a page with no invoice number or supplier that was dropped on its own and not joined to its invoice
    ((d.invoice || {}).parts || []).forEach((p, k) => { if (!String(p.number || '').trim() && !((p.seller || {}).name)) add('check', `Invoice ${k + 1} on this waybill has no invoice number or supplier: it is probably another page of one of the other invoices. Check its lines belong to this customer`, { id: 'loosepart' + k, go: 'docs', ack: 'Its lines belong on this entry' }); });
    add('ok', `${d._parts.info.length} invoices on this waybill: ` + d._parts.info.map(p => `${p.number} (${p.lines} line${p.lines === 1 ? '' : 's'}${p.extra ? `, its own charges ${p.extra.toFixed(2)} kept on its goods` : ''})`).join('; ') + '. Waybill freight and insurance are shared over all items by value');
  }
  // Does the invoice belong to this shipment? The goods belong to the account holder on the waybill, not to whoever paid,
  // so a different name on the invoice is normal (a relative, an online account) and is only noted. It stops only when the
  // invoice points to another shipment: another waybill's number or customer code is on it, it's made out to another
  // customer on the same manifest, or the same invoice is already on another entry.
  { const who = String((d.manifest || {}).consignee || t.consignee || '').trim(), K = v => String(v ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const parts = (inv.parts || []).length > 1 ? inv.parts : [{ ...inv, buyer: inv.invoice_buyer && inv.invoice_buyer.name ? inv.invoice_buyer : inv.buyer }];
    const bol = String((d.manifest || {}).bol_reference || t.number || ''), code = K(consigneeCodeOf(d)), others = (d._others || []).filter(o => K(o.bol) !== K(bol));
    const acctHit = (a, refs) => { const k = K(a), dg = k.replace(/\D/g, ''); return k.length >= 3 && (refs.includes(k) || (dg.length >= 4 && dg !== k && refs.includes(dg))); };
    const myAcct = String((d.manifest || {}).account || '');
    parts.forEach((p, k) => {
      const b = p.buyer || {}, label = parts.length > 1 ? `Invoice ${p.number || k + 1}` : `The invoice${p.number ? ' ' + p.number : ''}`;
      const refs = [b.account, b.address, (p.ship_to || {}).name, (p.ship_to || {}).address, ...(p.references || []), p.number, (inv.ship_to || {}).name, (inv.ship_to || {}).address].filter(Boolean).flatMap(v => String(v).split(/[\s,;/]+/)).map(K).filter(x => x.length >= 4);
      const mine = (K(bol).length >= 4 && refs.includes(K(bol))) || (code.length >= 4 && refs.includes(code)) || (myAcct && acctHit(myAcct, refs));
      const about = { invoice: p.number || null, buyer: b.name || null, customer: who || null, waybill: bol || null, n: k + 1, of: parts.length };
      const stopFor = (why, key) => add('stop', `${label} ${why}. Check it belongs to this shipment before going on`, { id: 'invwho-' + K(p.number).slice(0, 20) + '-' + K(b.name).slice(0, 20) + '-' + K(bol || who).slice(0, 20) + '-' + key, ack: 'It belongs to this shipment', go: 'docs', about });
      // 1. the same invoice is already on another entry
      const dupe = p.number && K(p.number).length >= 3 && (d._dupes || []).find(x => String(x.invoice || '').split(' / ').some(n => K(n) === K(p.number)));
      if (dupe) return stopFor(`is already on the entry for ${dupe.importer || 'another customer'}${dupe.waybill ? ` (waybill ${dupe.waybill})` : ''}`, 'dup');
      if (mine) return;
      // 2. another waybill on this manifest: its number or customer code on the invoice, or made out to that customer
      const byRef = others.find(o => (K(o.bol).length >= 4 && refs.includes(K(o.bol))) || (K(o.code).length >= 4 && refs.includes(K(o.code))) || (o.account && acctHit(o.account, refs)));
      if (byRef) return stopFor(`shows ${refs.includes(K(byRef.bol)) ? 'waybill ' + byRef.bol : byRef.account && acctHit(byRef.account, refs) ? 'account ' + byRef.account + ' of ' + (byRef.consignee || byRef.bol) : 'the customer code of ' + (byRef.consignee || byRef.bol)}, which is ${byRef.consignee ? byRef.consignee + "'s" : 'another'} waybill on this manifest${who ? `, not ${who}'s` : ''}`, 'ref');
      if (b.name) {
        const here = who ? MATCH.nameScore(b.name, who) : 0;
        const there = others.map(o => ({ o, sc: o.consignee ? MATCH.nameScore(b.name, o.consignee) : 0 })).sort((x, y) => y.sc - x.sc)[0];
        if (there && there.sc >= 0.8 && here < 0.6) return stopFor(`is made out to "${b.name}", who has waybill ${there.o.bol} on this manifest${who ? `; this waybill is ${who}'s` : ''}`, 'name');
        // 3. just a different name: normal, the goods go to the account holder
        if (who && here < 0.6) add('ok', `${label} is made out to ${b.name}; the goods are entered for the account holder, ${who}${code ? ` (${code})` : ''}`);
      }
    });
  }
  // fields ASYCUDA refuses to store without (seen on a test load, Dec 2026)
  { const m = meansOfTransport(d), air = t.kind !== 'bl';
    if (!m.identity) add('stop', `Box 21: the ${air ? 'airline' : 'vessel'} is missing — ASYCUDA needs the means of transport at arrival`, { fix: { path: 'transport.identity', label: air ? 'Airline, e.g. CARIBBEAN AIRLINES' : 'Vessel name, e.g. ADMIRAL BAY 3', text: true } });
    if (!m.nationality) add('stop', `Box 21: nationality of the ${air ? 'aircraft' : 'vessel'}${m.identity ? ' ' + m.identity : ''} is missing — ASYCUDA needs it`, { fix: { path: 'transport.nationality', label: 'Nationality, 2 letters (e.g. VC, US, TT)', text: true } });
    if (!lastProvenance(d)) add('stop', 'Country of last provenance is missing: the country the goods were shipped from', { fix: { path: 'invoice.seller.country', label: 'Country shipped from, 2 letters (e.g. US)', text: true } }); }
  if (!consigneeCodeOf(d)) add('stop', 'Consignee code (box 8) is missing — ASYCUDA won\'t accept the entry without the importer\'s code (TIN)' + (!t.number && !(d.manifest || {}).consignee_code ? '. It\'s printed on the ASYCUDA waybill, if you have it' : ''), { fix: { path: 'consigneeCode', label: 'Consignee code, e.g. G0001131', text: true } });
  { const lp = loadingPlace(d);
    if (!lp) add('stop', `Place of loading (box 27) not found${t.from ? ` for "${t.from}"` : ''}${!t.number ? ' (it comes from the waybill)' : ''} — ASYCUDA requires the port or airport code the goods left from`, { fix: { path: 'manifest.departure_code', label: 'Place of loading code, e.g. USMIA, TTPOS', text: true } });
    else if (!lp.known) add('check', `Place of loading ${lp.code} isn't a UN/LOCODE Green Lane knows — check it`, { id: 'loadplace', fix: { path: 'manifest.departure_code', label: 'Place of loading code', text: true, value: lp.code }, ack: 'Code is right' });
    else add('ok', `Place of loading ${lp.code} (${lp.name})${lp.from !== 'entered' ? ` from "${lp.from}"` : ''}`); }
  // costs by Incoterm
  const term = String(inv.incoterm || '').toUpperCase();
  const costs = { externalFreight: num(ch.external_freight) || 0, internalFreight: num(ch.internal_freight) || 0, insurance: num(ch.insurance) || 0, otherCost: num(ch.other) || 0, deduction: Math.abs(num(ch.discount) || 0) };
  // Each cost keeps the currency it was charged in, as ASYCUDA records it (real SVG entries: freight in US$ at 2.717 on a
  // TT$ invoice, the 1% insurance in EC$). Costs on the invoice are in the invoice currency unless the broker says otherwise.
  const invCur = String(inv.currency || '').toUpperCase(), invRate = num(d.exchangeRate) || 0, CC = d.costCurrency || {};
  const rateOf = (c) => !c || c === invCur ? invRate : c === 'XCD' ? 1 : (num((d.rates || {})[c]) || (c === 'USD' ? 2.717 : 0));
  const CK = { externalFreight: 'external_freight', internalFreight: 'internal_freight', insurance: 'insurance', otherCost: 'other', deduction: 'discount' };
  costs.currency = {}; costs.rate = {};
  const setCur = (k, c) => { c = String(c || invCur).toUpperCase().slice(0, 3); costs.currency[k] = c; costs.rate[k] = rateOf(c); };
  for (const k of Object.keys(CK)) setCur(k, CC[CK[k]]);
  // No terms on the invoice (online shops, most small suppliers): the price is the goods' price where they were bought, so freight to
  // St Vincent still has to be declared, as for FOB, until the broker says the price already includes it (CIF, CFR...)
  if (['EXW', 'FCA', 'FOB', 'FAS'].includes(term) || !term) {
    if (!costs.externalFreight && num(t.freight)) {
      costs.externalFreight = num(t.freight);
      // the waybill's freight is in the waybill's currency (often US$), not the invoice's
      const mf = d.manifest || {}, wc = String(t.freight_currency || (num(mf.freight) === num(t.freight) ? mf.freight_currency : '') || '').toUpperCase();
      if (!CC.external_freight && /^[A-Z]{3}$/.test(wc)) setCur('externalFreight', wc);
      add('ok', `${term ? term + ': f' : 'F'}reight ${costs.currency.externalFreight !== invCur ? costs.currency.externalFreight + ' ' : ''}${num(t.freight).toFixed(2)} taken from the ${t.kind === 'bl' ? 'bill of lading' : 'air waybill'}`);
      // the waybill figure is often door-to-door: inland freight on the invoice may already be inside it
      if (costs.internalFreight) add('check', `The invoice shows inland freight ${costs.internalFreight.toFixed(2)} and the ${t.kind === 'bl' ? 'bill of lading' : 'air waybill'} shows freight ${num(t.freight).toFixed(2)}. If the waybill figure is door-to-door, the inland freight is already in it — enter 0 below; if they are separate charges, keep both`, { id: 'inlandTwice', fix: { path: 'invoice.charges.internal_freight', label: 'Inland freight to add (0 if inside the waybill freight)' }, ack: 'Separate charges — keep both' });
    }
    if (!costs.externalFreight) add('stop', `${term || 'No trade terms on the invoice, so the price is taken as at the shop'}: freight to St Vincent not found on any document${!t.number ? ' — add the waybill (photo, PDF or ASYCUDA file), or enter it' : ''}`, { fix: { path: 'transport.freight', label: `Freight to St Vincent (from the waybill${inv.currency ? ', ' + inv.currency : ''})` } });   // freight the broker types is the carrier's, not a charge on the invoice: it mustn't look like an invoice discount
  }
  if (!costs.insurance && num(t.insurance)) { costs.insurance = num(t.insurance); add('ok', `Insurance ${num(t.insurance).toFixed(2)} taken from the transport document`); }
  // 0 entered means none was paid: Customs then charges the 1% below
  if (d.overrides && num(d.overrides.insurance) > 0) { costs.insurance = num(d.overrides.insurance); add('ok', `Insurance set by broker: ${costs.insurance.toFixed(2)}`); }
  // No insurance declared: Customs charges 1% of the C&F value (cost of the goods to the port of shipment + freight to St Vincent).
  // Confirmed with a broker, Dec 2026; also the "Auto-Calculation" on Customs' online duty calculator.
  if (!costs.insurance && !['CIF', 'CIP'].includes(term)) {
    // Real SVG entries (Dec 2026) show the base takes in every cost on the entry (freight, inland freight, other costs),
    // and the 1% is cut down to the cent, not rounded: 2,423.83 -> 24.23, 9,409.50 -> 94.09.
    const cfInv = r2(sub - Math.abs(num(ch.discount) || 0) + ['internalFreight', 'externalFreight', 'otherCost'].reduce((s, k) => s + (costs[k] || 0) * (invRate && costs.rate[k] ? costs.rate[k] / invRate : 1), 0));
    // ASYCUDA records this insurance in EC$ (rate 1): 1% of the C&F value in EC$, cut down to the cent
    const cf = invRate ? r2(cfInv * invRate) : cfInv;
    costs.insurance = Math.floor(cf + 1e-9) / 100;
    if (invRate) setCur('insurance', 'XCD');
    add('ok', `Insurance ${invRate ? 'EC$' : ''}${costs.insurance.toFixed(2)}: 1% of the C&F value (${invRate ? 'EC$' : ''}${cf.toFixed(2)}), worked out the way brokers do. If insurance was actually paid, enter that figure instead`, { id: 'insurance', fix: { path: 'overrides.insurance', label: 'Insurance paid (invoice currency)' } });
  }
  if (!d.exchangeRate) add('stop', `Exchange rate for ${inv.currency || 'the invoice currency'} not set`, { fix: { path: 'exchangeRate', label: 'Rate to EC$' } });
  // currency codes: ISO 4217, as ASYCUDA uses them; a code that isn't one is stopped (with the nearest real ones)
  const curCodes = (() => { try { return dataFile('currencies.json').codes || {}; } catch (e) { return {}; } })();
  const near = (c) => Object.keys(curCodes).filter(k => [...k].filter((ch, j) => ch !== c[j]).length === 1).slice(0, 3);
  if (Object.keys(curCodes).length) {
    if (invCur && !curCodes[invCur]) add('stop', `${invCur} isn't a currency code${near(invCur).length ? `. Did you mean ${near(invCur).map(x => `${x} (${curCodes[x].name})`).join(' or ')}?` : ''}`, { fix: { path: 'invoice.currency', label: 'Currency code, e.g. USD, TTD', text: true } });
    for (const k of Object.keys(CK)) { const c = costs.currency[k]; if ((costs[k] || 0) > 0 && c && c !== invCur && !curCodes[c]) add('stop', `${c} (the currency given for ${k === 'externalFreight' ? 'freight' : k}) isn't a currency code${near(c).length ? `. Did you mean ${near(c).join(' or ')}?` : ''}`, { fix: { path: 'costCurrency.' + CK[k], label: 'Currency code', text: true } }); }
  }
  // a bare "$" on the invoice could be US, Canadian, TT, Barbados or EC dollars: worth a look unless the seller is in the US
  const printed = String(inv.currency_printed || '').trim(), sc = String((inv.seller || {}).country || '').toUpperCase();
  if (/^\$$/.test(printed) && !['US', 'PR', 'VI'].includes(sc)) add('check', `The invoice shows only "$"${sc ? ` and the seller is in ${sc}` : ''}: Green Lane read it as ${invCur || 'US$'}. A "$" can be US, Canadian, TT, Barbados or EC dollars — confirm the currency`, { id: 'dollar', fix: { path: 'invoice.currency', label: 'Currency code, e.g. TTD', text: true, value: invCur }, ack: `It is ${invCur || 'USD'}` });
  // a cost in another currency needs that currency's rate
  for (const k of Object.keys(CK)) if ((costs[k] || 0) > 0 && costs.currency[k] !== invCur && !costs.rate[k]) add('stop', `${{ externalFreight: 'Freight', internalFreight: 'Inland freight', insurance: 'Insurance', otherCost: 'Other costs', deduction: 'The discount' }[k]} is in ${costs.currency[k]}: enter the ${costs.currency[k]} rate to EC$`, { fix: { path: 'rates.' + costs.currency[k], label: costs.currency[k] + ' rate to EC$' } });
  // the same costs in the invoice currency, for the worksheet and savings
  costs.inInvoice = Object.fromEntries(Object.keys(CK).map(k => [k, r2(invRate && costs.rate[k] ? (costs[k] || 0) * costs.rate[k] / invRate : (costs[k] || 0))]));
  // permits
  for (const p of d.permits || []) {
    const name = `${p.type || 'Permit'} ${p.number || ''}`.trim();
    if (p.importer && inv.buyer && inv.buyer.name && !nameMatch(p.importer, inv.buyer.name)) add('check', `${name}: importer "${p.importer}" vs consignee "${inv.buyer.name}"`);
    else if (p.importer) add('ok', `${name} names the importer`);
    if (p.invoice_ref && inv.number) nameMatch(p.invoice_ref, inv.number) ? add('ok', `${name} quotes this invoice`) : add('check', `${name} quotes invoice ${p.invoice_ref}, not ${inv.number}`);
    if (p.expires && inv.date && inv.date > p.expires) add('stop', `${name} expired ${p.expires}`, { go: 'docs', ack: 'Renewed or extended permit attached' });
    else if (p.issued && p.expires && inv.date && inv.date >= p.issued) add('ok', `${name} valid ${p.issued} to ${p.expires}`);
    if (p.issued && inv.date && inv.date < p.issued) add('check', `Invoice dated before ${name} was issued`);
    // quantity limits: match the permit's goods to invoice lines by shared words, compare like units
    for (const g of p.goods || []) {
      const max = num(g.max); if (max === null) continue;
      // match on the specific words ("flower", "tomato") when the permit has any; generic ones ("seeds", "plants") only otherwise
      const words = (String(g.what || '').toLowerCase().match(/[a-z]{4,}/g) || []).map(w => w.replace(/s$/, ''));
      const specific = words.filter(w => !GENERIC.has(w));
      const inLine = (l, ws) => ws.some(w => String(l.description || '').toLowerCase().includes(w));
      let hits = specific.length ? lines.filter(l => inLine(l, specific)) : lines.filter(l => inLine(l, words));
      if (!hits.length && specific.length) hits = lines.filter(l => inLine(l, words));
      if (!hits.length) continue;
      const unit = String(g.unit || '').toLowerCase();
      // weight: the line's net kg, else quantity × the pack size written in the description ("100 g pack", "5 kg bag", "2 lb")
      const lineKg = l => num(l.net_kg) ?? (packKg(l.description) !== null && num(l.quantity) !== null ? r2(packKg(l.description) * num(l.quantity)) : null);
      const qty = /kg|kilo/.test(unit) ? r2(hits.reduce((a, l) => a + (lineKg(l) || 0), 0)) : hits.reduce((a, l) => a + (num(l.quantity) || 0), 0);
      const how = /kg|kilo/.test(unit) && hits.some(l => num(l.net_kg) === null && lineKg(l) !== null) ? ' (worked out from ' + hits.filter(l => num(l.net_kg) === null && lineKg(l) !== null).map(l => `${num(l.quantity)} × ${String(l.description).match(PACK)[0].trim()}`).join(', ') + ')' : '';
      const qk = 'pq_' + norm(name + g.what).slice(0, 40), given = num((d.permitQty || {})[qk]);
      if (/kg|kilo/.test(unit) && !hits.some(l => lineKg(l)) && given === null) { add('check', `${name}: allows ${max} ${g.unit} of ${g.what} — weight not on the invoice${(() => { const v = hits.map(l => String(l.description).match(/\d+(?:\.\d+)?\s*(qt|quarts?|l|litres?|liters?|gal|gallons?|cu\.? ?ft)\b/i)).find(Boolean); return v ? ` (${v[0].trim()} is a volume, not a weight)` : ''; })()}`, { id: qk, fix: { path: 'permitQty.' + qk, label: 'kg in this shipment (from the waybill or packing list)' } }); continue; }
      if (given !== null) { given <= max ? add('ok', `${name}: ${g.what} — ${given} of ${max} ${g.unit} allowed (weight entered by broker)`) : add('stop', `${name}: ${g.what} — ${given} ${g.unit} exceeds the ${max} allowed`, { fix: { path: 'permitQty.' + qk, label: 'kg in this shipment' }, go: 'docs', ack: 'Amended permit attached' }); continue; }
      qty <= max ? add('ok', `${name}: ${g.what} — ${qty} of ${max} ${g.unit} allowed${how}`) : add('stop', `${name}: ${g.what} — ${qty} exceeds the ${max} ${g.unit} allowed${how}`, { go: 'docs', ack: 'Amended permit attached', ...(/kg|kilo/.test(unit) ? { fix: { path: 'permitQty.' + qk, label: 'Actual kg in this shipment' } } : {}) });
    }
    const haveCert = (d.documents || []).some(doc => /certificate/i.test(`${doc.type} ${doc.title}`));
    for (const r of [...(p.requires_documents || []), ...((p.requires || []).filter(x => /certificate|licen[cs]e|permit|declaration/i.test(x)))]) if (r) haveCert ? add('ok', `${name}: required document supplied (${r})`) : add('stop', `${name} requires a document that wasn't uploaded: ${r}`, { go: 'docs', ack: 'Original will be presented to Customs' });
    for (const c of [...(p.conditions || []), ...((p.requires || []).filter(x => !/certificate|licen[cs]e|permit|declaration/i.test(x)))]) if (c) add('check', `${name} condition: ${c}`, { ack: 'Importer told' });
  }
  // restricted goods without a permit (plants, seeds, animals, meat, fish, firearms, medicines)
  const restricted = [[/^0[1-4]|^0602|^0601|^1209|^0[6-8]/, 'plant/animal/food import permit'], [/^30/, 'pharmacy/medicine import approval'], [/^93/, 'firearms licence']];
  (d.items || []).forEach((it, i) => {
    for (const [re, what] of restricted) if (re.test(it.code || '') && !(d.permits || []).length) add('stop', `Line ${i + 1} (${it.code}): may need a ${what} — none attached`, { go: 'docs', ack: 'Not needed for these goods' });
    if (it.code && tariff()[it.code] && tariff()[it.code].vat == null) add('check', `Line ${i + 1}: the tariff gives no VAT rate for ${it.code}; 16% is used — confirm`, { go: 'line' + i });
    const T = it.code && line(it.code), l = ((d.invoice || {}).lines || [])[i] || {};
    if (T && T.online && T.online.was && !T.fromAsycuda) add('ok', `Line ${i + 1}: Customs' online tariff gives ${it.code} ${[['import_duty', 'duty'], ['excise', 'excise'], ['vat', 'VAT']].filter(([k]) => k in T.online.was).map(([k, n]) => `${(tariff()[it.code] || {})[k] ?? 0}% ${n}`).join(' and ')}; the published tariff PDF says ${[['import_duty', 'duty'], ['excise', 'excise'], ['vat', 'VAT']].filter(([k]) => k in T.online.was).map(([k, n]) => `${T.online.was[k] ?? 'nothing'}${T.online.was[k] == null ? '' : '%'} ${n}`).join(' and ')}. Green Lane uses the online tariff`);
    if (T && T.pdfDuty !== undefined) add('ok', `Line ${i + 1}: ASYCUDA charges ${T.duty}% duty${T.vat !== T.pdfVat ? ` and ${T.vat}% VAT` : ''} on ${it.code} (seen on a real entry); the published tariff says ${T.pdfDuty}%${T.vat !== T.pdfVat ? ` and ${T.pdfVat}% VAT` : ''}. Green Lane uses ASYCUDA's, which is what Customs charges`);
    if (T && (T.exciseKind === 'per' || T.dbl)) {
      const p = packInfo(l);
      if (T.exciseKind === 'per' && T.exciseUnit === 'LTR' && p.litres === null) add('stop', `Line ${i + 1}: excise on ${it.code} is EC$${T.excise} a litre — enter the total litres (e.g. 48 × 330 ml = 15.84)`, { fix: { path: `invoice.lines.${i}.litres`, label: 'Total litres' }, go: 'line' + i });
      else if (T.exciseKind === 'per' && T.exciseUnit === 'LTR') add('ok', `Line ${i + 1}: excise ${T.excise}/litre on ${p.litres} litres`);
      if (T.dbl && p.containers === null) add('stop', `Line ${i + 1}: bottle deposit levy (EC$${T.dbl} a bottle or can) — enter the number of bottles or cans`, { fix: { path: `invoice.lines.${i}.containers`, label: 'Bottles or cans' }, go: 'line' + i });
      else if (T.dbl) add('ok', `Line ${i + 1}: bottle deposit levy on ${p.containers} bottles or cans`);
    }
    for (const u of (T && T.units) || []) if (MEASURED[u] && measure(l, u) === null) add('check', `Line ${i + 1}: ${it.code} is declared in ${MEASURED[u].name} as well — enter them from the invoice; if the supplier didn't show them, an estimate is what brokers use`, { fix: { path: `invoice.lines.${i}.${MEASURED[u].field}`, label: MEASURED[u].label }, go: 'line' + i, ack: 'Leave it for ASYCUDA' });
    if (T && T.exciseKind === 'per' && T.exciseUnit !== 'LTR') add('check', `Line ${i + 1}: excise on ${it.code} is a specific rate (${T.excise} per unit) — not in the estimate; ASYCUDA adds it from the quantity`, { go: 'line' + i, ack: 'Noted' });
    if (TV_LICENCE[it.code]) { const n = num(l.quantity);
      if (!(n > 0)) add('stop', `Line ${i + 1}: colour televisions carry a EC$${TV_LICENCE[it.code]} TV licence for each set. Enter how many sets`, { fix: { path: `invoice.lines.${i}.quantity`, label: 'Number of TV sets' }, go: 'line' + i });
      else add('ok', `Line ${i + 1}: TV licence EC$${TV_LICENCE[it.code]} × ${n} set${n === 1 ? '' : 's'} = EC$${(TV_LICENCE[it.code] * n).toFixed(2)}`); }
    // motor vehicles: year of manufacture (the surcharge depends on it), the 12-year limit, and the size the tariff line implies
    const VH = VEH.vehicle(it.code);
    if (VH) {
      const year = num(l.year), age = VEH.ageOf(year, d.entryDate), fixY = { fix: { path: `invoice.lines.${i}.year`, label: 'Year of manufacture', value: year }, go: 'line' + i };
      if (year === null) add('stop', `Line ${i + 1}: ${it.code} is a motor vehicle. Enter its year of manufacture: the vehicle surcharge depends on its age`, fixY);
      else if (age < 0 || year < 1950) add('stop', `Line ${i + 1}: ${year} isn't a possible year of manufacture`, fixY);
      else if (age > VEH.maxAge()) add('stop', `Line ${i + 1}: a ${year} vehicle is ${age} years old. Motor vehicles over ${VEH.maxAge()} years old may not be imported into St Vincent`, fixY);
      else add('ok', `Line ${i + 1}: ${VH.label}, ${year} (${age} year${age === 1 ? '' : 's'} old): ${VH.duty}% duty, ${VH.excise || 0}% excise and the vehicle surcharge, as Customs' vehicle calculator works them out`);
      const cc = num(l.engine_cc);
      if (cc !== null && VH.cc && (cc < VH.cc[0] || cc > VH.cc[1])) add('stop', `Line ${i + 1}: a ${cc}cc engine doesn't fit ${it.code} (${VH.label}). Choose the line for its engine size`, { go: 'line' + i, ack: 'The tariff line is right' });
      if (VH.fuel && l.fuel && !new RegExp(VH.fuel.replace('-', '.?'), 'i').test(l.fuel)) add('check', `Line ${i + 1}: the invoice says ${l.fuel}, but ${it.code} is for ${VH.fuel} vehicles`, { go: 'line' + i, ack: 'The tariff line is right' });
      { const v = valuationOf(l), rate = num(d.exchangeRate), f2 = x => Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        if (v.status === 'approved') add('ok', `Line ${i + 1}: bill of sight${v.ref ? ' ' + v.ref : ''} approved at the value declared`);
        else if (v.status === 'revalued' && num(v.valueXCD) > 0) add('ok', `Line ${i + 1}: Customs revalued the vehicle at EC$${f2(v.valueXCD)} (invoice price EC$${f2((num(l.amount) || 0) * (rate || 0))}). The entry uses the approved value; freight and insurance stay as they were`);
        else if (v.status === 'revalued') add('stop', `Line ${i + 1}: enter the value Customs gave the vehicle (EC$, before freight and insurance)`, { go: 'line' + i, fix: { path: `invoice.lines.${i}.valuation.valueXCD`, label: 'Customs value of the vehicle, EC$' } });
        else add('check', `Line ${i + 1}: bill of sight ${v.status === 'waiting' ? 'is waiting for inspection' : 'not submitted yet'}. Print it from Vehicle details, submit it for inspection, then record Customs' answer there before lodging the entry`, { go: 'line' + i });
        if ((v.status === 'approved' || v.status === 'revalued') && !v.ref) add('check', `Line ${i + 1}: add the bill of sight reference, so it goes on the entry as an attached document (BL01)`, { go: 'line' + i, fix: { path: `invoice.lines.${i}.valuation.ref`, label: 'Bill of sight reference', text: true } }); }
      { const V = l.vehicle || {}, miss = [['chassis or VIN', V.chassis || V.vin], ['engine number', V.engineNo], ['make', V.make], ['model', V.model], ['colour', V.colour]].filter(x => !x[1]).map(x => x[0]);
        if (miss.length) add('check', `Line ${i + 1}: in ASYCUDA, add the vehicle's ${miss.join(', ')} on its vehicle page, and attach the valuation-approved bill of sight. ASYCUDA works out its own surcharge from them`, { id: 'veh' + i, ack: 'Will be entered' });
        else add('ok', `Line ${i + 1}: vehicle details go in the file (${[V.make, V.model, num(l.year)].filter(Boolean).join(' ')}, chassis ${V.chassis || V.vin}); attach the valuation-approved bill of sight in ASYCUDA`); }
    }
    // weight against the goods: a value per kg or weight per piece far from what such goods come to suggests the wrong tariff line, or a wrong quantity, weight or value
    if (T) { const kg = num(l.net_kg) ?? (packKg(l.description) !== null && num(l.quantity) !== null ? r2(packKg(l.description) * num(l.quantity)) : null);
      const w = weightCheck({ code: it.code, desc: (() => { const h = String(hsDesc(it.code).heading || T.desc || '').replace(/\s+/g, ' ').replace(/;.*$/, '').trim(); return h.length > 50 ? h.slice(0, 48).replace(/\s\S*$/, '') + '…' : h; })(), amount: num(l.invoice_amount ?? l.amount), kg, qty: num(l.quantity), unit: l.unit, rate: num(d.exchangeRate) });
      if (w) add('check', `Line ${i + 1}: ${String(l.description || '').slice(0, 40)}: ${w.text}. Check the tariff line, and the ${w.kind === 'piece' ? 'quantity and weight' : 'weight and value'} on the invoice`, { id: 'wt' + i, go: 'line' + i, fix: { path: `invoice.lines.${i}.net_kg`, label: `Net kg for line ${i + 1}`, value: kg }, ack: 'Weight and tariff line are right' }); }
    if (it.source === 'suggested' && (it.confidence ?? 0) < 0.7) add('check', `Line ${i + 1}: tariff line ${it.code} is low confidence — broker to confirm`, { go: 'line' + i });
    if (it.questions && it.questions.length && it.source === 'suggested') add('check', `Line ${i + 1} has ${it.questions.length === 1 ? 'a question' : it.questions.length + ' questions'} that could change the tariff line`, { go: 'line' + i });
  });
  // codes the entry will carry must be on the official lists, or ASYCUDA rejects the box
  const pk = pkgCode(t.packaging); if (t.packaging && pk === 'PK' && !/package|pkg|pcs/i.test(t.packaging)) add('check', `Package kind "${t.packaging}" isn't a standard name: entered as PK (package) — pick the right code`, { fix: { path: 'transport.packaging', label: 'Package kind or code, e.g. PX, CT, BX', text: true } });
  (d.items || []).forEach((it, i) => { if (it.cpc && !validCpc(it.cpc, it.nationalProcedure || '000')) add('stop', `Line ${i + 1}: procedure ${it.cpc} ${it.nationalProcedure || '000'} isn't on Customs' procedure code list`, { go: 'line' + i }); });
  procedureChecks(d, add);
  (d.items || []).forEach((it, i) => { const T = line(it.code); if (!T) return;
    if (T.subLines) add('stop', `Line ${i + 1}: ${it.code} has more specific lines under it in the tariff (${T.subLines.slice(0, 4).join(', ')}${T.subLines.length > 4 ? '…' : ''}): choose the one that fits`, { go: 'line' + i });
    if (T.suspect && !(num(it.rate) !== null && num(it.rate) >= 0)) add('stop', `Line ${i + 1}: ${it.code}: ${T.suspect}. Enter the duty rate ASYCUDA shows for this line`, { fix: { path: `items.${i}.rate`, label: 'Duty rate in ASYCUDA (%)' }, go: 'line' + i });
    else if (T.suspect) add('ok', `Line ${i + 1}: duty rate ${num(it.rate)}% as given by the broker from ASYCUDA (the tariff data's ${T.duty}% is a misread)`);
  });
  // origin preferences: CARICOM goods enter duty-free (with a CARICOM invoice / certificate of origin); EU goods may take the EPA rate (with EUR.1 or origin declaration)
  lines.forEach((l, i) => {
    const it = (d.items || [])[i] || {}, T = line(it.code), o = String(l.origin || '').toUpperCase();
    // "TT" as origin on goods sold and shipped from elsewhere is often the invoice's payment method (T/T, telegraphic
    // transfer) read into the origin box (seen on a real entry: a Japanese car declared as origin TT, Dec 2026)
    const sc = String(((d.invoice || {}).seller || {}).country || '').toUpperCase();
    if (o === 'TT' && /^[A-Z]{2}$/.test(sc) && sc !== 'TT' && lastProvenance(d) !== 'TT' && !(d.acks || {})['ttorigin' + i]) {
      add('check', `Line ${i + 1}: origin TT (Trinidad and Tobago), but the goods were sold and shipped from ${sc}. "TT" on an invoice usually means payment by T/T (telegraphic transfer), not where the goods were made: check the origin`, { id: 'ttorigin' + i, go: 'line' + i, fix: { path: `invoice.lines.${i}.origin`, label: 'Country of origin, 2 letters', value: sc, text: true }, ack: 'It really is from Trinidad and Tobago' });
    }
    if (!T || !T.duty) return;
    // lines a tariff order splits by origin (pasta, S.R.&O. 14 of 2026): the CARICOM line only for CARICOM goods with a certificate,
    // the third-country line for everything else
    if (T.order && T.caricomOnly) {
      if (!CARICOM.has(o)) { add('stop', `Line ${i + 1}: ${it.code} is the CARICOM line under ${T.order.ref}${o ? `, but the origin is ${o}` : ' — enter the country of origin'}. Goods from outside CARICOM go on ${T.thirdCountryLine} (${(line(T.thirdCountryLine) || {}).duty}% duty)`, { go: 'line' + i }); return; }
      const g = caricomGroup(o);
      if (!(d.acks || {})['pref' + i]) add('stop', `Line ${i + 1}: CARICOM pasta from ${o} (a CARICOM ${g === 'LDC' ? 'less' : 'more'} developed country) is ${T.caricomRates[g]}% under ${T.order.ref}, with a CARICOM certificate of origin and "${g}" in box 36. Without a certificate it goes on ${T.thirdCountryLine} at ${(line(T.thirdCountryLine) || {}).duty}%`, { id: 'pref' + i, go: 'line' + i, ack: 'Certificate supplied — claim it' });
      else add('ok', `Line ${i + 1}: CARICOM ${g} origin (${o}) with a certificate: ${T.caricomRates[g]}% duty under ${T.order.ref}, "${g}" in box 36`);
      return;
    }
    if (T.order && T.thirdCountry) {
      if (CARICOM.has(o)) add('check', `Line ${i + 1}: origin ${o} is CARICOM. With a CARICOM certificate of origin this pasta goes on ${T.caricomLine} (${caricomRate(line(T.caricomLine) || {}, o)}% for ${caricomGroup(o) === 'LDC' ? 'less' : 'more'} developed countries) instead of ${T.duty}% under ${T.order.ref}`, { id: 'ccl' + i, go: 'line' + i, ack: 'No certificate — keep this line' });
      return;
    }
    // Some headings (waters, aerated drinks, beer) have their own CARICOM lines - "(Mdc's)" at 70% - instead of a 0% preference
    const mdc = CARICOM.has(o) && it.code && linesUnder(it.code.slice(0, 8)).find(x => x && /mdc/i.test(x.desc) && x.code !== it.code);
    if (mdc) add('check', `Line ${i + 1}: origin ${o} is CARICOM, and this heading has its own CARICOM line: ${mdc.code} (${mdc.desc}, ${mdc.duty}% duty) — only with a CARICOM certificate of origin. Without one it's a regular import on the line as coded`, { id: 'mdc' + i, go: 'line' + i, ack: 'No certificate — keep this line' });
    else if (CARICOM.has(o)) add('check', `Line ${i + 1}: origin ${o} is CARICOM — duty-free (saves the ${T.duty}% duty) only with a CARICOM certificate of origin; CSC and VAT are still payable. Without a certificate it's a regular import at ${T.duty}%, which is how it's charged now`, { id: 'pref' + i, ack: 'Certificate supplied — claim it' });
    else if (EU.has(o) && T.epa !== null && T.epa !== undefined && T.epa < T.duty) add('check', `Line ${i + 1}: origin ${o} is EU — EPA rate ${T.epa}% instead of ${T.duty}% with an EUR.1 or origin declaration`, { id: 'pref' + i, ack: 'Claim EPA rate' });
  });
  return { checks: out, costs };
}
const MEASURED = { MTK: { name: 'square metres', field: 'sqm', label: 'Square metres (estimate if not on the invoice)' }, MTR: { name: 'metres', field: 'metres', label: 'Metres' } };
const measure = (l, u) => { const v = num(l[MEASURED[u].field]); return v !== null && v > 0 ? v : null; };
const CARICOM = new Set(['AG', 'BS', 'BB', 'BZ', 'DM', 'GD', 'GY', 'HT', 'JM', 'MS', 'KN', 'LC', 'VC', 'SR', 'TT']);
// TV licence (EC$ per set): colour television receivers (8528.72) only, of the 8528 lines (Customs' general calculator); each TV has its own licence (broker, Dec 2026)
const TV_LICENCE = { '85287200000': 100 };
// the duty on CARICOM goods with a certificate of origin: 0%, unless an order sets the line's rate by CARICOM group
function caricomRate(T, o) { const r = T.caricomRates; if (!r) return 0; const g = caricomGroup(o); return r[g] ?? r.all ?? 0; }
const EU = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);

// ------------------------------------------------------------------ 4. build the entry, assess, XML, note
// Net weight per item: invoice net kg, else quantity x pack size. Gross: the waybill/B-L gross shared by net weight (or by value if no weights).
function itemWeights(d) {
  const inv = d.invoice || {}, t = d.transport || {}, lines = inv.lines || [];
  const net = lines.map(l => num(l.net_kg) ?? (packKg(l.description) !== null && num(l.quantity) !== null ? r2(packKg(l.description) * num(l.quantity)) : null));
  const G = num((d.manifest || {}).gross_kg) ?? num(t.gross_kg) ?? num(inv.gross_kg), byNet = net.every(x => x), base = byNet ? net : lines.map(l => Math.max(num(l.amount) || 0, 0));
  const tot = base.reduce((a, b) => a + (b || 0), 0);
  // each line's own gross weight, where every line has one that adds up to the manifest's (an entry opened from ASYCUDA):
  // the broker's split is kept rather than shared out again by net weight
  const own = lines.map(l => num(l.gross_kg)), ownTot = own.reduce((a, b) => a + (b || 0), 0);
  if (lines.length && own.every(x => x > 0) && (!G || Math.abs(ownTot - G) <= Math.max(0.05, G * 0.01))) return lines.map((l, i) => ({ net: net[i] ?? undefined, gross: own[i] }));
  return lines.map((l, i) => ({ net: net[i] ?? undefined, gross: G && tot ? Math.round(G * (base[i] || 0) / tot * 1000) / 1000 : net[i] ?? undefined }));
}
// Official code lists: UN/ECE Rec 21 package codes, UN/LOCODE places, SVG procedure codes (customs.gov.vc).
const dataFile = (f) => { for (const p of [path.join(__dirname, 'greenlane-data', f), path.join(process.env.LAMBDA_TASK_ROOT || '', 'netlify/functions/greenlane-data/' + f)]) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {} } return {}; };
let CODES = null, CPC = null;
const codes = () => CODES || (CODES = dataFile('codes.json'));
const cpcList = () => CPC || (CPC = dataFile('svg-cpc.json'));
// Procedure codes: the draft rules table built from SVG law (tools/cpc-rules). Keyed "4300 A01".
let RULES = null;
const rules = () => RULES || (RULES = Object.fromEntries((dataFile('svg-cpc-rules.json') || []).map(r => [r.code, r])));
const NORMAL = { cpc: '4000', add: '000' };
// the procedure for one line: the line's own, else the entry's, else a normal entry
function procFor(d, i) {
  const it = (d.items || [])[i] || {}, P = d.procedure || {};
  const cpc = String(it.cpc || P.cpc || NORMAL.cpc), add = String(it.nationalProcedure || it.add || P.add || NORMAL.add);
  return { cpc, add, code: `${cpc} ${add}`, rule: rules()[`${cpc} ${add}`], own: !!it.cpc };
}
// relief for a line: the broker's figures from the approval win, then the rules table (not for "to confirm" codes)
function reliefFor(d, i) {
  const p = procFor(d, i), P = d.procedure || {}, it = (d.items || [])[i] || {};
  if (p.code === '4000 000') return null;
  // the approval's own figures: the line's, for a line with its own procedure; else the entry's
  const src = p.own ? it : P, pct = num(src.reliefPct), taxes = String(src.reliefTaxes || '').toUpperCase().match(/ICD|EXC|CSC|VAT|VSUR/g);
  if (pct !== null && taxes) return Object.fromEntries(taxes.map(t => [t, pct]));
  const r = p.rule; if (!r || !r.relief || !Object.keys(r.relief).length) return null;
  const rel = { ...r.relief }; if (r.regime === 'warehousing' || /^8/.test(p.cpc)) return null; // suspended, not relieved: no taxes now
  return rel;
}
const isConcession = (code) => /^4[3-7]/.test(code) || /^(5|6)/.test(code) && !/ 000$/.test(code);
// granted by statute with no approval of its own: VAT zero-rating/exemption under the VAT Act, small unsolicited gifts
const NO_REF = /\s(L35|L36|P20)$/;
const needsRef = (code) => isConcession(code) && !NO_REF.test(code);
const validCpc = (c, a) => (cpcList().codes || []).some(r => r.cpc === String(c) && r.add === String(a));
// a written package description → its Rec 21 code (a 2-character code typed on the document is used as is when valid)
const pkgCode = (p) => { const raw = String(p || '').trim(), up = raw.toUpperCase(); if (/^[A-Z0-9]{2}$/.test(up) && codes().packages && codes().packages[up]) return up;
  const x = raw.toLowerCase(); if (!x) return undefined;
  for (const [re, c] of [[/pallet|skid|plt/, 'PX'], [/carton|ctn/, 'CT'], [/\bbox|boxes|bx\b/, 'BX'], [/crate/, 'CR'], [/case/, 'CS'], [/drum/, 'DR'], [/barrel/, 'BA'], [/sack/, 'SA'], [/bag/, 'BG'], [/bale/, 'BL'], [/bundle/, 'BE'], [/roll/, 'RO'], [/envelope|env\b/, 'EN'], [/parcel/, 'PC'], [/packet/, 'PA'], [/pail|bucket/, 'PL'], [/tin\b|tins/, 'TN'], [/can\b|cans/, 'CA'], [/bottle/, 'BO'], [/jar/, 'JR'], [/tank/, 'TK'], [/container/, 'CN'], [/unit|piece|pcs|each/, 'UN'], [/unpacked|loose/, 'NE']]) if (re.test(x)) return c;
  return 'PK'; };
// Box 44 documents as SVG entries list them (codes seen on real entries, Dec 2026), on the first item.
const awDate = (x) => { const m = String(x || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${+m[2]}/${+m[3]}/${m[1].slice(2)}` : undefined; };
// Place of loading (box 27): UN/LOCODE, from the manifest, else the waybill's departure port or airport.
// Miami, MIA and USMIA all give USMIA; the seller's country breaks ties between same-named places.
// Consignee code (TIN): typed by the broker, else as printed on the ASYCUDA waybill
const consigneeCodeOf = (d) => String(d.consigneeCode || (d.manifest || {}).consignee_code || '').trim().toUpperCase();
function loadingPlace(d) {
  const P = codes().places || {}, mf = d.manifest || {}, t = d.transport || {}, ctry = String(((d.invoice || {}).seller || {}).country || '').toUpperCase();
  const asked = String(mf.departure_code || '').trim().toUpperCase().replace(/\s+/g, '');
  if (asked && (/^[A-Z]{2}[A-Z0-9]{3}$/.test(asked))) return { code: asked, name: P[asked] || null, known: !!P[asked], from: 'entered' };
  // a port name where a code belongs (an ASYCUDA waybill prints "Port of Loading: Aguadilla"), else the carrier's departure
  const raw = String((asked ? mf.departure_code : '') || mf.departure || t.from || '').trim(); if (!raw) return null;
  const up = raw.toUpperCase().replace(/[^A-Z ]/g, '').trim();
  if (/^[A-Z]{5}$/.test(up) && P[up]) return { code: up, name: P[up], known: true, from: raw };
  const iata = (raw.match(/\b([A-Z]{3})\b/) || [])[1];
  if (iata && ctry && P[ctry + iata]) return { code: ctry + iata, name: P[ctry + iata], known: true, from: raw };
  const clean = x => String(x).toLowerCase().replace(/\b(international|intl|int'?l|airport|apt|port|seaport|harbour|harbor|city)\b/g, '').replace(/[^a-z]+/g, ' ').trim();
  const want = clean(raw.split(/[,(\/]/)[0]); if (!want) return null;
  const hits = Object.entries(P).filter(([, n]) => clean(n) === want);
  // main ports and airports have all-letter codes that echo the name (USMIA Miami); minor ones carry digits (US4MI)
  const score = ([k]) => (ctry && k.startsWith(ctry) ? 4 : 0) + (/^[A-Z]{5}$/.test(k) ? 2 : 0) + (want.replace(/ /g, '').startsWith(k.slice(2).toLowerCase()) ? 1 : 0);
  const ranked = hits.sort((x, y) => score(y) - score(x));
  const best = ranked.length && (ranked.length === 1 || score(ranked[0]) > score(ranked[1]) || (ctry && ranked[0][0].startsWith(ctry))) ? ranked[0] : null;
  return best ? { code: best[0], name: best[1], known: true, from: raw } : null;
}
// A motor vehicle goes through a bill of sight (valuation and physical inspection) before its entry. The broker
// records the result on the line: l.valuation = { status: 'waiting' | 'approved' | 'revalued', ref, valueXCD }.
// Revalued: Customs' value of the vehicle (EC$, before freight and insurance) replaces its invoice price; freight
// and insurance stay as they were, shared out on the original invoice amounts. ASYCUDA has no separate revaluation:
// the broker enters the approved value on the entry itself, and lodges only once valuation has approved (a broker, Dec 2026).
const valuationOf = (l) => (l && l.valuation) || {};
function priceAfterValuation(d, l) {
  // to the cent, as the entry file carries it: ASYCUDA works the duty out from the file's 2-decimal amounts
  const v = valuationOf(l), rate = num(d.exchangeRate), amt = r2(num(l.amount) || 0);
  if (v.status === 'revalued' && num(v.valueXCD) > 0 && rate) return r2(num(v.valueXCD) / rate);
  return amt;
}
function attachedDocs(d) {
  const inv = d.invoice || {}, t = d.transport || {}, out = [];
  if ((inv.parts || []).length > 1) for (const p of inv.parts) out.push({ code: 'IV05', name: 'COMMERCIAL INVOICE', reference: String(p.number || '').slice(0, 35), date: awDate(p.date || inv.date) });
  else if (inv.number) out.push({ code: 'IV05', name: 'COMMERCIAL INVOICE', reference: String(inv.number).slice(0, 35), date: awDate(inv.date) });
  if (t.number) out.push(t.kind === 'bl' ? { code: 'BL10', name: 'BILL OF LADING COPY', reference: String(t.number).slice(0, 35) } : (t.original ? { code: 'BL06', name: 'AIR WAY BILL', reference: String(t.number).slice(0, 35) } : { code: 'BL07', name: 'AIR WAY BILL COPY', reference: String(t.number).slice(0, 35) }));
  if (t.number) out[out.length - 1].date = awDate(t.date || (d.manifest || {}).arrival_date || inv.date);
  for (const l of inv.lines || []) { const v = valuationOf(l); if (v.ref && (v.status === 'approved' || v.status === 'revalued')) out.push({ code: 'BL01', name: 'BILL OF SIGHT', reference: String(v.ref).slice(0, 35), date: awDate(v.date || inv.date) }); }
  for (const p of d.permits || []) if (p.number && /animal|livestock|poultry|chick/i.test(`${p.type} ${JSON.stringify(p.goods || [])}`)) out.push({ code: 'PM13', name: 'PERMIT TO IMPORT ANIMALS', reference: String(p.number).slice(0, 35), date: awDate(p.issued) });
  return out;
}
// Box 21 (means of transport at arrival, and at the border): the vessel's name by sea, the airline by air, and its
// nationality. ASYCUDA refuses an entry without them (GL002, Dec 2026). Real SVG entries: "ADMIRAL BAY 3" / VC,
// "CARIBBEAN AIRLINES" / US, the same in both groups. The broker's own figures win.
function meansOfTransport(d) {
  const t = d.transport || {}, mf = d.manifest || {}, air = t.kind !== 'bl';
  const id = String(t.identity || (air ? (t.carrier || t.flight_or_vessel || mf.voyage_or_flight) : (t.flight_or_vessel || mf.voyage_or_flight || t.carrier)) || '').trim().toUpperCase().slice(0, 35);
  const nat = String(t.nationality || '').trim().toUpperCase();
  return { identity: id || undefined, nationality: /^[A-Z]{2}$/.test(nat) ? nat : undefined };
}
// Country of first destination / last provenance: on every real SVG entry seen it is the trading country (TT, BB),
// so the seller's country, else where the goods were loaded. A figure kept from a reopened entry, or the broker's, wins.
function lastProvenance(d) {
  const lp = loadingPlace(d), own = String(d.firstDestination || '').toUpperCase(), seller = String(((d.invoice || {}).seller || {}).country || '').toUpperCase();
  const c = /^[A-Z]{2}$/.test(own) ? own : /^[A-Z]{2}$/.test(seller) ? seller : (lp && /^[A-Z]{2}/.test(lp.code || '') ? lp.code.slice(0, 2) : '');
  return c || undefined;
}
// Warehouse regime of an entry, from its procedure code (box 37): first digit = general procedure.
// 7xxx = entry for warehousing (IM7, duty suspended); 4070/4071/3070/3071 = after warehousing (WH4 removal / EXW3 re-export).
function warehouseRegime(d) {
  const P = d.procedure || {};
  const cpc = String(P.cpc || '4000'), add = String(P.add || '000');
  const gp = cpc[0] || '4';
  const regime = (rules()[`${cpc} ${add}`] || {}).regime;
  const intoWarehouse = regime === 'warehousing' || /^7/.test(cpc);         // IM7
  const exWarehouse = /^[34]07[01]$/.test(cpc);                              // WH4 (4070/4071) or EXW3 (3070/3071)
  return { gp, intoWarehouse, exWarehouse, warehouse: P.warehouse || d.warehouse || undefined, previousDoc: P.previousDoc || undefined };
}
function toEntry(d, costs) {
  const inv = d.invoice || {}, t = d.transport || {}, W = itemWeights(d);
  const air = t.kind !== 'bl';
  const wh = warehouseRegime(d);
  return {
    office: d.office || (air ? { code: 'VCAIA', name: 'ARGYLE INTERNATIONAL AIRPORT' } : { code: d.seaOffice || 'VCKTN', name: 'KINGSTOWN' }),
    type: ['1', '2', '3'].includes(wh.gp) ? 'EX' : 'IM', generalProcedure: wh.gp,
    suspended: wh.intoWarehouse || undefined,
    warehouse: (wh.intoWarehouse || wh.exWarehouse) ? wh.warehouse : undefined,
    previousDoc: wh.exWarehouse ? wh.previousDoc : undefined,
    previousWarehouse: wh.exWarehouse ? wh.warehouse : undefined,
    totalPackages: num((d.manifest || {}).packages) ?? (num(t.pieces) || undefined),
    exporter: { name: inv.seller && inv.seller.name },
    consignee: { code: consigneeCodeOf(d), name: inv.buyer && inv.buyer.name },
    declarant: { code: d.declarantCode, name: d.declarantName },
    // how the duty is paid: cash or cheque at the cashier (CASH), or from the broker's prepayment account (ACCOUNT PAYMENT, with the PRA number)
    modeOfPayment: (d.payment || {}).mode === 'account' ? 'ACCOUNT PAYMENT' : 'CASH', deferredRef: (d.payment || {}).mode === 'account' ? String((d.payment || {}).pra || '').trim() || undefined : undefined,
    countries: { trading: inv.seller && inv.seller.country, firstDestination: lastProvenance(d), export: { code: inv.seller && inv.seller.country } },
    transport: { borderMode: air ? '4' : '1', inlandMode: air ? '4' : '1', deliveryTerms: inv.incoterm, container: !!t.container, ...(() => { const m = meansOfTransport(d); return { arrivalIdentity: m.identity, arrivalNationality: m.nationality, borderIdentity: m.identity, borderNationality: m.nationality }; })(),
      locationOfGoods: locCode((d.manifest || {}).location_code) || undefined, ...(() => { const lp = loadingPlace(d); return lp ? { placeOfLoadingCode: lp.code, placeOfLoadingName: lp.name || undefined } : {}; })() },
    currency: inv.currency, exchangeRate: num(d.exchangeRate), invoiceTotal: r2((inv.lines || []).reduce((s, l) => s + priceAfterValuation(d, l), 0)), shareTotal: r2((inv.lines || []).reduce((s, l) => s + (num(l.amount) || 0), 0)),
    costs, billOfLading: (d.manifest || {}).bol_reference || t.number, manifestRef: (d.manifest || {}).manifest_ref || undefined,
    items: (inv.lines || []).map((l, i) => {
      const it = (d.items || [])[i] || {}; const T = line(it.code) || {};
      // a motor vehicle: the rates Customs' vehicle calculator applies, and its age for the surcharge
      const VH = VEH.vehicle(it.code), pref = (d.acks || {})['pref' + i];
      return {
        ...(VH ? { vehicle: { code: it.code, age: VEH.ageOf(l.year, d.entryDate), year: num(l.year) || undefined, cc: num(l.engine_cc) || undefined, fuel: l.fuel || undefined, ...(l.vehicle || {}) } } : {}),
        ...(TV_LICENCE[it.code] && num(l.quantity) > 0 ? { tvLicence: { rate: TV_LICENCE[it.code], qty: num(l.quantity) } } : {}),
        documents: i === 0 ? attachedDocs(d) : undefined,
        hs: (it.code || '').slice(0, 8), hsPrecision: (it.code || '').slice(8), cpc: procFor(d, i).cpc, nationalProcedure: procFor(d, i).add, relief: reliefFor(d, i) || undefined,
        origin: l.origin, description: T.desc || l.description, commercialDescription: String(l.description || '').slice(0, 44),
        price: priceAfterValuation(d, l), shareBase: r2(num(l.amount) || 0), priceXCD: valuationOf(l).status === 'revalued' && num(valuationOf(l).valueXCD) > 0 ? num(valuationOf(l).valueXCD) : undefined, grossKg: W[i].gross, netKg: W[i].net,
        packages: { number: i === 0 ? (num((d.manifest || {}).packages) ?? num(t.pieces) ?? 1) : 0, kind: (d.manifest || {}).package_code ? String(d.manifest.package_code).toUpperCase() : (pkgCode(t.packaging) || 'PK'), kindName: (() => { const k = (d.manifest || {}).package_code ? String(d.manifest.package_code).toUpperCase() : (pkgCode(t.packaging) || 'PK'); return (codes().packages || {})[k] || t.packaging || undefined; })(), marks: String((d.manifest || {}).marks || '').trim().slice(0, 40) || 'AS ADDR.' },
        ...(() => { const p = packInfo(l), bev = T.dbl || T.exciseKind === 'per'; const nmb = bev && p.containers !== null ? p.containers : (num(l.quantity) || 0);
          const list = (T.units || ['NMB']).map((u) => ({ code: u, qty: u === 'NMB' ? nmb : u === 'LTR' ? p.litres : MEASURED[u] ? measure(l, u) : u === 'KGM' ? (W[i].net || null) : null }));
          // a vehicle's second unit is its age in years, as on real SVG entries (AGE, rank 2)
          if (VH && VEH.ageOf(l.year, d.entryDate) != null && !list.some(u => u.code === 'AGE')) list.splice(1, 0, { code: 'AGE', qty: VEH.ageOf(l.year, d.entryDate) });
          return { supUnits: list[0], supUnitsList: list,
            exciseSpecific: T.exciseKind === 'per' && T.exciseUnit === 'LTR' && p.litres !== null ? { rate: T.excise, qty: p.litres, unit: 'LTR' } : undefined,
            bottleLevy: T.dbl && p.containers !== null ? { rate: T.dbl, qty: p.containers } : undefined }; })(),
        dutyRate: ((d.acks || {})['pref' + i] ? (CARICOM.has(String(l.origin || '').toUpperCase()) ? caricomRate(T, String(l.origin || '').toUpperCase()) : (T.epa ?? T.duty)) : (T.suspect && num(it.rate) !== null && num(it.rate) >= 0 ? num(it.rate) : (T.duty || 0))) / 100,
        // box 36: CCM for CARICOM goods; LDC or MDC on lines an order charges by CARICOM group (e.g. pasta, S.R.&O. 14 of 2026)
        preference: (d.acks || {})['pref' + i] ? (CARICOM.has(String(l.origin || '').toUpperCase()) ? (T.caricomRates && (T.caricomRates.LDC !== undefined || T.caricomRates.MDC !== undefined) ? caricomGroup(String(l.origin || '').toUpperCase()) : 'CCM') : 'EPA') : undefined, cscRate: (T.csc ?? 6) / 100, vatRate: (T.vat ?? 16) / 100,
        exciseRate: T.exciseKind === 'pct' && T.excise ? T.excise / 100 : undefined,
        ...(VH ? { ...(pref ? {} : { dutyRate: VH.duty / 100 }), exciseRate: VH.excise ? VH.excise / 100 : undefined, cscRate: VH.csc / 100 } : {}),
      };
    }),
  };
}

// Invoice charges are sorted by fixed rules from the lines the reader lists, not by the reader's own judgement:
// anything that moves the goods from the supplier's door to St Vincent is freight; getting them to the port of export is inland freight.
const CHARGE_RULES = [
  ['discount', /discount|rebate|credit|less\b|allowance/i],
  ['insurance', /insur/i],
  ['internal_freight', /pick ?-?up|trucking|truck|drayage|cartage|inland|collection|to (the )?(port|pier|wharf|airport|warehouse)|local (delivery|freight)|delivery to (port|airport|forwarder)/i],
  ['external_freight', /freight|fuel|bunker|\bbaf\b|\bcaf\b|security|handling|\bthc\b|terminal|forward|documentation|\bdoc(s)?\b|awb|b\/?l fee|bill of lading|surcharge|shipping|carriage|courier|postage|airline|ocean|air ?cargo|consolidat|transport/i],
];
const chargeKind = (label) => { for (const [k, re] of CHARGE_RULES) if (re.test(label || '')) return k; return 'other'; };
function sortCharges(r) {
  const inv = r && r.invoice; const L = inv && Array.isArray(inv.charge_lines) ? inv.charge_lines.filter(c => c && num(c.amount) !== null && !/sub ?-?total|^total|amount due|balance/i.test(c.label || '')) : [];
  if (!L.length) return r;
  const ch = { external_freight: null, internal_freight: null, insurance: null, other: null, other_label: null, discount: null }, other = [];
  for (const c of L) { const k = chargeKind(c.label), a = Math.abs(num(c.amount)); ch[k] = r2((ch[k] || 0) + a); if (k === 'other') other.push(`${c.label} ${a.toFixed(2)}`); }
  ch.other_label = other.join('; ') || null;
  inv.charges = ch; inv.charge_lines = L.map(c => ({ ...c, kind: chargeKind(c.label) }));
  return r;
}
// Suggest procedure codes from what was read: approvals, the importer, the goods, the route, and what was used before.
const TAXMAP = [['ICD', /import duty|i\.? ?duty|\bicd\b|customs duty/i], ['EXC', /excise/i], ['CSC', /\bcsc\b|customs service/i], ['VAT', /\bvat\b|value added/i], ['VSUR', /surcharge|surtax/i]];
function approvalTaxes(a) { const t = (a.taxes || []).join(' '); if (/all taxes/i.test(t)) return ['ICD', 'EXC', 'VAT'].concat(/csc/i.test(t) ? ['CSC'] : []); return TAXMAP.filter(([k, re]) => re.test(t)).map(([k]) => k); }
function suggestProcedure(d, remembered) {
  const out = [], R = rules(), inv = d.invoice || {}, who = String((inv.buyer || {}).name || ''), goods = (inv.lines || []).map(l => l.description).join(' ');
  const fromWarehouse = /warehouse|bond/i.test(JSON.stringify(d.transport || {})) ? '70' : '00';
  const pick = (code, why, extra = {}) => { const r = R[code]; if (r && !out.some(o => o.code === code)) out.push({ code, cpc: r.cpc, add: r.add, description: r.description, why, relief_text: r.relief_text, confidence: r.confidence, ...extra }); };
  for (const a of d.approvals || []) {
    const printed = String(a.procedure_code || '').replace(/[^0-9A-Z]/gi, ' ').trim().toUpperCase().match(/(\d{4})\s*([0-9A-Z]{3})/);
    if (printed && R[`${printed[1]} ${printed[2]}`]) { pick(`${printed[1]} ${printed[2]}`, `printed on approval ${a.reference || ''}`, { ref: a.reference }); continue; }
    const taxes = approvalTaxes(a), pct = num(a.percent);
    if (a.kind === 'returning_national') { pick(/vehicle|car|suv|truck|motor/i.test(goods + ' ' + (a.goods || '')) ? '4700 P10' : '4700 P11', `returning national approval ${a.reference || ''}`, { ref: a.reference }); continue; }
    if (a.kind === 'diplomatic') { pick('4300 D01', `diplomatic note ${a.reference || ''}`, { ref: a.reference }); continue; }
    if (a.kind === 'hotels_aid_order') { const equip = /equip|applianc|furnit|bed|kitchen|linen/i.test(a.goods || goods); const reno = /renovat|extension|expan/i.test(a.goods || ''); pick(`4300 T0${equip ? (reno ? 4 : 3) : (reno ? 2 : 1)}`, `Hotels Aid order ${a.reference || ''}`, { ref: a.reference }); continue; }
    if (a.kind === 'fiscal_incentives_order') { pick('4400 I01', `Fiscal Incentives order ${a.reference || ''}`, { ref: a.reference }); continue; }
    if (a.kind === 'cabinet_waiver' || a.kind === 'ministry_approval' || a.kind === 'other') {
      // find the Cabinet waiver code whose percentage and taxes match the letter exactly
      const want = new Set(taxes), saysAll = /all taxes/i.test((a.taxes || []).join(' ')); const cands = [];
      for (const r of Object.values(R)) { if (r.cpc !== '4700' || !/^W/.test(r.add)) continue; const rk = Object.keys(r.relief || {}); if (!rk.length) continue;
        if (rk.length === want.size && rk.every(k => want.has(k)) && Object.values(r.relief).every(v => v === pct)) cands.push(r); }
      // the letter's own wording decides between "all taxes" codes and codes that list the taxes
      cands.sort((x, y) => (/all taxes/i.test(x.description) === saysAll ? 0 : 1) - (/all taxes/i.test(y.description) === saysAll ? 0 : 1) || x.add.localeCompare(y.add));
      if (cands[0]) pick(cands[0].code, `${pct}% of ${taxes.join(', ')} on approval ${a.reference || ''}`, { ref: a.reference });
      else out.push({ code: null, cpc: '4700', add: null, description: 'No Cabinet waiver code matches this approval exactly', why: `approval ${a.reference || ''}: ${pct ?? '?'}% of ${taxes.join(', ') || 'taxes not stated'} — choose the code, or keep 4700 with the relief entered by hand`, ref: a.reference, reliefPct: pct, reliefTaxes: taxes.join(' ') });
      continue;
    }
    if (a.kind === 'government_contract') pick('4300 G05', `government contract ${a.reference || ''}`, { ref: a.reference });
  }
  if (/ministry|government of|gov(ernmen)?t\.? of st|police|defence|coast guard/i.test(who)) pick('4300 G01', `importer looks like central government (${who})`);
  if (/embassy|high commission|consulate/i.test(who)) pick('4300 D01', `importer looks like a diplomatic mission (${who})`);
  if (/united nations|undp|unicef|paho|who\b|ecla|oecs|cdb|eccb/i.test(who)) pick('4300 D02', `importer looks like an international organisation (${who})`);
  if (/mustique company/i.test(who)) pick('4500 L20', `Mustique Company`);
  if (/fertili[sz]er/i.test(goods)) pick('4500 A20', 'fertiliser on the invoice (VAT exempt as an agricultural input)');
  if (/\bseeds?\b|seedlings?/i.test(goods) && /farm|agri|grower/i.test(who)) pick('4500 A21', 'seeds for an agricultural business');
  for (const m of remembered || []) pick(m.code, `used for ${who} before (${String(m.at || '').slice(0, 10)})`, { ref: m.ref });
  if (fromWarehouse === '70') for (const o of out) { const c70 = `${o.cpc.slice(0, 2)}70 ${o.add}`; if (R[c70]) { o.alt = c70; } }
  return out.slice(0, 5);
}
// What a concession needs before it is lodged: a valid code, the approval reference, its conditions, and the open questions on its taxes
function procedureChecks(d, add) { entryProcedureChecks(d, add); lineProcedureChecks(d, add); paymentChecks(d, add); }
// Lines with their own procedure (a split shipment: concession lines and duty-paid lines on one entry)
function lineProcedureChecks(d, add) {
  const P = d.procedure || {}, entryCode = P.cpc ? `${P.cpc} ${P.add || '000'}` : '4000 000';
  const own = (d.items || []).map((it, i) => ({ it, i, p: procFor(d, i) })).filter(x => x.it.cpc && x.p.code !== entryCode);
  if (!own.length) return;
  add('ok', `Procedure by line: ${own.map(x => `line ${x.i + 1} ${x.p.code}`).join(', ')}; the other lines ${entryCode}`);
  for (const { it, i, p } of own) {
    if (!validCpc(p.cpc, p.add)) continue;   // already stopped above
    const r = p.rule || {};
    if (needsRef(p.code) && !it.ref) add('stop', `Line ${i + 1}: ${p.code} needs the approval reference`, { fix: { path: `items.${i}.ref`, label: `Approval reference for line ${i + 1}`, text: true }, go: 'line' + i });
    if (needsRef(p.code) && it.ref && !(d.approvals || []).some(a => norm(a.reference) === norm(it.ref))) add('check', `Line ${i + 1}: approval ${it.ref} isn't among the documents read: Customs will ask for it`, { id: 'lref' + i, go: 'docs', ack: 'It will be presented' });
    if (isConcession(p.code) && !reliefFor(d, i) && !(r.regime === 'warehousing' || /^7|^8/.test(p.cpc))) add('stop', `Line ${i + 1}: what ${p.code} relieves isn't known from the law: enter the percentage and the taxes from the approval on that line`, { go: 'line' + i });
    // IM7 (warehousing) lines can't be mixed onto a home-use entry — but a whole-entry IM7 is fine (handled in entryProcedureChecks)
    if ((r.regime === 'warehousing' || /^7/.test(p.cpc)) && !warehouseRegime(d).intoWarehouse) add('stop', `Line ${i + 1}: ${p.code} is a warehousing (IM7) procedure. IM7 goods go on their own entry, not on this home-use entry: take this line off and make the whole entry an IM7`, { go: 'line' + i });
    const rel = reliefFor(d, i); if (rel && Object.values(rel).some(v => v > 0 && v < 100)) add('check', `Line ${i + 1}: ${p.code} is a partial relief: each tax is worked out in full and the relieved share taken off`, { id: 'lpartial' + i, ack: 'Understood' });
  }
}
// how the duty is paid, and the scans (attached only in ASYCUDA's Attach tab, a broker confirmed Dec 2026)
function paymentChecks(d, add) {
  const pay = d.payment || {};
  if (pay.mode === 'account') { if (!String(pay.pra || '').trim()) add('stop', 'Paying from a prepayment account: enter the PRA (prepayment account) number', { fix: { path: 'payment.pra', label: 'Prepayment account (PRA) number', text: true }, go: 'docs' }); else add('ok', `Paid from prepayment account ${String(pay.pra).trim()} (ACCOUNT PAYMENT)`); }
  else add('ok', 'Paid in cash or by cheque at the Customs cashier (CASH). A prepayment account can be chosen under Invoice and broker');
  const docs = attachedDocs(d).map(x => `${x.code} ${x.reference}`).join(', ');
  if (docs) add('ok', `Scans to attach in ASYCUDA's Attach tab: ${docs}`);
}
function entryProcedureChecks(d, add) {
  const P = d.procedure || {};
  if (P.asked === 'yes' && !P.cpc) add('stop', 'You said there is an exemption or concession: choose its procedure code in the Procedure section', { go: 'procedure' });
  if (!P.cpc) return;
  const code = `${P.cpc} ${P.add || '000'}`;
  if (!validCpc(P.cpc, P.add || '000')) return add('stop', `Procedure ${code} isn't on Customs' procedure code list`, { go: 'procedure' });
  if (code === '4000 000') return;
  const r = rules()[code] || {};
  const wh = warehouseRegime(d);
  if (wh.intoWarehouse) {
    add('ok', `Procedure ${code}: ${r.description || 'warehousing'} — this is an IM7 (general procedure 7). The duty is worked out so the bond's duty-at-risk is known, but nothing is payable now; it is assessed when the goods leave on a WH4 (4070).`);
    if (!wh.warehouse) add('stop', 'IM7 needs the bonded warehouse identification (box 49)', { fix: { path: 'procedure.warehouse', label: 'Bonded warehouse code (box 49)', text: true }, go: 'procedure' });
    else add('ok', `Bonded warehouse ${wh.warehouse} (box 49)`);
    return;
  }
  if (wh.exWarehouse) {
    add('ok', `Procedure ${code}: ${r.description || 'ex-warehouse'} — this is a WH4 removal (general procedure 4, previous regime 70). Duty is assessed and payable now, drawn from the IM7 that put the goods into bond.`);
    if (!wh.previousDoc) add('stop', 'WH4 needs the IM7 it draws from, cited as the previous document (office, year, serial and number of the warehousing entry)', { fix: { path: 'procedure.previousDoc', label: 'Previous IM7 (e.g. VCKTN 2026 C 1234)', text: true }, go: 'procedure' });
    else add('ok', `Draws down IM7 ${wh.previousDoc}${wh.warehouse ? ` from warehouse ${wh.warehouse}` : ''}`);
    return;
  }
  add('ok', `Procedure ${code}: ${r.description || ''}`);
  if (needsRef(code) && !P.ref) add('stop', `${code} needs the approval reference (Cabinet decision, order, permit or concession letter number)`, { fix: { path: 'procedure.ref', label: 'Approval reference', text: true }, go: 'procedure' });
  if (needsRef(code) && P.ref && !(d.approvals || []).some(a => norm(a.reference) === norm(P.ref))) add('check', `Approval ${P.ref} isn't among the documents read: Customs will ask for it`, { go: 'docs', ack: 'It will be presented' });
  const hasRelief = reliefFor(d, 0) || (d.items || []).some((_, i) => reliefFor(d, i));
  if (isConcession(code) && !hasRelief) add('stop', `What ${code} relieves isn't known from the law: enter the percentage and the taxes from the approval`, { go: 'procedure' });
  if (r.confidence === 'law' && hasRelief && (r.relief || {}).ICD && !(r.relief || {}).CSC && !(r.payable || []).includes('CSC')) add('ok', `${code}: relieves ${r.relief_text}; CSC is charged in full. Customs' exemptions and concessions list (CET conditional duty exemptions) relieves duty only; CSC relief needs an approval or procedure code that names CSC`);
  if (/all taxes/i.test(r.description || '') && !/csc/i.test(r.description || '')) add('check', `${code} says "all taxes": CSC is kept payable until confirmed`, { id: 'alltax', ack: 'Confirmed' });
  if (r.approver) add('check', `${code} is granted by: ${r.approver}. Make sure the approval names this importer and these goods`, { id: 'approver', ack: 'Approval checked' });
  if (r.conditions && r.confidence === 'law') add('check', `${code} conditions: ${String(r.conditions).slice(0, 260)}${r.conditions.length > 260 ? '…' : ''}`, { id: 'cond', ack: 'Conditions met' });
  for (const n of String(r.notes || '').split('; ').filter(n => /only for|not for private|one motor vehicle|surcharge|4 years|re-?export|bond|link to/i.test(n))) add('check', `${code}: ${n}`, { ack: 'Noted' });
  const partial = Object.values(hasRelief || {}).some(v => v > 0 && v < 100);
  if (partial) add('check', `${code} is a partial relief: Green Lane works each tax out in full and takes off the relieved share; ASYCUDA's assessment is the official figure`, { id: 'partial', ack: 'Understood' });
  if (code === '4700 P10') add('check', 'Returning national vehicle: the vehicle surcharge is payable in full if it is over 4 years old — not yet worked out by Green Lane', { id: 'vsur', ack: 'Will be added in ASYCUDA' });
}
// A negative invoice line (discount, credit) is not an item: it comes off the value as a deduction.
function foldDiscounts(d) {
  const L = (d.invoice || {}).lines || [];
  if (!L.some(l => (num(l.amount) || 0) < 0)) return d;
  const keep = [], items = []; let neg = 0;
  L.forEach((l, i) => { if ((num(l.amount) || 0) < 0) neg += Math.abs(num(l.amount)); else { keep.push(l); items.push((d.items || [])[i]); } });
  const ch = { ...(d.invoice.charges || {}) }; ch.discount = r2(Math.abs(num(ch.discount) || 0) + neg);
  return { ...d, _negLines: r2(neg), invoice: { ...d.invoice, lines: keep, charges: ch, subtotal: null }, items: (d.items || []).length ? items : [] };
}
// Several invoices on one waybill (consolidated cargo): each invoice's own extras — packing, its freight and inland lines,
// other costs, less its discount — ride on that invoice's goods only, as brokers' valuation worksheets do. The waybill's
// freight and the insurance are then shared over every item by value (ASYCUDA's apportionment per value).
const PART_KEYS = ['external_freight', 'internal_freight', 'other', 'insurance'];
function foldParts(d) {
  const inv = d.invoice || {}, parts = inv.parts || [];
  if (parts.length < 2) return d;
  const curs = [...new Set(parts.map(p => String(p.currency || inv.currency || '').toUpperCase()).filter(Boolean))];
  const L = (inv.lines || []).map(l => ({ ...l })), info = [];
  parts.forEach((p, k) => {
    const idx = L.map((l, i) => ((l.part ?? 0) === k ? i : -1)).filter(i => i >= 0);
    const ch = p.charges || {}, extra = r2(PART_KEYS.reduce((s, key) => s + (num(ch[key]) || 0), 0) - Math.abs(num(ch.discount) || 0));
    const sum = idx.reduce((s, i) => s + (num(L[i].amount) || 0), 0);
    if (extra && sum > 0) { let left = extra;
      idx.forEach((i, j) => { const add = j === idx.length - 1 ? r2(left) : r2(extra * (num(L[i].amount) || 0) / sum); left = r2(left - add);
        L[i].invoice_amount = num(L[i].amount); L[i].amount = r2((num(L[i].amount) || 0) + add); L[i].unit_price = null; }); }
    info.push({ number: p.number || `invoice ${k + 1}`, lines: idx.length, extra, goods: r2(sum) });
  });
  return { ...d, _parts: { info, currencies: curs }, invoice: { ...inv, lines: L, subtotal: null } };
}
function prepare(d) {
  d = foldDiscounts(foldParts(d));
  const { checks: c, costs } = checks(d);
  const ready = (d.items || []).length === ((d.invoice || {}).lines || []).length && (d.items || []).every(it => it.code && line(it.code));
  if (!ready || !num(d.exchangeRate)) {
    // say exactly what's holding the duty back, instead of just greying out the buttons
    const L = (d.invoice || {}).lines || [], I = d.items || [];
    if (!I.length && L.length) c.push({ level: 'stop', msg: 'No tariff lines yet: press "Suggest tariff lines" (step 3)', go: 'classify' });
    else L.forEach((l, i) => { const it = I[i]; if (!it || !it.code) c.push({ level: 'stop', msg: `Line ${i + 1} (${String(l.description || '').slice(0, 50)}) has no tariff line yet: press "Suggest tariff lines" again, or Change on that line`, go: I.length > i ? 'line' + i : 'classify' }); else if (!line(it.code)) c.push({ level: 'stop', msg: `Line ${i + 1}: ${it.code} isn't in the SVG tariff — use Change to pick a valid line`, go: 'line' + i }); });
    let sad = null; try { const e0 = toEntry(d, costs); sad = { ...e0, items: undefined }; } catch (e) {}
    return { checks: c, costs, ready: false, stops: c.filter(x => x.level === 'stop').length, sad };
  }
  const entry = toEntry(d, costs);
  const { xml, assessment } = buildSadXml(entry, 'asycuda');
  // the older layout (UNCTAD's published description) stays selectable until an SVG export settles which ASYCUDA accepts
  const xmlUnctad = buildSadXml(entry, 'unctad').xml;
  // what-if for each alternative
  assessment.items.forEach((it, i) => {
    const alt = (d.items[i] || {}).alternative; const T = alt && line(alt);
    if (T) { const b = assessItem(entry, { ...it, dutyRate: T.duty / 100, vatRate: (T.vat ?? 16) / 100, cscRate: (T.csc ?? 6) / 100, costsXCD: it.assessment.costsXCD }); it.altTotal = b.total; it.altCode = alt; }
  });
  // the declaration's general boxes as Green Lane fills them, for the ASYCUDA-style screen
  return { checks: c, costs, ready: true, assessment, xml, xmlUnctad, stops: c.filter(x => x.level === 'stop').length, sad: { ...entry, items: undefined } };
}

function note(d, i) {
  const l = ((d.invoice || {}).lines || [])[i] || {}; const it = (d.items || [])[i] || {}; const T = line(it.code) || {}; const A = it.alternative && line(it.alternative);
  return [
    'TARIFF CLASSIFICATION NOTE (prepared with Green Lane)',
    `Goods: ${l.description}`, `Origin: ${l.origin || '-'}   Quantity: ${l.quantity} ${l.unit || ''}`,
    `Declared line: ${it.code} — ${T.desc} (duty ${T.duty}%, CSC ${T.csc}%, VAT ${T.vat}%)`,
    `Reasoning: ${it.reason || '-'}`,
    (it.answers || []).length ? 'Facts given by the broker: ' + it.answers.map(a => `${a.q} ${a.a}`).join(' / ') : '',
    A ? `Alternative considered: ${it.alternative} — ${A.desc} (duty ${A.duty}%). ${it.alt_reason || ''}` : '',
    'Basis: WCO Harmonized System 2022, General Rules of Interpretation, and the SVG Customs HS 2022 tariff with rates.',
  ].filter(Boolean).join('\n');
}

// Tariff search for words the SVG tariff text doesn't use ("soil", "potting mix", "phone case"):
// the AI names the HS 2022 subheadings, and we list SVG's lines under them.
async function searchHeadings(q) {
  const a = (await askJSON('You are a customs tariff specialist (HS 2022). Given a search phrase for goods, list the HS 2022 six-digit subheadings where such goods are most likely classified, most likely first. Reply JSON only.',
    [{ type: 'text', text: `Search: "${String(q).slice(0, 120)}"\nJSON: {"headings":[{"hs6":"######","label":"official-style heading text, short","why":"when this applies, few words"}]} (max 6)` }], { maxTokens: 700, ms: 12000 }));
  return (a.headings || []).map(h => ({ ...h, hs6: String(h.hs6 || '').replace(/\D/g, '').slice(0, 6) })).filter(h => h.hs6.length === 6).map(h => ({ ...h, lines: linesUnder(h.hs6) })).filter(h => h.lines.length);
}

// Searching procedure codes the way brokers type: UK or US spelling, plurals, Customs' abbreviations ("Hot:", "Agr:", "I. DUTY")
const ABBR = { 'agr:': 'agriculture agricultural farm', 'hot:': 'hotel hotels aid', 'tou:': 'tourism tourist', 'edu:': 'education school', 'gov:': 'government', 'fish:': 'fishing fisheries fisher', 'fsh:': 'fishing fisheries fisher', 'dip:': 'diplomatic embassy', 'mil:': 'military army', 'ind:': 'industry industrial factory', 'shp:': 'shipping ship', 'air:': 'aircraft airline aviation', 'health:': 'health medical hospital', 'hlth:': 'health medical hospital' };
const stem = (w) => w.toLowerCase().replace(/isation/g, 'ization').replace(/is(e|er|ers|ing|ed)\b/g, 'iz$1').replace(/our\b/g, 'or').replace(/ies$/, 'y').replace(/(ch|sh|ss|x)es$/, '$1').replace(/([^s])s$/, '$1').replace(/[^a-z0-9%]/g, '');
const SYN = { boat: ['boat', 'vessel', 'pirogue'], vessel: ['vessel', 'boat', 'pirogue'], car: ['vehicle', 'car'], vehicle: ['vehicle', 'car', 'bus'], duty: ['duty'], church: ['church', 'religio'], school: ['school', 'educ'], hospital: ['hospital', 'health', 'medical'], farmer: ['farmer', 'agricultur', 'agr'], embassy: ['embassy', 'diplomatic', 'consulate'] };
const matches = (text, w) => (SYN[w] || [w]).some(x => text.includes(x));
const searchWords = (q) => String(q || '').toLowerCase().replace(/[.,;:()]/g, ' ').split(/\s+/).filter(Boolean).map(stem).filter(w => w && !['of', 'the', 'and', 'for', 'on', 'in'].includes(w));
const searchText = (r) => { const head = (String(r.description).match(/^\s*(\w+:)/) || [])[1]; const raw = `${r.code} ${r.cpc}${r.add} ${r.description} ${head ? ABBR[head.toLowerCase()] || '' : ''} ${r.relief_text} ${r.regime} ${r.route}`.replace(/\bi\.?\s?duty\b|\bimp\.?\s?duty\b|\bicd\b/gi, 'import duty');
  return ' ' + raw.toLowerCase().replace(/[.,;:()&\/-]/g, ' ').split(/\s+/).map(stem).join(' ') + ' '; };
const importerKey = (name) => { const k = nameKey(name); return k ? 'proc/' + k.slice(0, 60) : null; };
// Savings check: the legal savings this entry may be entitled to, each worked out by re-running the duty with it applied.
// Nothing is applied here: the broker accepts each one, and what was claimed is kept on the entry with its basis.
// Never a cheaper tariff line the goods don't fit: only the alternative the classification itself found plausible.
function savings(d) {
  const base = prepare(d); if (!base.assessment) return { items: [], total: 0, ready: false };
  const due = base.assessment.totalDue, cur = (d.invoice || {}).currency || '', L = (d.invoice || {}).lines || [], out = [];
  const clone = () => JSON.parse(JSON.stringify(d)), saved = d2 => { const p = prepare(d2); return p.assessment ? r2(due - p.assessment.totalDue) : 0; };
  const done = new Set(((d.savings || []).filter(x => x.status)).map(x => x.id));
  L.forEach((l, i) => {
    const it = (d.items || [])[i] || {}, T = line(it.code), o = String(l.origin || '').toUpperCase(); if (!T) return;
    // origin: CARICOM goods duty-free, EU goods at the EPA rate, with the certificate
    if (!(d.acks || {})['pref' + i] && T.duty > 0 && !(T.order && (T.caricomOnly || T.thirdCountry)) && (CARICOM.has(o) || (EU.has(o) && T.epa !== null && T.epa !== undefined && T.epa < T.duty))) {
      const mdc = CARICOM.has(o) && linesUnder(it.code.slice(0, 8)).find(x => x && /mdc/i.test(x.desc) && x.code !== it.code);
      const d2 = clone(); if (mdc) d2.items[i] = { ...d2.items[i], code: mdc.code }; else (d2.acks = d2.acks || {})['pref' + i] = true;
      const sv = saved(d2), caricom = CARICOM.has(o);
      if (sv > 0) out.push({ id: 'origin' + i, kind: 'origin', line: i, save: sv, title: `Line ${i + 1}: ${caricom ? 'CARICOM' : 'EU'} origin (${o})`,
        detail: mdc ? `${l.description}: with a CARICOM certificate of origin it goes on the CARICOM line ${mdc.code} (${mdc.duty}% duty instead of ${T.duty}%).` : caricom ? `${l.description} is duty-free with a CARICOM certificate of origin (or a CARICOM invoice declaration). CSC and VAT are still payable.` : `${l.description}: EPA rate ${T.epa}% instead of ${T.duty}% with an EUR.1 or an origin declaration on the invoice.`,
        needs: caricom ? 'CARICOM certificate of origin' : 'EUR.1 or origin declaration', apply: mdc ? { set: [[`items.${i}.code`, mdc.code]] } : { ack: 'pref' + i }, accept: caricom ? 'Certificate supplied: claim it' : 'Proof of origin supplied: claim it' });
    }
    // borderline goods: the alternative line the classification itself found plausible, when it carries less duty
    const A = it.alternative && line(it.alternative);
    if (A && it.alternative !== it.code) { const d2 = clone(); d2.items[i] = { ...d2.items[i], code: it.alternative }; const sv = saved(d2);
      if (sv > 0) out.push({ id: 'alt' + i + '_' + it.alternative, kind: 'alternative', line: i, save: sv, title: `Line ${i + 1}: these goods may also fit ${it.alternative}`,
        detail: `${l.description}: ${it.alternative} (${A.desc}, ${A.duty}% duty) instead of ${it.code} (${T.desc}, ${T.duty}%). Why both may fit: ${it.alt_reason || 'the classification found it a reasonable reading of the tariff'}. Use it only if the goods truly fit its description: the reason is kept with the entry.`,
        apply: { set: [[`items.${i}.code`, it.alternative], [`items.${i}.source`, 'broker'], [`items.${i}.reason`, `Lower-duty line chosen by the broker. ${it.alt_reason || ''}`.trim()]] }, accept: `Use ${it.alternative}: the goods fit it`, needsReason: true }); }
  });
  // a line that names several kinds of goods ("assorted…", "pots, knives and containers") under one tariff line: if they aren't a
  // retail set, each kind is classified on its own, and any at a lower rate pay less. Only where the line carries duty.
  const RETAIL_SET = /\b(gift set|set in (a )?(box|case|tin)|presentation (box|case|set)|\d+\s*-?\s*(pc|pcs|piece)s?\s+set|retail set|starter set)\b/i;
  const MIXED = /\b(assorted|various|mixed|miscellaneous|misc|lot of|bundle|combo|kit)\b/i;
  L.forEach((l, i) => {
    const it = (d.items || [])[i] || {}, T = line(it.code), desc = String(l.description || ''); if (!T || !(T.duty > 0) || RETAIL_SET.test(desc) || l.split_from) return;
    const parts = desc.split(/\s*(?:,|;|\+|&|\band\b|\bw\/|\bwith\b|\bplus\b)\s*/i).map(x => x.trim()).filter(x => /[a-z]{3,}/i.test(x));
    const listed = parts.length >= 2 && new Set(parts.map(x => x.toLowerCase().replace(/[^a-z]/g, '').slice(0, 5))).size >= 2;
    if (!listed && !MIXED.test(desc)) return;
    const A = it.alternative && line(it.alternative); let sv = null;
    if (A && A.duty < T.duty && it.alternative.slice(0, 4) !== it.code.slice(0, 4)) { const d2 = clone(); d2.items[i] = { ...d2.items[i], code: it.alternative }; sv = saved(d2); }
    out.push({ id: 'mixed' + i, kind: 'mixed', line: i, save: sv && sv > 0 ? sv : null, upTo: true, notInTotal: true, title: `Line ${i + 1} may be several kinds of goods`,
      detail: `"${desc.slice(0, 90)}" is entered as one line under ${it.code} (${T.duty}% duty). If these goods aren't a set packed and sold together, each kind is classified on its own, and any at a lower rate pay less.${A && sv > 0 ? ` For example ${it.alternative} (${A.desc}) is ${A.duty}%.` : ''} Ask the supplier or the packing list for the price of each kind, then split the line.`,
      needs: 'the price of each kind of goods', apply: { split: i, parts: listed ? parts.slice(0, 6) : [] }, accept: 'Split this line' });
  });

  const inv = d.invoice || {}, ch = inv.charges || {}, sum = L.reduce((s, l) => s + (num(l.amount) || 0), 0) + ['external_freight', 'internal_freight', 'insurance', 'other'].reduce((s, k) => s + (num(ch[k]) || 0), 0) - Math.abs(num(ch.discount) || 0);
  if (!(inv.parts || []).length && num(inv.total) > 0 && sum - num(inv.total) > 0.05) { const gap = r2(sum - num(inv.total)), d2 = clone(); d2.invoice.charges = { ...(d2.invoice.charges || {}), discount: r2(Math.abs(num(ch.discount) || 0) + gap) }; const sv = saved(d2);
    if (sv > 0) out.push({ id: 'discount', kind: 'discount', save: sv, title: `Invoice total is ${cur} ${gap.toFixed(2)} less than its lines and charges`, detail: `The invoice total (${cur} ${num(inv.total).toFixed(2)}) is below its lines and charges (${cur} ${r2(sum).toFixed(2)}). If that difference is a discount the importer actually got, it comes off the customs value.`, apply: { set: [['invoice.charges.discount', r2(Math.abs(num(ch.discount) || 0) + gap)]] }, accept: 'It is a discount: deduct it' }); }
  // insurance: 1% is charged when none is declared; the premium actually paid is often less
  const ins = ((base.costs || {}).inInvoice || base.costs || {}).insurance, insPaid = num((d.overrides || {}).insurance) ?? num(ch.insurance) ?? num((d.transport || {}).insurance);
  if (insPaid === null && ins > 0) { const d2 = clone(); d2.overrides = { ...(d2.overrides || {}), insurance: 0.01 }; const most = saved(d2);
    if (most > 0.5) out.push({ id: 'insurance', kind: 'insurance', save: most, upTo: true, title: `Insurance is estimated at 1% (${cur} ${ins.toFixed(2)})`, detail: `No insurance is declared, so Customs' 1% of the C&F value is charged. If the forwarder or shipper paid a premium, declare that figure instead (with its proof). Saves up to the amount shown, if far less was paid.`, apply: { fix: { path: 'overrides.insurance', label: `Insurance actually paid (${cur})` } }, accept: 'Enter the premium paid' }); }
  // a concession this importer has used before, where this entry has none
  if (d._remembered && d._remembered.code && !(d.procedure || {}).cpc) out.push({ id: 'concession', kind: 'concession', save: null, title: `${(inv.buyer || {}).name || 'This importer'} used procedure ${d._remembered.code} before`, detail: `A previous entry for this importer went under ${d._remembered.code}${d._remembered.ref ? ` (approval ${d._remembered.ref})` : ''}. If the approval covers these goods, it relieves duty on this entry too.`, apply: { go: 'procedure' }, accept: 'Go to procedure' });
  // where a line looks like several kinds of goods, moving the whole line to another heading isn't the answer: splitting it is
  const mixedLines = new Set(out.filter(x => x.kind === 'mixed').map(x => x.line));
  const items = out.filter(x => !done.has(x.id) && !(x.kind === 'alternative' && mixedLines.has(x.line) && String(((d.items || [])[x.line] || {}).alternative || '').slice(0, 4) !== String(((d.items || [])[x.line] || {}).code || '').slice(0, 4))).sort((a, b) => (b.save || 0) - (a.save || 0));
  return { items, total: r2(items.filter(x => !x.notInTotal).reduce((s, x) => s + (x.save || 0), 0)), totalDue: due, claimed: (d.savings || []).filter(x => x.status === 'claimed'), ready: true };
}
// What was sent to ASYCUDA, kept so a Customs query can be answered: the figures per item, and the file itself.
function snapshotOf(d, p) {
  const inv = d.invoice || {}, a = p.assessment || { items: [] };
  return { at: new Date().toISOString(), totalDue: a.totalDue ?? null, invoice: inv.number || '', consigneeCode: consigneeCodeOf(d) || '', currency: inv.currency || '', rate: num(d.exchangeRate),
    procedure: d.procedure && d.procedure.cpc ? `${d.procedure.cpc} ${d.procedure.add || '000'}` : '4000 000',
    items: a.items.map((it, i) => ({ n: i + 1, desc: String(((inv.lines || [])[i] || {}).description || it.description || '').slice(0, 80), code: `${it.hs || ''}${it.hsPrecision || ''}`, procedure: `${it.cpc || '4000'} ${it.nationalProcedure || '000'}`,
      origin: it.origin || '', value: r2(it.assessment.customsValue || 0), taxes: Object.fromEntries((it.assessment.taxes || []).map(t => [t.type, r2(t.amount)])), total: r2(it.assessment.total || 0) })),
    xml: p.xml || null };
}
function currencies() { try { return dataFile('currencies.json').codes || {}; } catch (e) { return {}; } }
module.exports = { askJSON, metered, meterHere, usdOf, PRICE, caricomGroup, caricomRate, currencies, savings, snapshotOf, foldParts, consigneeCodeOf, loadingPlace, LOCATION_NAMES, packInfo, locationToLearn, locCode, SEED_LOCATIONS, matches, searchWords, searchText, importerKey, suggestProcedure, rules, procFor, reliefFor, chargeKind, sortCharges, codes, cpcList, validCpc, pkgCode, hsDesc, searchHeadings, MODEL, tariff, line, linesUnder, store, memKey, authed, readDocuments, readManifest, sheetChunks, classifyA, classifyB, checks, prepare, note, r2 };
