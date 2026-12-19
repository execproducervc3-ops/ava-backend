// whatsapp-background: signature, formatting, the full round trip with AVA and Twilio stubbed.
const path = require('path'), crypto = require('crypto');
const root = path.join(__dirname, '../netlify/functions/');
const mem = {}; let blobsDown = false;
require.cache[require.resolve('@netlify/blobs', { paths: [root] })] = { exports: { connectLambda: () => {}, getStore: () => (blobsDown ? (() => { throw new Error('MissingBlobsEnvironmentError'); })() : { get: async k => mem[k] ? JSON.parse(mem[k]) : null, setJSON: async (k, v) => { mem[k] = JSON.stringify(v); } }) } };
let asked = [];
require.cache[require.resolve(root + 'ava-chat.js')] = { exports: { handler: async ev => { const b = JSON.parse(ev.body); asked.push(b); return { statusCode: 200, body: JSON.stringify({ text: '**Roti** at [Joe\'s](https://askvincy.com/b/1)\n### Prices\n- one', retailResults: [{ product: 'roti', results: [{ item_name: 'Chicken roti', price: 15, retailer: "Joe's" }] }] }) }; } } };
const sent = []; global.fetch = async (u, o) => { sent.push({ u, body: Object.fromEntries(new URLSearchParams(o.body)) }); return { ok: true, text: async () => '' }; };
process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'secret-token';
const W = require(root + 'whatsapp-background.js');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
// Twilio's published example
ok(W._test.validSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', { CallSid: 'CA1234567890ABCDE', Caller: '+12349013030', Digits: '1234', From: '+12349013030', To: '+18005551212' }, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='), 'Twilio docs example signature');
const url = 'https://askvincy.com/.netlify/functions/whatsapp-background';
const sign = p => crypto.createHmac('sha1', 'secret-token').update(url + Object.keys(p).sort().map(k => k + p[k]).join('')).digest('base64');
const ev = (p, sig) => ({ httpMethod: 'POST', rawUrl: url, headers: { 'x-twilio-signature': sig ?? sign(p) }, body: new URLSearchParams(p).toString() });
(async () => {
  const p = { From: 'whatsapp:+17845550100', To: 'whatsapp:+14155238886', Body: 'where can I get roti?', NumMedia: '0' };
  let r = await W.handler(ev(p, 'forged')); ok(r.statusCode === 403 && !sent.length && !asked.length, 'forged request refused');
  r = await W.handler(ev(p)); ok(r.statusCode === 200, 'accepted');
  ok(sent.length === 1 && sent[0].body.To === p.From && sent[0].body.From === p.To, 'reply goes back to the sender');
  const b = sent[0].body.Body; console.log(JSON.stringify(b));
  ok(/\*Roti\*/.test(b) && !/\*\*/.test(b) && /Joe's: https/.test(b) && !/###/.test(b) && /Chicken roti · EC\$15 · Joe's/.test(b), 'WhatsApp formatting and price lines');
  ok(!JSON.stringify(mem).includes('7845550100'), 'phone number never stored');
  await W.handler(ev({ ...p, Body: 'and in Bequia?' })); ok(asked[1].messages.length === 3 && asked[1].messages[2].content === 'and in Bequia?', 'remembers the conversation');
  await W.handler(ev({ ...p, Body: '', NumMedia: '1', MediaContentType0: 'audio/ogg' })); ok(/typed messages/.test(sent.at(-1).body.Body) && asked.length === 2, 'voice note gets a polite text-only reply');
  const k = Object.keys(mem)[0], c = JSON.parse(mem[k]); c.count = 60; mem[k] = JSON.stringify(c);
  await W.handler(ev({ ...p, Body: 'again' })); ok(/limit for today/.test(sent.at(-1).body.Body) && asked.length === 2, 'daily cap');
  const long = W._test.forWhatsApp('word '.repeat(600)); ok(long.length <= 1500 && /askvincy\.com$/.test(long), 'long answers trimmed');
  blobsDown = true; const n = sent.length; await W.handler(ev({ ...p, From: 'whatsapp:+17845550199', Body: 'hi' })); ok(sent.length === n + 1 && !/Sorry/.test(sent.at(-1).body.Body), 'still answers when storage is down');
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
