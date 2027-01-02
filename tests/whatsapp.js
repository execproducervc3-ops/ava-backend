// AVA on WhatsApp (netlify/functions/whatsapp.js): Twilio signature, TwiML replies, memory, limits.
const path = require('path'), crypto = require('crypto');
const root = path.join(__dirname, '../netlify/functions/');
const mem = {}; let blobsDown = false, slow = false;
require.cache[require.resolve('@netlify/blobs', { paths: [root] })] = { exports: { connectLambda: () => {}, getStore: () => { if (blobsDown) throw new Error('MissingBlobsEnvironmentError'); return { get: async k => mem[k] ? JSON.parse(mem[k]) : null, setJSON: async (k, v) => { mem[k] = JSON.stringify(v); } }; } } };
const dialectRows = new Map();
require.cache[require.resolve('@supabase/supabase-js', { paths: [root] })] = { exports: { createClient: () => require('./fake-kv-supabase.js')(dialectRows) } };
const asked = [];
require.cache[require.resolve(root + 'ava-chat.js')] = { exports: { handler: async ev => { asked.push(JSON.parse(ev.body)); if (slow) await new Promise(r => setTimeout(r, 14000)); return { statusCode: 200, body: JSON.stringify({ text: "**Roti** at [Joe's](https://askvincy.com/b/1) & <more>\n### Prices\n- one", retailResults: [{ product: 'roti', results: [{ item_name: 'Chicken roti', price: 15, retailer: "Joe's" }] }] }) }; } } };
let calls = [], trial = true;
global.fetch = async (u, o) => {
  calls.push({ u, o });
  if (/content\.twilio\.com/.test(u)) return { ok: true, json: async () => ({ sid: 'HXtext' }) };
  const b = Object.fromEntries(new URLSearchParams(o.body));
  if (trial && b.Body) return { ok: false, status: 400, json: async () => ({ code: 21654, message: 'ContentSid Required' }) };
  return { ok: true, json: async () => ({}), text: async () => '' };
};
process.env.TWILIO_AUTH_TOKEN = 'secret-token';
const W = require(root + 'whatsapp.js');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const msgOf = r => { const m = /<Message>([\s\S]*)<\/Message>/.exec(r.body || ''); return m ? m[1] : null; };
ok(W._test.validSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', { CallSid: 'CA1234567890ABCDE', Caller: '+12349013030', Digits: '1234', From: '+12349013030', To: '+18005551212' }, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='), 'Twilio docs example signature');
const url = 'https://askvincy.com/.netlify/functions/whatsapp';
const sign = p => crypto.createHmac('sha1', 'secret-token').update(url + Object.keys(p).sort().map(k => k + p[k]).join('')).digest('base64');
const ev = (p, sig) => ({ httpMethod: 'POST', rawUrl: url, headers: { 'x-twilio-signature': sig ?? sign(p) }, body: new URLSearchParams(p).toString() });
(async () => {
  const p = { From: 'whatsapp:+17845550100', To: 'whatsapp:+14155238886', Body: 'where can I get roti?', NumMedia: '0' };
  let r = await W.handler(ev(p, 'forged')); ok(r.statusCode === 403 && !asked.length, 'forged request refused');
  r = await W.handler(ev(p)); const b = msgOf(r); console.log(JSON.stringify(r.body));
  ok(r.statusCode === 200 && /text\/xml/.test(r.headers['Content-Type']) && b, 'answer comes back as TwiML');
  ok(/\*Roti\*/.test(b) && !/\*\*/.test(b) && /Joe's: https/.test(b) && /&amp; &lt;more&gt;/.test(b) && !/###/.test(b) && /Chicken roti · EC\$15 · Joe's/.test(b), 'WhatsApp formatting, escaped for XML, price lines');
  ok(!JSON.stringify(mem).includes('7845550100'), 'phone number never stored');
  ok(asked[0].channel === 'whatsapp', 'tells AVA it is a WhatsApp chat (short answers)');
  await W.handler(ev({ ...p, Body: 'and in Bequia?' })); ok(asked[1].messages.length === 3 && asked[1].messages[2].content === 'and in Bequia?', 'remembers the conversation');
  r = await W.handler(ev({ ...p, Body: '', NumMedia: '1', MediaContentType0: 'audio/ogg' })); ok(/typed messages/.test(msgOf(r)) && asked.length === 2, 'voice note gets a typed-only reply');
  const before = asked.length;
  for (const kw of ['#2027', ' #2027 ', '# 2027!']) { r = await W.handler(ev({ ...p, From: 'whatsapp:+17845550222', Body: kw })); ok(/askvincy\.com\/mind\//.test(msgOf(r) || '') && !/lott/i.test(msgOf(r)), '"' + kw + '" opens the 2027 frame'); }
  ok(asked.length === before, '#2027 does not use an AVA chat turn');
  // a picture alone is not assumed to be something to price: AVA asks what is wanted, then acts on the answer
  const pic = { ...p, From: 'whatsapp:+17845550444', Body: '', NumMedia: '1', MediaContentType0: 'image/jpeg', MediaUrl0: 'https://api.twilio.com/2010/Media/ME1' };
  r = await W.handler(ev(pic)); ok(/What would you like me to do with it/.test(msgOf(r) || ''), 'a picture with no caption: asks what to do');
  r = await W.handler(ev({ ...pic, Body: 'look at my dog' })); ok(/What would you like me to do with it/.test(msgOf(r) || ''), 'an unrelated caption: asks too');
  r = await W.handler(ev({ ...p, From: pic.From, Body: 'landed cost' })); ok(!/What would you like me to do with it/.test(msgOf(r) || '') && /picture|item/i.test(msgOf(r) || ''), 'the answer "landed cost" acts on the waiting picture');
  const n0 = asked.length; r = await W.handler(ev({ ...p, From: pic.From, Body: 'where is the airport?' })); ok(asked.length === n0 + 1, 'a later ordinary question is not swallowed by the picture'); asked.pop();
  r = await W.handler(ev({ ...pic, From: 'whatsapp:+17845550445', Body: 'VAT?' })); ok(!/What would you like me to do with it/.test(msgOf(r) || ''), 'a caption that says VAT goes straight through');
  r = await W.handler(ev({ ...p, From: 'whatsapp:+17845550222', Body: 'what happened in 2027' })); ok(!/\/mind\//.test(msgOf(r) || ''), 'ordinary 2027 question goes to AVA'); asked.pop();
  const k = Object.keys(mem)[0], c = JSON.parse(mem[k]); c.count = 100; mem[k] = JSON.stringify(c);
  r = await W.handler(ev({ ...p, Body: 'again' })); ok(/limit for today/.test(msgOf(r)) && asked.length === 2, 'daily cap message');
  r = await W.handler(ev({ ...p, Body: 'again' })); ok(msgOf(r) === null, 'then silence for the rest of the day');
  // the dialect exercise: an invited number is taken into it; everyone else is untouched
  const dFrom = 'whatsapp:+17845550333', dWho = crypto.createHash('sha256').update('ava-wa-salt:' + dFrom).digest('hex');
  dialectRows.set('person/' + dWho, { who: dWho, label: 'T', status: 'invited', state: 'idle', idx: 0 });
  const nAsked = asked.length;
  r = await W.handler(ev({ ...p, From: dFrom, Body: '#dialect' })); ok(/18 or older/.test(msgOf(r) || '') && asked.length === nAsked, 'dialect: an invited number gets the consent message and uses no AVA chat turn');
  r = await W.handler(ev({ ...p, From: 'whatsapp:+17845550444', Body: '#dialect' })); ok(/isn't open to everyone/.test(msgOf(r) || '') && asked.length === nAsked, 'dialect: #dialect from anyone else is politely closed');
  r = await W.handler(ev({ ...p, From: 'whatsapp:+17845550444', Body: '', NumMedia: '1', MediaContentType0: 'audio/ogg' })); ok(/typed messages/.test(msgOf(r) || ''), 'dialect: a stranger\'s voice note still gets the typed-only reply');
  ok(!JSON.stringify(mem).includes('7845550333') && !JSON.stringify([...dialectRows]).includes('7845550333'), 'dialect: the invited number is not stored either');
  // community reports: keyword messages are handled without an AVA chat turn; everything else is untouched
  const rp = { ...p, From: 'whatsapp:+17845550555' }; const a0 = asked.length;
  r = await W.handler(ev({ ...rp, Body: '#report water Calliaqua' })); ok(/reported: No water in Calliaqua/.test(msgOf(r) || '') && /not official/.test(msgOf(r)), 'community reports: #report is taken');
  r = await W.handler(ev({ ...rp, Body: '#happening Calliaqua' })); ok(/No water/.test(msgOf(r) || '') && /Reply YES/.test(msgOf(r)), 'community reports: #happening shows it');
  r = await W.handler(ev({ ...rp, From: 'whatsapp:+17845550556', Body: '#happening Calliaqua' })); r = await W.handler(ev({ ...rp, From: 'whatsapp:+17845550556', Body: 'yes' })); ok(/now has 2 reports/.test(msgOf(r) || ''), 'community reports: YES right after adds a second person');
  ok(asked.length === a0, 'community reports use no AVA chat turn');
  r = await W.handler(ev({ ...rp, Body: 'I need to report a lost wallet' })); ok(!/community reports/.test(msgOf(r) || ''), 'community reports: a sentence with the word report goes to AVA'); asked.pop();
  const long = W._test.forWhatsApp('word '.repeat(600)); ok(long.length <= 1500 && /askvincy\.com$/.test(long), 'long answers trimmed');
  blobsDown = true; r = await W.handler(ev({ ...p, From: 'whatsapp:+17845550199', Body: 'hi' })); ok(/Roti/.test(msgOf(r) || ''), 'still answers when storage is down');
  blobsDown = false; slow = true; const t0 = Date.now(); r = await W.handler(ev({ ...p, From: 'whatsapp:+17845550188', Body: 'slow one' }));
  ok(/taking me a while/.test(msgOf(r)) && Date.now() - t0 < 14000, 'slow answer gets a holding reply inside Twilio\'s wait');
  // with the account SID set: plain text first, then the one-line template the trial accepts
  process.env.TWILIO_ACCOUNT_SID = 'ACtest'; calls = []; slow = false;
  r = await W.handler(ev({ ...p, From: 'whatsapp:+17845550177', Body: 'roti?' }));
  const msgs = calls.filter(c => /Messages\.json/.test(c.u)).map(c => Object.fromEntries(new URLSearchParams(c.o.body)));
  ok(msgOf(r) === null && msgs.length === 2 && msgs[0].Body && msgs[1].ContentSid === 'HXtext' && /Roti/.test(JSON.parse(msgs[1].ContentVariables)['1']) && msgs[1].To === 'whatsapp:+17845550177' && msgs[1].From === p.To, 'trial: falls back to the text template');
  ok(calls.filter(c => /content\.twilio/.test(c.u)).length === 1, 'template made once');
  calls = []; await W.handler(ev({ ...p, From: 'whatsapp:+17845550177', Body: 'again' })); ok(!calls.some(c => /content\.twilio/.test(c.u)), 'template remembered');
  trial = false; calls = []; await W.handler(ev({ ...p, From: 'whatsapp:+17845550166', Body: 'hi' }));
  ok(calls.length === 1 && Object.fromEntries(new URLSearchParams(calls[0].o.body)).Body, 'full account: plain text, no template');
  // a refusal that isn't the trial's (e.g. a real sender rejecting API text) falls back to the TwiML reply
  trial = false; global.fetch = async (u, o) => ({ ok: false, status: 400, json: async () => ({ code: 63007, message: 'x' }), text: async () => '' });
  r = await W.handler(ev({ ...p, From: 'whatsapp:+17845550155', Body: 'hi' })); ok(/Roti/.test(msgOf(r) || ''), 'API refused: answer comes back in TwiML');
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
