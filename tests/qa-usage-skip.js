// AVA's daily quality check must not count as visitors or cost in the usage numbers, but real questions must.
// Run: node tests/qa-usage-skip.js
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
global.fetch = async (url, opts) => {
  if (!String(url).includes('api.anthropic.com')) return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  const r = { content: [{ type: 'text', text: 'Hello.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } };
  return { ok: true, status: 200, json: async () => r, text: async () => JSON.stringify(r) };
};
process.env.ADMIN_SECRET = 'secret-for-test';
const { handler } = require('../netlify/functions/ava-chat.js');
const call = async (headers, extra) => handler({ httpMethod: 'POST', headers, body: JSON.stringify(Object.assign({ messages: [{ role: 'user', content: 'hello there' }] }, extra)) });
const usage = () => inserts.filter(([t]) => t === 'usage_log').length;
(async () => {
  let n = usage();
  await call({}, { deviceId: 'real-visitor' });
  ok('a real visitor question is logged', usage() === n + 1);
  n = usage();
  await call({ 'x-agent-key': 'secret-for-test' }, { qa: true });
  ok('the daily quality check with the right key is not logged', usage() === n);
  n = usage();
  await call({}, { qa: true });
  ok('qa flag without the key is still logged (cannot be used to hide usage)', usage() === n + 1);
  n = usage();
  await call({ 'x-agent-key': 'wrong' }, { qa: true });
  ok('qa flag with a wrong key is still logged', usage() === n + 1);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
