// WhatsApp photos for Landed: someone sends a screenshot or photo of an item with its price, and Ava answers with the landed cost.
// No AI chat turn is used (the picture read is the only AI call), so the reply fits Twilio's 15 s window.
// The picture is read once and never stored; only the item, price and estimated weight are kept for a few minutes so the person can correct the weight.
const C = require('./landed-chat');
const MAX_BYTES = 4 * 1024 * 1024, WEIGHT = /^\s*(\d+(?:\.\d+)?)\s*(?:lb|lbs|pound|pounds)?\s*[.!]?\s*$/i;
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
async function fromPhoto({ url, type, auth, read }) {
  const img = await download(url, auth, type);
  if (img.error === 'type') return { reply: 'I can read photos or screenshots of an item with its price (JPEG, PNG or WebP). Send one, or type the item and price. 🦜' };
  if (img.error === 'big') return { reply: 'That picture is too big for me. Try a smaller screenshot, or type the item and price. 🦜' };
  if (img.error) return { reply: "I couldn't open that picture. Send it again, or type the item and price. 🦜" };
  let r; try { r = await read([{ data: img.data, type: img.type }], 7000); } catch (e) { r = null; }
  if (!r) return { reply: "I couldn't read that picture in time. Send it again, or type the item and price. 🦜" };
  if (r.kind === 'vehicle') return { reply: 'That looks like a vehicle. Type the price in US$, shipping in US$, the year, engine size in cc and fuel (petrol, diesel or hybrid), and I\'ll estimate the landed cost. 🦜' };
  const items = (Array.isArray(r.items) ? r.items : []).filter((i) => i && i.description && Number(i.unit_price) > 0).slice(0, 3)
    .map((i) => ({ description: String(i.description).slice(0, 120), short_name: i.short_name ? String(i.short_name).slice(0, 60) : null, unit_price: Number(i.unit_price), quantity: Math.max(1, Math.min(50, Number(i.quantity) || 1)), currency: String(r.currency || 'USD').toUpperCase(), est: Number(i.est_weight_lb) > 0 ? Number(i.est_weight_lb) : 1 }));
  if (!items.length) return { reply: "I couldn't find an item with a price in that picture. Send a clearer screenshot that shows the price, or type the item and price. 🦜" };
  if (!items.every((i) => ['USD', 'XCD'].includes(i.currency))) return { reply: `That price is in ${items[0].currency}. I can only estimate from US$ or EC$ prices, so please send the US$ price. 🦜` };
  const weights = items.map((i) => i.est);
  const body = estimateItems(items, weights);
  const reply = `I read: ${describe(items)}.\n\n${body}\n\nI guessed the weight at ${weights.map((w) => w + ' lb').join(', ')}. Reply with the real package weight in lb and I'll redo it. This is an estimate: Customs sets the final amount. 🦜`;
  return { reply, landed: { items, at: Date.now() } };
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

module.exports = { fromPhoto, weightFollowUp, twilioMedia, download, PHOTOS_PER_DAY, KEEP_MS };
