// AVA on WhatsApp, through Twilio (the free "Try WhatsApp" trial for testing, a real number later).
// Twilio posts each incoming WhatsApp message here and AVA's answer goes straight back in the reply
// (TwiML). Twilio's trial refuses free-text messages sent separately through its API (error 21654,
// "ContentSid Required"), but a direct reply to the person's message is allowed. Twilio waits 15 seconds,
// so AVA gets 13; most answers take 3 to 6.
//
// Needs two Netlify environment variables, from the Twilio console (Account settings › API keys and tokens):
//   TWILIO_ACCOUNT_SID   (starts AC…)
//   TWILIO_AUTH_TOKEN    (used to check that each request really comes from Twilio)
// Webhook to set in Twilio (Try WhatsApp › Receive a message › Custom, HTTP POST):
//   https://askvincy.com/.netlify/functions/whatsapp
//
// Privacy: phone numbers are never stored. The short chat memory (last few turns, forgotten after
// a day of silence) is kept under a salted hash of the number, in Netlify Blobs.
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');

const HISTORY_TURNS = 10;            // messages kept per person (user + AVA)
const FORGET_AFTER_MS = 24 * 3600e3; // a day of silence starts a fresh chat
const DAILY_CAP = 100;
const THINK_MS = 13000;               // Twilio gives up after 15 seconds                // messages per number per day, to keep costs in check
const MAX_LEN = 1500;                // WhatsApp via Twilio allows 1,600 characters per message

const LONG = require('./wa-long-core.js');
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

const xml = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Twilio's "Try WhatsApp" trial number won't deliver plain free text, whether in the reply or sent separately
// (error 21654, "ContentSid Required"). It does deliver a Content template, so AVA's answer goes out through a
// one-line text template, {{1}}, that this function makes once and remembers. On a full account plain text works,
// and that is tried first.
let contentSid = process.env.TWILIO_CONTENT_SID || null;
const twilioAuth = () => 'Basic ' + Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
async function textTemplate(store) {
  if (contentSid) return contentSid;
  if (store) try { const c = await store.get('content-sid', { type: 'json' }); if (c && c.sid) return (contentSid = c.sid); } catch {}
  const res = await fetch('https://content.twilio.com/v1/Content', {
    method: 'POST', headers: { Authorization: twilioAuth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ friendly_name: 'ava_reply_text', language: 'en', variables: { 1: 'reply' }, types: { 'twilio/text': { body: '{{1}}' } } }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.sid) { console.error('WhatsApp: could not make the text template', res.status, JSON.stringify(j).slice(0, 300)); return null; }
  contentSid = j.sid;
  if (store) try { await store.setJSON('content-sid', { sid: j.sid }); } catch {}
  return contentSid;
}
async function send(from, to, body, store, mediaUrl) {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`;
  const post = params => fetch(url, { method: 'POST', headers: { Authorization: twilioAuth(), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
  let res = await post({ From: from, To: to, Body: body, ...(mediaUrl ? { MediaUrl: mediaUrl } : {}) });
  if (res.ok) return true;
  const err = await res.json().catch(() => ({}));
  if (err.code !== 21654) { console.error('WhatsApp: Twilio send failed', res.status, JSON.stringify(err).slice(0, 300)); return false; }
  if (mediaUrl) return false;                       // the trial's text template cannot carry a picture: reply in TwiML instead
  const sid = await textTemplate(store);
  if (!sid) return false;
  res = await post({ From: from, To: to, ContentSid: sid, ContentVariables: JSON.stringify({ 1: body }) });
  if (!res.ok) { console.error('WhatsApp: template send failed', res.status, (await res.text()).slice(0, 300)); return false; }
  return true;
}
// A tour answer carries a tappable "Start the tour" button (a Twilio call-to-action message), which WhatsApp
// opens as a pop-up page over the chat on most phones. The template is made once and remembered, like the text one.
// If the button cannot be sent for any reason, the ordinary reply with the plain link goes out instead.
const TOUR_LINK = /(?:https?:\/\/)?(?:www\.)?askvincy\.com\/tour\/([a-z0-9][a-z0-9-]{0,80})/i;
let tourSid = process.env.TWILIO_TOUR_CONTENT_SID || null;
let buttonOffUntil = 0;                                   // after a refusal, skip the button for ten minutes so replies stay quick
const TOUR_PHOTOS = { kingstown: 'https://askvincy.com/tour/kingstown-photo.jpg' };   // sent as a real picture: WhatsApp shrinks link previews to a blurry thumbnail
async function tourTemplate(store) {
  if (tourSid) return tourSid;
  if (store) try { const c = await store.get('tour-content-sid', { type: 'json' }); if (c && c.sid) return (tourSid = c.sid); } catch {}
  const res = await fetch('https://content.twilio.com/v1/Content', {
    method: 'POST', headers: { Authorization: twilioAuth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ friendly_name: 'ava_tour_button', language: 'en', variables: { 1: 'reply', 2: 'kingstown' },
      types: { 'twilio/call-to-action': { body: '{{1}}', actions: [{ type: 'URL', title: 'Start the tour', url: 'https://askvincy.com/tour/{{2}}' }] } } }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.sid) { console.error('WhatsApp: could not make the tour button template', res.status, JSON.stringify(j).slice(0, 300)); return null; }
  tourSid = j.sid;
  if (store) try { await store.setJSON('tour-content-sid', { sid: j.sid }); } catch {}
  return tourSid;
}
async function sendTourButton(from, to, body, slug, store) {
  const sid = await tourTemplate(store);
  if (!sid) return false;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, {
    method: 'POST', headers: { Authorization: twilioAuth(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: from, To: to, ContentSid: sid, ContentVariables: JSON.stringify({ 1: body.slice(0, 1000), 2: slug }) }).toString(),
  });
  if (!res.ok) { console.error('WhatsApp: tour button send failed', res.status, (await res.text()).slice(0, 300)); return false; }
  return true;
}
const twiml = (body, mediaUrl) => ({ statusCode: 200, headers: { 'Content-Type': 'text/xml' },
  // text-only replies keep the plain <Message>text</Message> form; <Body>+<Media> is used only when a picture goes with the reply
  body: '<?xml version="1.0" encoding="UTF-8"?><Response>' + (body ? (mediaUrl ? `<Message><Body>${xml(body.slice(0, 1600))}</Body><Media>${xml(mediaUrl)}</Media></Message>` : `<Message>${xml(body.slice(0, 1600))}</Message>`) : '') + '</Response>' });

// Lottery stays off this number: Meta restricts gambling content on WhatsApp Business, and losing the number would take
// down everything else AVA does there. A lottery question is answered with a fixed line before AVA is even asked.
// No numbers, no draw link, nothing about prizes or playing.
const LOTTERY = /\b(lott(o|ery|eries)|super\s?6|play\s?4|3d\s+(draw|game|results?|numbers?)|nla|jackpot|powerball|mega\s?millions|winning\s+numbers?|draw\s+results?|lucky\s+numbers?|numbers?\s+to\s+play|draw\s+numbers?)\b/i;
// "#2027" opens the "What's on your mind for 2027?" camera frame (public/mind). Exact keyword only, so ordinary questions are untouched.
const FRAME_2027 = /^\s*#\s*2027\s*[.!]?\s*$/;
const FRAME_2027_REPLY = "Happy New Year! 🦜 Tap this link on your phone: https://askvincy.com/mind/\n\nAllow the camera, shake your head to change what's on your mind for 2027, nod twice to choose it, then share your picture. Your camera stays on your phone and nothing is uploaded.";
const LOTTERY_REPLY = 'Lottery results come from the National Lotteries Authority. Their website is nlasvg.net.';

exports.handler = async (event) => {
  const t0 = Date.now();                              // Twilio gives up after 15 s in total: the food flow and the chat share that budget
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: '' };
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) { console.error('WhatsApp: TWILIO_AUTH_TOKEN not set'); return { statusCode: 503, body: '' }; }
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const params = Object.fromEntries(new URLSearchParams(raw));
  const h = event.headers || {};
  const sig = h['x-twilio-signature'] || h['X-Twilio-Signature'];
  const url = event.rawUrl || `https://${h.host}${event.path}`;
  if (!validSignature(token, url, params, sig)) { console.warn('WhatsApp: bad signature'); return { statusCode: 403, body: '' }; }

  const from = params.From, to = params.To;            // "whatsapp:+1784…", "whatsapp:+14155238886"
  if (!from || !to) return { statusCode: 400, body: '' };
  const who = sha('ava-wa-salt:' + from);
  let store = null, watchP = null;   // watchP: the intent tally (watch only); settled before the function returns
  // with the account SID set, replies go through Twilio's API (template fallback for the trial); otherwise in the TwiML reply
  const answer = async (body, mediaUrl) => {
    if (watchP) await watchP;
    if (!body) return twiml('');
    // try the API first (template fallback for trial numbers); if Twilio refuses it, hand the answer back
    // in the reply itself, which a registered WhatsApp sender delivers as a normal message
    if (process.env.TWILIO_ACCOUNT_SID) {
      const ok = await send(to, from, body.slice(0, 1600), store, mediaUrl).catch(e => { console.error('WhatsApp: send threw', e && e.message); return false; });
      if (ok) { console.log('WhatsApp: reply sent by API'); return twiml(''); }
      console.log('WhatsApp: API send refused, replying in TwiML instead');
    }
    return twiml(body, mediaUrl);
  };
  const text = String(params.Body || '').trim();
  const media = Number(params.NumMedia || 0);

  const photo = media > 0 && /^image\//i.test(params.MediaContentType0 || '');
  // The dialect exercise: only numbers added in the admin "Dialect" tab are affected; for everyone else this returns null and nothing changes.
  try { const dia = await require('./dialect-wa.js').handle({ event, params, text, media, who, answer, twilioAuth }); if (dia) return dia; }
  catch (e) { console.error('WhatsApp: dialect step failed', e && e.message); }
  if (!text && media && !photo) return answer("I can only read typed messages and pictures of items with a price for now. Type your question and I'll help. 🦜");
  if (!text && !photo) return twiml('');
  if (text && LOTTERY.test(text)) return answer(LOTTERY_REPLY);
  if (text && FRAME_2027.test(text)) return answer(FRAME_2027_REPLY);

  // Lambda-style functions must hand Netlify's blob credentials over from the event first.
  // If storage still isn't available, AVA answers anyway, just without memory of earlier turns.
  try { connectLambda(event); } catch (e) {}
  try { store = getStore({ name: 'ava-whatsapp' }); } catch (e) { console.error('WhatsApp: no blob storage', e && e.message); }
  const save = async c => { if (store) try { await store.setJSON('chat/' + who, c); } catch (e) { console.error('WhatsApp: could not save chat', e && e.message); } };
  const now = Date.now(), day = new Date().toISOString().slice(0, 10);
  let chat = null; if (store) try { chat = await store.get('chat/' + who, { type: 'json' }); } catch {}
  if (!chat || now - (chat.at || 0) > FORGET_AFTER_MS) chat = { msgs: [] };
  if (chat.day !== day) { chat.day = day; chat.count = 0; chat.photos = 0; }
  if (chat.count >= DAILY_CAP) {
    const first = chat.count === DAILY_CAP;
    chat.count++; chat.at = now; await save(chat);
    return answer(first ? "That's my limit for today. Talk again tomorrow, or visit askvincy.com. 🦜" : '');
  }
  chat.count = (chat.count || 0) + 1;
  // Watch only: count what this message is for (no text kept), alongside the normal reply. Never changes the reply.
  if (text && !photo) { try { watchP = require('./intent-watch.js').watch({ text, store: getStore({ name: 'ava-intents' }), day }); } catch (e) {} }

  // Community reports: #report, #happening, #back, and a plain YES/BACK right after one. Only these messages are touched.
  try {
    const CR = require('./community-reports.js'); let crs = null; try { crs = getStore({ name: CR.STORE }); } catch (e) {}
    const cr = text && !photo ? await CR.handle({ text, who, now, chat, day, store: crs }) : null;
    if (cr) { chat.at = now; await save(chat); return answer(cr.reply); }
  } catch (e) { console.error('WhatsApp: community reports failed', e && e.message); }

  // Landed by picture: a photo or screenshot of an item with its price. One picture read, no chat turn; a reply that is only a weight redoes it.
  // A picture is not assumed to be something to price: with no caption saying what is wanted, AVA asks once, and keeps only the
  // picture's Twilio address (not the picture) for 30 minutes so the answer can be acted on.
  const LW = require('./landed-wa.js');
  const runPhoto = async (url, type, note, vatAsk) => {
    if ((chat.photos || 0) >= LW.PHOTOS_PER_DAY) { chat.at = now; await save(chat); return answer("That's enough pictures for today. Type the item and price and I'll still estimate it. \uD83E\uDD9C"); }
    chat.photos = (chat.photos || 0) + 1;
    let ph; try { ph = await (vatAsk ? LW.fromPhotoVat : LW.fromPhoto)({ url, type, auth: twilioAuth(), read: require('./landed-read.js').readImages, note }); }
    catch (e) { console.error('WhatsApp: picture failed', e && e.message); ph = { reply: "I couldn't read that picture. Type the item and price and I'll estimate it. \uD83E\uDD9C" }; }
    if (!vatAsk) chat.landed = ph.landed || null; chat.at = now; await save(chat);
    return answer(ph.reply);
  };
  if (photo) {
    const want = LW.askedFor(text);
    if (!want) { chat.pendingImg = { url: params.MediaUrl0, type: params.MediaContentType0, at: now }; chat.at = now; await save(chat); return answer(LW.ASK_PICTURE); }
    chat.pendingImg = null;
    return runPhoto(params.MediaUrl0, params.MediaContentType0, text, want === 'vat');
  }
  if (chat.pendingImg) {
    const pi = chat.pendingImg; chat.pendingImg = null;
    const want = now - (pi.at || 0) < LW.KEEP_MS ? LW.askedFor(text) : null;
    if (want) return runPhoto(pi.url, pi.type, text, want === 'vat');
    // anything else: the picture is forgotten and the message goes on to the normal chat
  }
  const wf = LW.weightFollowUp(chat.landed, text, now) || LW.vehicleFollowUp(chat.landed, text, now);
  if (wf) { chat.landed = null; chat.at = now; await save(chat); return answer(wf); }
  chat.msgs.push({ role: 'user', content: text.slice(0, 2000) });

  // "I'm hungry": up to 3 open-now places (slot 1 a labelled Featured spot) and then the menu picture.
  // Anything this cannot answer honestly falls straight through to the normal AVA chat below.
  try {
    const food = require('./food-core.js');
    const fr = await Promise.race([food.handle({ text, chat, db: food.makeDb() }), new Promise(res => setTimeout(() => res(null), 4500))]);
    if (fr && fr.reply) {
      chat.food = fr.food || null;
      chat.msgs.push({ role: 'assistant', content: fr.reply.slice(0, 2000) });
      chat.msgs = chat.msgs.slice(-HISTORY_TURNS);
      chat.at = now;
      await save(chat);
      return answer(fr.reply, fr.mediaUrl);
    }
  } catch (e) { console.error('WhatsApp: food flow failed, using the normal chat', e && e.message); }
  if (chat.food && Date.now() - (chat.food.at || 0) > 30 * 60000) chat.food = null;

  let reply = '';
  try {
    const ava = require('./ava-chat.js');
    const ask = ava.handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ messages: chat.msgs.slice(-HISTORY_TURNS), deviceId: 'wa-' + who.slice(0, 24), channel: 'whatsapp' }) });
    const r = await Promise.race([ask, new Promise(res => setTimeout(() => res(null), Math.max(3000, THINK_MS - (Date.now() - t0))))]);
    // A question that will not fit in 15 seconds: say so now and send the full answer a little later as a second message.
    const handOff = async () => {
      if (!process.env.TWILIO_ACCOUNT_SID) return null;
      // The second message can only go by Twilio's API, so the holding line goes that way too: if the API refuses it
      // (for example while the Twilio compliance profile is not approved), nothing is handed off and the old reply is used.
      const sent = await send(to, from, LONG.HOLDING, store).catch(() => false);
      if (!sent) { console.log('WhatsApp: Twilio API cannot send, so no long answer'); return null; }
      const ok = await LONG.dispatch({ from, to, who, msgs: chat.msgs.slice(-HISTORY_TURNS) }, { secret: token, base: process.env.URL });
      if (!ok) {
        await send(to, from, "That one's taking me a while. Send it again in a moment and I'll have it. 🦜", store).catch(() => false);
        chat.msgs.pop(); await save({ ...chat, at: now });
        return twiml('');
      }
      chat.at = now; await save(chat);              // the question stays in the chat; the background function adds the answer
      console.log('WhatsApp: question handed to the long-answer function');
      return twiml('');
    };
    if (!r) {
      console.warn('WhatsApp: AVA took too long');
      const held = await handOff(); if (held) return held;
      chat.msgs.pop(); await save({ ...chat, at: now }); return answer("That one's taking me a while. Send it again in a moment and I'll have it. 🦜");
    }
    const out = JSON.parse(r.body || '{}');
    if (out.slow) { const held = await handOff(); if (held) return held; }
    reply = out.text || out.error || '';
    const more = extras(out);
    reply = forWhatsApp(reply) + (more ? '\n\n' + more : '');
  } catch (e) {
    console.error('WhatsApp: AVA failed', e && e.message);
  }
  if (!reply.trim()) reply = "Sorry, I couldn't answer that just now. Please try again in a moment. 🦜";

  chat.msgs.push({ role: 'assistant', content: reply.slice(0, 2000) });
  chat.msgs = chat.msgs.slice(-HISTORY_TURNS);
  chat.at = now;
  await save(chat);
  const tour = reply.match(TOUR_LINK);
  if (tour && process.env.TWILIO_ACCOUNT_SID) {
    const slug = tour[1].toLowerCase();
    if (Date.now() >= buttonOffUntil) {
      const text = reply.replace(TOUR_LINK, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() || 'Here is the walking tour. Tap the button to start.';
      const ok = await sendTourButton(to, from, text, slug, store).catch(e => { console.error('WhatsApp: tour button threw', e && e.message); return false; });
      if (ok) { console.log('WhatsApp: tour reply sent with button'); return twiml(''); }
      buttonOffUntil = Date.now() + 10 * 60000;
    }
    if (TOUR_PHOTOS[slug]) return answer(reply, TOUR_PHOTOS[slug]);   // the photo with the link as its caption
  }
  return answer(reply);
};

exports._test = { validSignature, forWhatsApp, extras, TOUR_LINK, sendTourButton, LOTTERY, FRAME_2027, send };
