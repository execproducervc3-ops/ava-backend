// Lottery stays off AVA's WhatsApp number: no lucky-numbers tool there, a rule in the prompt, and a fixed reply before the model is asked.
// Run: node tests/lottery.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.ANTHROPIC_API_KEY ||= 'k';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

// A database that answers every query with "nothing" (so the bundled numbers are used).
const STREAM_ROWS = [
  { id: 'a', title: 'Nine Mornings 2026 LIVE, Richland Park', description: 'pre-dawn', url: 'https://www.facebook.com/rp/videos/9', platform: 'facebook', channel_name: 'Richland Park', live_state: 'live', starts_at: new Date(Date.now() - 3600e3).toISOString(), ends_at: null, status: 'published', source: 'admin', updated_at: new Date().toISOString() },
  { id: 'b', title: 'Nine Mornings 2025 replay', description: '', url: 'https://www.youtube.com/watch?v=abcdefghijk', platform: 'youtube', channel_name: 'VC3TV', live_state: 'ended', starts_at: '2025-12-20T08:00:00Z', ends_at: '2025-12-20T11:00:00Z', status: 'published', source: 'youtube-watch', updated_at: new Date().toISOString() },
];
const mk = (rows = []) => { const h = { get: (o, k) => (k in o ? o[k] : (() => new Proxy(o, h))) }; return new Proxy({ then: (res) => res({ data: rows, error: null, count: rows.length }), single: async () => ({ data: null, error: null }), maybeSingle: async () => ({ data: null, error: null }) }, h); };
const inserts = [];
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => ({ from: (t) => new Proxy(mk(t === 'live_streams' ? STREAM_ROWS : []), { get: (o, k) => (k === 'insert' ? (row) => { inserts.push([t, row]); return mk(); } : o[k]) }), rpc: async () => ({ data: null, error: null }), storage: { from: () => mk() } }) } };

const requests = [];
let script = [];
global.fetch = async (url, opts) => {
  if (!String(url).includes('api.anthropic.com')) return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  requests.push(JSON.parse(opts.body));
  const next = script.shift();
  return { ok: true, status: 200, json: async () => next, text: async () => JSON.stringify(next) };
};
const { handler } = require('../netlify/functions/ava-chat.js');
const ask = async (text, channel) => { const r = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ messages: [{ role: 'user', content: text }], deviceId: 'test-device-3', channel }) }); return { status: r.statusCode, ...JSON.parse(r.body || '{}') }; };
(async () => {
  script = [{ content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn', usage: {} }];
  await ask('hi', 'whatsapp');
  ok('the lucky-numbers tool is not offered on WhatsApp', !requests[0].tools.some((t) => t.name === 'generate_lucky_numbers') && requests[0].tools.length > 5);
  script = [{ content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn', usage: {} }];
  await ask('hi', 'web');
  ok('the website still has it', requests[1].tools.some((t) => t.name === 'generate_lucky_numbers'));
  const sys = JSON.stringify(requests[0].system);
  ok('the prompt says no lottery results, nothing but the NLA website', /never states National Lottery draw results/.test(sys) && /nlasvg\.net/.test(sys));
  // the WhatsApp guard, in front of the model
  const root = require('path').join(__dirname, '../netlify/functions/');
  const W = require(root + 'whatsapp.js')._test;
  for (const t of ['What were the lotto numbers last night?', 'super 6 results', 'Play 4 draw results please', 'any 3D results?', 'give me lucky numbers', 'what is the jackpot', 'winning numbers for tonight', 'NLA draw'])
    ok('guard catches: ' + t, W.LOTTERY.test(t));
  for (const t of ['show me a tour of Kingstown', 'where can I eat roti', 'ferry to Bequia', 'I want a 3D printer', 'what events are on this week'])
    ok('guard leaves alone: ' + t, !W.LOTTERY.test(t));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
