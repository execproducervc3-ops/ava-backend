const assert = require('assert'), crypto = require('crypto'), Module = require('module');
const ROOT = require('path').join(__dirname, '../../netlify/functions') + '/';
const mem = new Map();
const avaCalls = [];
const orig = Module._load;
Module._load = function (req, parent, ...rest) {
  if (req === '@netlify/blobs') return { connectLambda() {}, getStore: () => ({ get: async k => mem.get(k) || null, setJSON: async (k, v) => { mem.set(k, JSON.parse(JSON.stringify(v))); } }) };
  if (req === './ava-chat.js') return { handler: async ev => { avaCalls.push(JSON.parse(ev.body)); return { body: JSON.stringify({ text: 'normal AVA answer' }) }; } };
  return orig.call(this, req, parent, ...rest);
};
process.env.TWILIO_AUTH_TOKEN = 'tok';
const food = require(ROOT + 'food-core.js');
const NOWREAL = Date.now;
const mkh = s => food.parseHours(s).hours;
const L = [
  { id: '1', name: 'Sky Lounge', parish: 'St George', island: 'St Vincent', address: 'Kingstown', phone: '784-555-01', category: 'restaurant', menu_image_url: 'https://x/sky.png?a=1&b=2', opening_hours: mkh('daily 0:00-24:00'), menu_items: [{ title: 'Mains', items: [{ name: 'Grilled Fish', price: '$32' }] }] },
  { id: '2', name: 'Roti Hut', parish: 'St George', island: 'St Vincent', address: 'Kingstown', phone: '784-555-02', category: 'restaurant', menu_image_url: null, opening_hours: mkh('24 hours'), menu_items: [{ title: 'Roti', items: [{ name: 'Veg Roti', price: '$12' }] }] },
];
food.makeDb = () => ({ restaurants: async () => L, listing: async id => L.find(l => l.id === id), slots: async () => [{ id: 'S1', listing_id: '1', shown_today: 0 }], bump: async () => {} });
const wa = require(ROOT + 'whatsapp.js');

const URL = 'https://askvincy.com/.netlify/functions/whatsapp';
function req(body, from = 'whatsapp:+17845550000') {
  const params = { From: from, To: 'whatsapp:+15559447177', Body: body, NumMedia: '0' };
  const sig = crypto.createHmac('sha1', 'tok').update(Buffer.from(URL + Object.keys(params).sort().map(k => k + params[k]).join(''), 'utf-8')).digest('base64');
  return { httpMethod: 'POST', rawUrl: URL, headers: { 'x-twilio-signature': sig }, body: new URLSearchParams(params).toString(), isBase64Encoded: false };
}
(async () => {
  let r = await wa.handler(req("I'm hungry"));
  assert.strictEqual(r.statusCode, 200); assert(/<Message>[^<]*Where are you, and what are you in the mood for/s.test(r.body), r.body); assert(!/<Media>|<Body>/.test(r.body));   // text-only replies use the plain form
  r = await wa.handler(req('Kingstown'));
  assert(/Featured/.test(r.body) && /Sky Lounge/.test(r.body)); assert(/Reply 1 or 2 to see the menu/.test(r.body));
  r = await wa.handler(req('1'));
  assert(/<Media>https:\/\/x\/sky\.png\?a=1&amp;b=2<\/Media>/.test(r.body), r.body);          // URL is XML-escaped
  assert(/To order, call 784-555-01/.test(r.body));
  assert.strictEqual(avaCalls.length, 0, 'the normal AVA chat was not used for the food flow');
  // the second place has no picture: text fallback
  await wa.handler(req("I'm hungry in Kingstown"));
  r = await wa.handler(req('2'));
  assert(!/<Media>/.test(r.body) && /Top dishes:/.test(r.body) && /Veg Roti/.test(r.body));
  // ordinary message goes to the normal chat
  r = await wa.handler(req('what is the ferry fare to Bequia'));
  assert(/normal AVA answer/.test(r.body)); assert.strictEqual(avaCalls.length, 1);
  // after the food list is gone, a stray 1 is not a pick
  // bad signature is refused
  const bad = req('hi'); bad.headers['x-twilio-signature'] = 'nope'; assert.strictEqual((await wa.handler(bad)).statusCode, 403);

  // API path: with the account SID set, the picture goes with the API message
  process.env.TWILIO_ACCOUNT_SID = 'ACtest';
  const sent = [];
  global.fetch = async (url, opts) => { sent.push({ url, body: String(opts.body) }); return { ok: true, json: async () => ({}), text: async () => '' }; };
  await wa.handler(req("I'm hungry in Kingstown"));
  sent.length = 0;
  r = await wa.handler(req('1'));
  assert.strictEqual(sent.length, 1); assert(/MediaUrl=https%3A%2F%2Fx%2Fsky\.png/.test(sent[0].body), sent[0].body); assert.strictEqual(r.body.includes('<Message>'), false);
  // API refuses (trust hub not approved): the picture still goes out in the TwiML reply
  global.fetch = async () => ({ ok: false, status: 400, json: async () => ({ code: 20003 }), text: async () => '' });
  await wa.handler(req("I'm hungry in Kingstown"));
  r = await wa.handler(req('1'));
  assert(/<Message><Body>/.test(r.body) && /<Media>https:\/\/x\/sky\.png/.test(r.body), r.body);
  // the trial-number template path cannot carry a picture, so it also falls back to TwiML with the media
  global.fetch = async (url) => ({ ok: false, status: 400, json: async () => ({ code: 21654 }), text: async () => '' });
  await wa.handler(req("I'm hungry in Kingstown"));
  r = await wa.handler(req('1'));
  assert(/<Media>/.test(r.body));
  // food flow crashing falls back to the normal chat
  food.makeDb = () => { throw new Error('db down'); };
  global.fetch = async () => ({ ok: true, json: async () => ({}), text: async () => '' });
  avaCalls.length = 0;
  r = await wa.handler(req("I'm hungry"));
  assert.strictEqual(avaCalls.length, 1);
  console.log('ALL WHATSAPP TESTS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
