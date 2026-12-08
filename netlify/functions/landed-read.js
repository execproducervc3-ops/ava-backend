// Landed: read an item from a pasted link or a screenshot, then find its St Vincent tariff line.
//   read:     link -> the page's own product data (Open Graph, JSON-LD) -> AI; screenshot -> AI (vision)
//   classify: Green Lane's two-stage classifier (HS 2022 subheading, then the SVG national line)
// Each step is one short call so nothing runs past Netlify's time limit.
const gl = require('./greenlane-core');

const READ_SYSTEM = `You read online shopping pages, carts, order confirmations and vehicle export listings for someone in St Vincent and the Grenadines who wants to know what the goods will cost once landed. Extract only what is shown; never invent a price. Reply with JSON only.`;
const SHAPE = `{"store":"store or site name, or null",
"kind":"goods" or "vehicle",
"currency":"USD, XCD, GBP, EUR, CAD... as shown (a bare $ on Shein, Amazon, Temu, eBay, BE FORWARD is USD)",
"items":[{"description":"what the item is, in plain words, with material if shown (e.g. women's cotton dress, silicone phone case)","unit_price":0.00,"quantity":1,"est_weight_lb":0.0,"wearable":true or false,"photo":null or {"shot":1,"box":[left,top,right,bottom]}}],
"shipping_shown":0.00 or null (shipping charged by the store, in the same currency),
"vehicle":null or {"make_model":"...","year":2019,"engine_cc":1490,"fuel":"Petrol|Diesel|Hybrid(Petrol)|Hybrid(Diesel)|Electric","seats":5,"fob_usd":0,"total_usd":0 or null,"total_to":"destination port of the total price, or null"},
"note":"anything unclear, short, or null"}
Rules: unit_price is the price actually charged per item after any sale price shown (not the crossed-out price). quantity from the cart or 1. est_weight_lb is your estimate of one item's shipping weight in pounds including packaging. For a vehicle: fob_usd is the car's own price; total_usd is the delivered (CIF/C&F) total if shown.
wearable is true only for clothing worn on the body (tops, shirts, dresses, skirts, trousers, shorts, jackets, jumpsuits, swimwear, lingerie sets), false for shoes, bags, jewellery, wigs and everything else.
photo: only when reading screenshots. Where the item's own product picture appears, give the screenshot number (1 = first) and the picture's box as fractions of that screenshot's width and height (0 to 1), tight around the product picture only, not text or buttons. If the item has no picture shown, null.`;

const strip = (s) => String(s || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// The page's own product facts: Open Graph / product meta tags and JSON-LD Product data, then visible text.
function pageFacts(html) {
  const meta = {};
  for (const m of html.matchAll(/<meta\s+[^>]*(?:property|name|itemprop)=["']([^"']+)["'][^>]*content=["']([^"']*)["'][^>]*>/gi)) meta[m[1].toLowerCase()] = m[2];
  for (const m of html.matchAll(/<meta\s+[^>]*content=["']([^"']*)["'][^>]*(?:property|name|itemprop)=["']([^"']+)["'][^>]*>/gi)) meta[m[2].toLowerCase()] = meta[m[2].toLowerCase()] || m[1];
  const keep = Object.fromEntries(Object.entries(meta).filter(([k]) => /^(og:|product:|twitter:(title|description|data)|price|description|title)/.test(k)).slice(0, 30));
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).filter((t) => /Product|Offer|Vehicle|price/i.test(t)).join('\n').slice(0, 6000);
  const title = strip((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
  return { title, meta: keep, ld, text: strip(html).slice(0, 6000), image: pageImage(meta, ld) };
}

// The page's own product picture (Open Graph, Twitter card or JSON-LD), shown as a thumbnail. https only.
function pageImage(meta, ld) {
  let src = meta['og:image:secure_url'] || meta['og:image'] || meta['twitter:image'] || meta['twitter:image:src'] || '';
  if (!src && ld) { const m = /"image"\s*:\s*(?:\[\s*)?(?:\{[^}]*?"url"\s*:\s*)?"([^"]+)"/.exec(ld); if (m) src = m[1]; }
  src = String(src).replace(/&amp;/g, '&').trim();
  if (src.startsWith('//')) src = 'https:' + src;
  return /^https:\/\/[^\s"'<>]{4,1000}$/.test(src) ? src : null;
}

async function fetchLink(url) {
  let u;
  try { u = new URL(String(url).trim()); } catch (e) { return { error: 'That doesn\'t look like a link.' }; }
  if (!/^https?:$/.test(u.protocol) || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[)/.test(u.hostname)) return { error: 'That link can\'t be opened.' };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(u.href, { signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LandedSVG/0.1; +https://askvincy.com/landed)', Accept: 'text/html', 'Accept-Language': 'en' } });
    const html = (await r.text()).slice(0, 1500000);
    const f = pageFacts(html);
    const useful = r.ok && (f.ld || f.meta['og:title'] || f.meta['product:price:amount'] || /\$\s?\d/.test(f.text));
    if (!useful) return { blocked: true, status: r.status, host: u.hostname };
    return { facts: f, host: u.hostname };
  } catch (e) { return { blocked: true, status: 0, host: u.hostname }; }
  finally { clearTimeout(t); }
}

async function readLink(url) {
  const f = await fetchLink(url);
  if (f.error || f.blocked) return f;
  const r = await gl.askJSON(READ_SYSTEM, [{ type: 'text', text: `Page at ${f.host}:\nTITLE: ${f.facts.title}\nMETA: ${JSON.stringify(f.facts.meta)}\nJSON-LD: ${f.facts.ld}\nTEXT: ${f.facts.text}\n\nJSON: ${SHAPE}` }], { maxTokens: 1500, ms: 15000 });
  const out = { ...r, from: 'link', host: f.host };
  if (f.facts.image && Array.isArray(out.items)) out.items = out.items.map((it, i) => (i === 0 && it ? { ...it, image_url: f.facts.image } : it));
  return out;
}

// One or more screenshots (up to 8): a long cart scrolled over several screens, or items from different pages.
async function readImages(list) {
  const imgs = list.slice(0, 8).filter((im) => im && im.data);
  const content = [];
  imgs.forEach((im, i) => {
    const mt = /^image\/(png|jpeg|webp|gif)$/.test(im.type || '') ? im.type : 'image/jpeg';
    if (imgs.length > 1) content.push({ type: 'text', text: `Screenshot ${i + 1} of ${imgs.length}:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: mt, data: String(im.data) } });
  });
  const many = imgs.length > 1
    ? `Read these ${imgs.length} screenshots together as one order. They may be the same cart scrolled, so an item that appears in more than one screenshot (same name, price and options) is listed ONCE with its quantity, not added again. Different items from different screenshots are all listed.`
    : 'Read this screenshot.';
  const r = await gl.askJSON(READ_SYSTEM, [...content, { type: 'text', text: `${many}\nJSON: ${SHAPE}` }], { maxTokens: 2500, ms: 22000 });
  return { ...r, from: imgs.length > 1 ? 'screenshots' : 'screenshot', screenshots: imgs.length };
}
const readImage = (data, type) => readImages([{ data, type }]);

// Green Lane's classifier in two calls (each well inside Netlify's time limit):
//   classifyA(items) -> HS 2022 subheading and SVG candidate lines for each item
//   classifyB(items with stageA) -> the SVG line
const clean = (items) => items.slice(0, 8).map((it) => ({ description: String(it.description || '').slice(0, 200), unit_price: it.unit_price, quantity: it.quantity }));
async function classifyA(items) {
  const list = clean(items);
  const a = await gl.classifyA(list, async () => null);
  return list.map((it, i) => ({ ...it, stageA: (a[i] && a[i].stageA) || null }));
}
async function classifyB(items) {
  const list = items.slice(0, 8).map((it) => ({ ...clean([it])[0], stageA: it.stageA && Array.isArray(it.stageA.candidates) ? { reason: String(it.stageA.reason || '').slice(0, 400), facts_needed: [], candidates: it.stageA.candidates.slice(0, 45).filter((c) => gl.line(c.code)).map((c) => ({ code: c.code, desc: gl.line(c.code).desc, hs: gl.line(c.code).hs, duty: gl.line(c.code).duty, vat: gl.line(c.code).vat })) } : null }));
  const todo = list.filter((x) => x.stageA && x.stageA.candidates.length);
  const b = todo.length ? await gl.classifyB(todo) : [];
  return list.map((it) => {
    const k = todo.indexOf(it), pickd = k >= 0 ? b[k] : null, L = pickd && pickd.code ? gl.line(pickd.code) : null;
    return L ? { code: L.code, desc: L.desc, hs: L.hs, duty: L.duty, excise: L.excise, exciseKind: L.exciseKind, csc: L.csc, vat: L.vat, dbl: L.dbl, reason: pickd.reason, confidence: pickd.confidence } : null;
  });
}
async function classify(items) { return classifyB(await classifyA(items)); }

module.exports = { pageImage, readLink, readImage, readImages, classify, classifyA, classifyB, pageFacts, fetchLink };
