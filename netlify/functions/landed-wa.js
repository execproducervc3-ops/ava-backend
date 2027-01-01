// WhatsApp photos for Landed: someone sends a screenshot or photo of an item with its price, and Ava answers with the landed cost.
// No AI chat turn is used (the picture read is the only AI call), so the reply fits Twilio's 15 s window.
// The picture is read once and never stored; only the item, price and estimated weight are kept for a few minutes so the person can correct the weight.
const C = require('./landed-chat');
const MAX_BYTES = 4 * 1024 * 1024, WEIGHT = /^\s*(\d+(?:\.\d+)?)\s*(?:lb|lbs|pound|pounds)?\s*[.!]?\s*$/i;
const HOWTO = 'For the best estimate, send a screenshot that shows the item and its price, and put anything the picture does not show in the caption: the package weight in lb and the forwarder. For a car, show or write the price, year, engine size in cc, fuel, and the shipping cost to Kingstown. Or just type it. 🦜';
const KEEP_MS = 30 * 60000, PHOTOS_PER_DAY = 10;

// Twilio's media addresses only: https, twilio.com or twiliocdn.com.
function twilioMedia(u) {
  try { const x = new URL(String(u)); return x.protocol === 'https:' && /(^|\.)(twilio\.com|twiliocdn\.com)$/.test(x.hostname); } catch (e) { return false; }
}

async function download(url, auth, type) {
  if (!twilioMedia(url)) return { error: 'bad address' };
  const ct = String(type || '').toLowerCase();
  if (!/^image\/(jpeg|png|webp)$/.test(ct)) return { error: 'type' };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch(url, { headers: { Authorization: auth }, signal: ctl.signal, redirect: 'follow' });
    if (!r.ok) return { error: 'fetch' };
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) return { error: 'big' };
    return { data: buf.toString('base64'), type: ct };
  } catch (e) { return { error: 'fetch' }; } finally { clearTimeout(t); }
}

const usd = (x) => 'US$' + Number(x).toFixed(2);
function describe(items) { return items.map((i) => `${i.quantity > 1 ? i.quantity + ' x ' : ''}${i.description} at ${i.currency === 'XCD' ? 'EC$' : 'US$'}${Number(i.unit_price).toFixed(2)}`).join('; '); }

function estimateItems(items, weights, forwarder) {
  const out = [];
  items.forEach((it, k) => {
    const lines = C.goodsEstimate({ description: it.description, unit_price: it.unit_price, quantity: it.quantity, currency: it.currency, weight_lb: weights[k], forwarder }).split('\n').slice(1);
    out.push((items.length > 1 ? `*${it.short_name || it.description}*\n` : '') + lines.filter((l) => !/^Forwarder rates are published/.test(l)).join('\n'));
  });
  return out.join('\n\n');
}

// reads the photo; returns { reply, landed } where landed is what to remember for a weight correction
async function fromPhoto({ url, type, auth, read, note }) {
  const img = await download(url, auth, type);
  if (img.error === 'type') return { reply: 'I can read photos or screenshots of an item with its price (JPEG, PNG or WebP). Send one, or type the item and price. 🦜' };
  if (img.error === 'big') return { reply: 'That picture is too big for me. Try a smaller screenshot, or type the item and price. 🦜' };
  if (img.error) return { reply: "I couldn't open that picture. Send it again, or type the item and price. 🦜" };
  let r; try { r = await read([{ data: img.data, type: img.type }], 7000, note ? String(note).slice(0, 300) : undefined); } catch (e) { r = null; }
  if (!r) return { reply: "I couldn't read that picture in time. Send it again, or type the item and price. 🦜" };
  if (r.kind === 'vehicle' || (r.vehicle && !(Array.isArray(r.items) && r.items.some((i) => Number(i.unit_price) > 0)))) return vehicleReply(r);
  const items = (Array.isArray(r.items) ? r.items : []).filter((i) => i && i.description && Number(i.unit_price) > 0).slice(0, 3)
    .map((i) => ({ description: String(i.description).slice(0, 120), short_name: i.short_name ? String(i.short_name).slice(0, 60) : null, unit_price: Number(i.unit_price), quantity: Math.max(1, Math.min(50, Number(i.quantity) || 1)), currency: String(r.currency || 'USD').toUpperCase(), est: Number(i.est_weight_lb) > 0 ? Number(i.est_weight_lb) : 1 }));
  if (!items.length) return { reply: "I couldn't find an item with a price in that picture. Send a clearer screenshot that shows the price, or add it in the caption. " + HOWTO };
  if (!items.every((i) => ['USD', 'XCD'].includes(i.currency))) return { reply: `That price is in ${items[0].currency}. I can only estimate from US$ or EC$ prices, so please send the US$ price. 🦜` };
  const weights = items.map((i) => i.est);
  const body = estimateItems(items, weights);
  const reply = `I read: ${describe(items)}.\n\n${body}\n\nI guessed the weight at ${weights.map((w) => w + ' lb').join(', ')}. Reply with the real package weight in lb and I'll redo it. This is an estimate: Customs sets the final amount. 🦜`;
  return { reply, landed: { items, at: Date.now() } };
}

// "VAT?" in the caption: read what the picture shows (an item, a shelf tag, a receipt line) and say what VAT it carries.
// Rates come from vat-core (Customs' tariff). Nothing here estimates weight or landed cost.
const VAT_NOTE = 'The sender wants to know the VAT on what is in this picture. List each item (up to 3) with its price and currency only if a price is visible; do not estimate weights.';
async function fromPhotoVat({ url, type, auth, read, note }) {
  const vat = require('./vat-core');
  const img = await download(url, auth, type);
  if (img.error === 'type') return { reply: 'I can read photos or screenshots (JPEG, PNG or WebP). Send one, or type the item. 🦜' };
  if (img.error === 'big') return { reply: 'That picture is too big for me. Try a smaller one, or type the item. 🦜' };
  if (img.error) return { reply: "I couldn't open that picture. Send it again, or type the item. 🦜" };
  let r; try { r = await read([{ data: img.data, type: img.type }], 7000, `${VAT_NOTE} ${note ? 'Caption: ' + String(note).slice(0, 200) : ''}`); } catch (e) { r = null; }
  if (!r) return { reply: "I couldn't read that picture in time. Send it again, or type the item. 🦜" };
  const items = (Array.isArray(r.items) ? r.items : []).filter((i) => i && (i.short_name || i.description)).slice(0, 3);
  if (!items.length) return { reply: "I couldn't tell what the item is from that picture. Send a clearer one, or type the item. 🦜" };
  const lines = items.map((i) => {
    const name = String(i.short_name || i.description).slice(0, 60);
    const price = Number(i.unit_price) > 0 ? Number(i.unit_price) : 0;
    const cur = String(i.currency || r.currency || '').toUpperCase();
    const c = vat.check({ item: String(i.short_name || i.description).slice(0, 80), price: cur === 'XCD' ? price : 0, price_includes_vat: true });
    let say;
    if (c.result === 'zero_rated') say = '0% VAT (zero-rated)';
    else if (c.result === 'single_rate') say = `${c.rate_percent}% VAT`;
    else if (c.result === 'mixed') say = `it depends on the exact product (${c.rates_found.join('% or ')}%)`;
    else say = "I couldn't match it to a tariff line";
    const sum = c.price && c.price.vat > 0 ? ` If EC$${price.toFixed(2)} includes VAT, the VAT in it is EC$${c.price.vat.toFixed(2)}.` : '';
    return `• ${name}: ${say}.${sum}`;
  });
  return { reply: `${lines.join('\n')}\n\nThat's the rate on Customs' tariff for imports. Rates can change and the Inland Revenue Department has the final word. 🦜` };
}

const FUELS = { petrol: 'petrol', gasoline: 'petrol', diesel: 'diesel', 'hybrid(petrol)': 'hybrid(petrol)', 'hybrid(diesel)': 'hybrid(diesel)', hybrid: 'hybrid(petrol)' };
const ASK = 'Type them, or send the picture again with them in the caption: price in US$, shipping to Kingstown in US$, year, engine size in cc and fuel (petrol, diesel or hybrid). 🦜';

// A vehicle listing: BE FORWARD style pages show price, year, engine size and fuel; a delivered total counts only if it is to Kingstown.
function vehicleReply(r) {
  const v = r.vehicle || {}; const n = (x) => (Number(x) > 0 ? Number(x) : null);
  const fuel = FUELS[String(v.fuel || '').toLowerCase().replace(/\s+/g, '')] || null;
  if (/electric/i.test(String(v.fuel || ''))) return { reply: "That's an electric vehicle, and its duty depends on battery size, which I can't estimate. A customs broker or Customs & Excise can. 🦜" };
  if (/pick.?up|truck|hilux|ranger|navara|l200|d-?max|canter|dyna|hiace|bongo|vanette|\bvan\b|nv\d{3}|caravan|NT\d{3}/i.test(String(v.make_model || '')))
    return { reply: `That looks like a truck, van or pick-up${v.make_model ? ' (' + v.make_model + ')' : ''}. Those are taxed by gross vehicle weight, not engine size. Type the price in US$, shipping to Kingstown in US$, the year, the fuel and the gross vehicle weight in tonnes (on the plate or in the listing) and I'll estimate it. 🦜` };
  const car = { fob_usd: n(v.fob_usd), year: n(v.year), engine_cc: n(v.engine_cc), fuel, seats: n(v.seats) || 5 };
  const toKingstown = /kingstown|st\.? ?vincent|saint vincent/i.test(String(v.total_to || ''));
  if (toKingstown && n(v.total_usd) && car.fob_usd) car.cif_usd = n(v.total_usd);
  const name = v.make_model ? `${v.year ? v.year + ' ' : ''}${v.make_model}` : 'the vehicle';
  const missing = [];
  if (!car.fob_usd) missing.push('the price in US$');
  if (!car.year) missing.push('the year');
  if (!car.engine_cc) missing.push('the engine size in cc');
  if (!car.fuel) missing.push('the fuel');
  if (missing.length) return { reply: `I read ${name}, but I couldn't see ${missing.join(', ')}. ${ASK}` };
  if (!car.cif_usd) return { reply: `I read ${name}: ${car.fob_usd.toLocaleString('en-US')} US$, ${car.year}, ${car.engine_cc} cc, ${car.fuel}. The price shown isn't delivered to Kingstown. Reply with the shipping to Kingstown in US$ (just the number) and I'll work it out. 🦜`, landed: { vehicle: car, at: Date.now() } };
  return { reply: finishVehicle(name, car) };
}

function finishVehicle(name, car) {
  const body = C.vehicle(car).split('\n').slice(1).join('\n');
  return `I read ${name}: US$${car.fob_usd.toLocaleString('en-US')} (CIF to Kingstown US$${(car.cif_usd || car.fob_usd + (car.freight_usd || 0)).toLocaleString('en-US')}), ${car.year}, ${car.engine_cc} cc, ${car.fuel}.\n\n${body}\n\nThis is an estimate: Customs sets the final amount. 🦜`;
}

// a number alone right after a vehicle photo that lacked shipping
function vehicleFollowUp(landed, text, now) {
  if (!landed || !landed.vehicle || (now || Date.now()) - (landed.at || 0) > KEEP_MS) return null;
  const m = /^\s*(?:us\$|\$)?\s*([\d,]+(?:\.\d+)?)\s*(?:usd|us\$)?\s*[.!]?\s*$/i.exec(String(text || '')); if (!m) return null;
  const ship = Number(m[1].replace(/,/g, '')); if (!(ship > 0 && ship < 20000)) return null;
  const car = { ...landed.vehicle, freight_usd: ship };
  return finishVehicle('the vehicle', car);
}

// a reply that is only a number (optionally "lb") right after a photo estimate
function weightFollowUp(landed, text, now) {
  if (!landed || !Array.isArray(landed.items) || (now || Date.now()) - (landed.at || 0) > KEEP_MS) return null;
  const m = WEIGHT.exec(String(text || '')); if (!m) return null;
  const w = Number(m[1]); if (!(w > 0 && w <= 150)) return null;
  const items = landed.items;
  const per = items.length > 1 ? items.map(() => w / items.length) : [w];
  return `With ${w} lb:\n\n${estimateItems(items, per)}\n\nThis is an estimate: Customs sets the final amount. 🦜`;
}

// A picture alone, or with an unrelated caption, is not assumed to be a shopping screenshot: AVA asks what to do with it.
// A caption that says what is wanted (VAT, landed cost, a price, a weight) goes straight through.
const ASK_PICTURE = 'Got your picture. What would you like me to do with it? For example: work out the landed cost, or check the VAT on it. \uD83E\uDD9C';
const VAT_RE = /\bvat\b/i;
const LANDED_RE = /\b(landed|duty|duties|customs|import|ship(?:ping)?|forwarder|how much|cost|price|total|weigh\w*|lbs?|pounds?)\b|[$\u20AC\u00A3]\s?\d|\d\s?(?:usd|xcd|ec\$)/i;
const askedFor = (t) => { t = String(t || ''); return VAT_RE.test(t) ? 'vat' : LANDED_RE.test(t) ? 'landed' : null; };

module.exports = { ASK_PICTURE, askedFor, HOWTO, fromPhoto, fromPhotoVat, weightFollowUp, vehicleFollowUp, vehicleReply, twilioMedia, download, PHOTOS_PER_DAY, KEEP_MS };
