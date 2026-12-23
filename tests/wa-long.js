// Long WhatsApp answers: the sealed hand-off, the holding line, the background function, and the fallbacks.
const path = require('path'), crypto = require('crypto');
const root = path.join(__dirname, '../netlify/functions/');
const mem = {};
require.cache[require.resolve('@netlify/blobs', { paths: [root] })] = { exports: { connectLambda: () => {}, getStore: () => ({
  get: async k => (k in mem ? JSON.parse(JSON.stringify(mem[k])) : null), setJSON: async (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); } }) } };
let avaMode = 'slow'; const asked = [];
require.cache[require.resolve(root + 'ava-chat.js')] = { exports: { handler: async ev => {
  const b = JSON.parse(ev.body); asked.push(b);
  if (b.long) return { statusCode: 200, body: JSON.stringify({ text: '**Day 1** beach, then lunch', directoryResults: [] }) };
  if (avaMode === 'slow') return { statusCode: 200, body: JSON.stringify({ text: 'That one is taking longer than usual', slow: true }) };
  return { statusCode: 200, body: JSON.stringify({ text: 'quick answer' }) }; } } };
let calls = [], bgStatus = 202, apiOk = true;
global.fetch = async (u, o) => {
  calls.push({ u, o });
  if (/whatsapp-long-background/.test(u)) return { status: bgStatus, ok: bgStatus < 300, text: async () => '' };
  if (!apiOk) return { ok: false, status: 401, json: async () => ({ code: 20003, message: 'Primary compliance profile is not approved' }), text: async () => '' };
  return { ok: true, status: 201, json: async () => ({}), text: async () => '' };
};
process.env.TWILIO_AUTH_TOKEN = 'secret-token'; process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.URL = 'https://askvincy.com';
const L = require(root + 'wa-long-core.js');
const W = require(root + 'whatsapp.js');
const B = require(root + 'whatsapp-long-background.js');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const url = 'https://askvincy.com/.netlify/functions/whatsapp';
const sign = p => crypto.createHmac('sha1', 'secret-token').update(url + Object.keys(p).sort().map(k => k + p[k]).join('')).digest('base64');
const ev = p => ({ httpMethod: 'POST', rawUrl: url, headers: { 'x-twilio-signature': sign(p) }, body: new URLSearchParams(p).toString() });
const sentBodies = () => calls.filter(c => /api\.twilio\.com/.test(c.u)).map(c => Object.fromEntries(new URLSearchParams(c.o.body)).Body);

// the seal
const job = { from: 'whatsapp:+17845550100', to: 'whatsapp:+14155238886', who: 'abc', msgs: [{ role: 'user', content: 'plan my trip' }] };
const sealed = L.seal(job, 'k');
ok(!sealed.includes('7845550100') && !Buffer.from(sealed, 'base64').toString('latin1').includes('7845550100'), 'the number is not readable in the sealed job');
ok(L.open(sealed, 'k').from === job.from, 'the right key opens it');
ok(L.open(sealed, 'other') === null, 'a different key cannot open it');
const tampered = Buffer.from(sealed, 'base64'); tampered[tampered.length - 3] ^= 1;
ok(L.open(tampered.toString('base64'), 'k') === null, 'a changed job is refused');
ok(L.open(sealed, 'k', Date.now() + L.TTL_MS + 1000) === null, 'a job older than two minutes is refused');
ok(L.open('', 'k') === null && L.open('xx', 'k') === null && L.open(sealed, '') === null, 'junk and a missing key are refused');

(async () => {
  const p = { From: 'whatsapp:+17845550100', To: 'whatsapp:+14155238886', Body: 'plan 3 days with a toddler', NumMedia: '0' };
  // a slow question: holding line now, hand-off to the background function
  let r = await W.handler(ev(p));
  ok(r.statusCode === 200 && !/taking longer/.test(JSON.stringify(sentBodies())), 'the slow-note is not what the person gets');
  ok(sentBodies().length === 1 && sentBodies()[0] === L.HOLDING, 'the person gets the holding line straight away');
  const hand = calls.find(c => /whatsapp-long-background/.test(c.u));
  ok(hand && hand.u === 'https://askvincy.com/.netlify/functions/whatsapp-long-background', 'the question is handed to the background function');
  const opened = hand && L.open(hand.o.body, 'secret-token');
  ok(opened && opened.from === p.From && opened.msgs.at(-1).content === p.Body, 'the sealed job holds the question');
  ok(!JSON.stringify(mem).includes('7845550100'), 'phone number never stored');
  ok(Object.values(mem).some(c => c && c.msgs && c.msgs.some(m => m.content === p.Body)), 'the question stays in the chat memory');

  // the background function
  calls = [];
  r = await B.handler({ body: hand.o.body });
  ok(r.statusCode === 200, 'the background function runs the job');
  ok(asked.at(-1).long === true && asked.at(-1).channel === 'whatsapp', 'it asks AVA for the long, WhatsApp version');
  ok(sentBodies().length === 1 && /\*Day 1\* beach, then lunch/.test(sentBodies()[0]), 'the full answer goes out as a second message, formatted for WhatsApp');
  const who = Object.keys(mem).find(k => k.startsWith('chat/'));
  ok(mem[who].msgs.at(-1).role === 'assistant' && /Day 1/.test(mem[who].msgs.at(-1).content), 'the answer is added to the chat memory');
  r = await B.handler({ body: 'junk' }); ok(r.statusCode === 401, 'a job that is not sealed by us is refused');
  r = await B.handler({ body: L.seal(job, 'wrong-key') }); ok(r.statusCode === 401, 'a job sealed with another key is refused');

  // a quick answer never goes near the background function
  calls = []; avaMode = 'quick';
  r = await W.handler(ev({ ...p, Body: 'hi' }));
  ok(!calls.some(c => /whatsapp-long-background/.test(c.u)) && /quick answer/.test(JSON.stringify(sentBodies())), 'a quick answer is sent as before');

  // the background function will not take it: the person is told, and can ask again
  calls = []; avaMode = 'slow'; bgStatus = 500;
  r = await W.handler(ev({ ...p, Body: 'again' }));
  ok(sentBodies().length === 2 && sentBodies()[0] === L.HOLDING && /taking me a while/.test(sentBodies()[1]), 'a failed hand-off ends with the "taking me a while" message by API');
  ok(!r.body || !/<Message>/.test(r.body), 'and nothing is sent twice in the reply');

  // Twilio's API refuses to send (compliance profile not approved): no holding line, no hand-off, the old reply in TwiML
  calls = []; bgStatus = 202; apiOk = false;
  r = await W.handler(ev({ ...p, Body: 'api blocked' }));
  ok(!calls.some(c => /whatsapp-long-background/.test(c.u)), 'no hand-off when the API cannot send');
  ok(/taking longer/.test(r.body || ''), 'the earlier reply comes back in the TwiML');
  ok(!/Working on that one/.test(r.body || ''), 'no holding line the person would be left waiting on');
  apiOk = true;

  // no Twilio account: no hand-off at all
  calls = []; delete process.env.TWILIO_ACCOUNT_SID;
  r = await W.handler(ev({ ...p, Body: 'once more' }));
  ok(!calls.some(c => /whatsapp-long-background/.test(c.u)), 'no hand-off without a Twilio account');
  console.log(`wa-long: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
