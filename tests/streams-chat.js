// End to end through AVA's chat handler with a pretend model: asked for a public office's number, the model calls
// query_public_services, gets the real number back, and the rules for the model travel with it.
// Run: node tests/streams-chat.js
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
const ask = async (text) => { const r = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ messages: [{ role: 'user', content: text }], deviceId: 'test-device-2' }) }); return { status: r.statusCode, ...JSON.parse(r.body || '{}') }; };
(async () => {
  script = [
    { content: [{ type: 'tool_use', id: 't1', name: 'query_live_streams', input: { query: 'nine mornings' } }], stop_reason: 'tool_use', usage: {} },
    { content: [{ type: 'text', text: 'Live now: https://www.facebook.com/rp/videos/9' }], stop_reason: 'end_turn', usage: {} },
  ];
  const r = await ask('where can I watch Nine Mornings?');
  ok('the chat answers', r.status === 200 && /facebook/.test(r.text || ''), JSON.stringify(r).slice(0, 200));
  ok('the tool is offered', requests[0].tools.some((t) => t.name === 'query_live_streams'));
  ok('the prompt says to check streams for events too', JSON.stringify(requests[0].system).includes('query_live_streams'));
  const result = JSON.stringify(requests[1].messages.slice(-1)[0].content);
  ok('the live link and the replay come back, live first', result.includes('LIVE NOW') && result.includes('https://www.facebook.com/rp/videos/9') && result.includes('Replay') && result.includes('abcdefghijk') && result.indexOf('LIVE NOW') < result.indexOf('Replay'), result.slice(0, 400));
  ok('the rules for the model travel with it', result.includes('Never invent'));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
