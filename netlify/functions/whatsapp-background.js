// AVA on WhatsApp, through Twilio (the WhatsApp Sandbox for testing, a real number later).
// Twilio posts each incoming WhatsApp message here. Being a background function, Netlify answers Twilio
// at once (202) and this keeps running, so AVA has time to think; her reply goes back through Twilio's API.
//
// Needs two Netlify environment variables, from the Twilio console (Account Info):
//   TWILIO_ACCOUNT_SID   (starts AC…)
//   TWILIO_AUTH_TOKEN    (also used to check that each request really comes from Twilio)
// Webhook to set in Twilio (Messaging › Try it out › WhatsApp sandbox settings, "When a message comes in", POST):
//   https://askvincy.com/.netlify/functions/whatsapp-background
//
// Privacy: phone numbers are never stored. The short chat memory (last few turns, forgotten after
// a day of silence) is kept under a salted hash of the number, in Netlify Blobs.
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');

const HISTORY_TURNS = 10;            // messages kept per person (user + AVA)
const FORGET_AFTER_MS = 24 * 3600e3; // a day of silence starts a fresh chat
const DAILY_CAP = 60;                // messages per number per day, to keep costs in check
const MAX_LEN = 1500;                // WhatsApp via Twilio allows 1,600 characters per message

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

// Twilio's request signature: HMAC-SHA1 over the full URL plus every POST field, sorted by name.
function validSignature(token, url, params, signature) {
  if (!token || !signature) return false;
  const data = url + Object.keys(params).sort().map(k => k + params[k]).join('');
  const want = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64');
  const a = Buffer.from(want), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// AVA writes for a web page; WhatsApp has its own light formatting (*bold*, _italic_) and no link markup.
function forWhatsApp(text) {
  let t = String(text || '')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (m, label, url) => label === url ? url : `${label}: ${url}`)
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '_$1_')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/^\s*[-•]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (t.length > MAX_LEN) t = t.slice(0, MAX_LEN - 40).replace(/\s+\S*$/, '') + '…\n\nMore at askvincy.com';
  return t;
}

// Short text versions of the cards the website shows under an answer.
function extras(r) {
  const out = [];
  const listing = (r.directoryResults || []).slice(0, 3).map(d => [d.name, d.phone, d.island].filter(Boolean).join(' · '));
  if (listing.length) out.push(listing.join('\n'));
  const prices = (r.retailResults || []).flatMap(e => (e.results || []).slice(0, 3).map(p => [p.item_name || e.product, p.price != null ? `EC$${p.price}${p.unit ? '/' + p.unit : ''}` : '', p.retailer].filter(Boolean).join(' · '))).slice(0, 6);
  if (prices.length) out.push(prices.join('\n'));
  if (r.ferryResults && r.ferryResults.length) out.push('Ferry times: askvincy.com');
  if (r.signupCard) out.push('List your business: askvincy.com/#list');
  return out.filter(Boolean).join('\n\n');
}

async function sendWhatsApp(from, to, body) {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: from, To: to, Body: body }).toString(),
  });
  if (!res.ok) console.error('Twilio send failed', res.status, (await res.text()).slice(0, 300));
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: '' };
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token || !process.env.TWILIO_ACCOUNT_SID) { console.error('WhatsApp: Twilio keys not set'); return { statusCode: 503, body: '' }; }
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const params = Object.fromEntries(new URLSearchParams(raw));
  const h = event.headers || {};
  const sig = h['x-twilio-signature'] || h['X-Twilio-Signature'];
  const url = event.rawUrl || `https://${h.host}${event.path}`;
  if (!validSignature(token, url, params, sig)) { console.warn('WhatsApp: bad signature'); return { statusCode: 403, body: '' }; }

  const from = params.From, to = params.To;            // "whatsapp:+1784…", "whatsapp:+14155238886"
  if (!from || !to) return { statusCode: 400, body: '' };
  const who = sha('ava-wa-salt:' + from);
  const text = String(params.Body || '').trim();
  const media = Number(params.NumMedia || 0);

  if (!text && media) {
    await sendWhatsApp(to, from, "I can only read typed messages for now. Type your question and I'll help. 🦜");
    return { statusCode: 200, body: '' };
  }
  if (!text) return { statusCode: 200, body: '' };

  // Lambda-style functions must hand Netlify's blob credentials over from the event first.
  // If storage still isn't available, AVA answers anyway, just without memory of earlier turns.
  try { connectLambda(event); } catch (e) {}
  let store = null; try { store = getStore({ name: 'ava-whatsapp', consistency: 'strong' }); } catch (e) { console.error('WhatsApp: no blob storage', e && e.message); }
  const save = async c => { if (store) try { await store.setJSON('chat/' + who, c); } catch (e) { console.error('WhatsApp: could not save chat', e && e.message); } };
  const now = Date.now(), day = new Date().toISOString().slice(0, 10);
  let chat = null; if (store) try { chat = await store.get('chat/' + who, { type: 'json' }); } catch {}
  if (!chat || now - (chat.at || 0) > FORGET_AFTER_MS) chat = { msgs: [] };
  if (chat.day !== day) { chat.day = day; chat.count = 0; }
  if (chat.count >= DAILY_CAP) {
    if (chat.count === DAILY_CAP) await sendWhatsApp(to, from, "That's my limit for today. Talk again tomorrow, or visit askvincy.com. 🦜");
    chat.count++; chat.at = now; await save(chat);
    return { statusCode: 200, body: '' };
  }
  chat.count = (chat.count || 0) + 1;
  chat.msgs.push({ role: 'user', content: text.slice(0, 2000) });

  let reply = '';
  try {
    const ava = require('./ava-chat.js');
    const r = await ava.handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ messages: chat.msgs.slice(-HISTORY_TURNS), deviceId: 'wa-' + who.slice(0, 24) }) });
    const out = JSON.parse(r.body || '{}');
    reply = out.text || out.error || '';
    const more = extras(out);
    reply = forWhatsApp(reply) + (more ? '\n\n' + more : '');
  } catch (e) {
    console.error('WhatsApp: AVA failed', e && e.message);
  }
  if (!reply.trim()) reply = "Sorry, I couldn't answer that just now. Please try again in a moment. 🦜";
  await sendWhatsApp(to, from, reply.slice(0, 1600));

  chat.msgs.push({ role: 'assistant', content: reply.slice(0, 2000) });
  chat.msgs = chat.msgs.slice(-HISTORY_TURNS);
  chat.at = now;
  await save(chat);
  return { statusCode: 200, body: '' };
};

exports._test = { validSignature, forWhatsApp, extras };
