// End to end through AVA's chat handler with a pretend model: asked for a public office's number, the model calls
// query_public_services, gets the real number back, and the rules for the model travel with it.
// Run: node tests/public-services-chat.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.ANTHROPIC_API_KEY ||= 'k';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

// A database that answers every query with "nothing" (so the bundled numbers are used).
const mk = () => { const h = { get: (o, k) => (k in o ? o[k] : (() => new Proxy(o, h))) }; return new Proxy({ then: (res) => res({ data: [], error: null, count: 0 }), single: async () => ({ data: null, error: null }), maybeSingle: async () => ({ data: null, error: null }) }, h); };
const inserts = [];
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => ({ from: (t) => new Proxy(mk(), { get: (o, k) => (k === 'insert' ? (row) => { inserts.push([t, row]); return mk(); } : o[k]) }), rpc: async () => ({ data: null, error: null }), storage: { from: () => mk() } }) } };

const requests = [];
let script = [];
global.fetch = async (url, opts) => {
  if (!String(url).includes('api.anthropic.com')) return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
  requests.push(JSON.parse(opts.body));
  const next = script.shift();
  return { ok: true, status: 200, json: async () => next, text: async () => JSON.stringify(next) };
};

const { handler } = require('../netlify/functions/ava-chat.js');
const ask = async (text) => {
  const r = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ messages: [{ role: 'user', content: text }], deviceId: 'test-device-1' }) });
  return { status: r.statusCode, ...JSON.parse(r.body || '{}') };
};

(async () => {
  const tools = [];
  script = [
    { content: [{ type: 'tool_use', id: 't1', name: 'query_public_services', input: { query: 'police station Georgetown' } }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } },
    { content: [{ type: 'text', text: "Georgetown police station: 458-6229 (from the Government's directory)." }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } },
  ];
  const r = await ask("what's the number for the Georgetown police station?");
  ok('the chat answers', r.status === 200 && /458-6229/.test(r.text || ''), JSON.stringify(r).slice(0, 300));
  ok('the tool is offered to the model', requests[0].tools.some((t) => t.name === 'query_public_services'));
  ok("the system prompt tells it to use the tool first", JSON.stringify(requests[0].system).includes('query_public_services BEFORE'));
  const result = JSON.stringify(requests[1].messages.slice(-1)[0].content);
  ok('the real number goes back to the model as the tool result', result.includes('458-6229') && result.includes('Police Station, Georgetown'), result.slice(0, 300));
  ok('the rules for the model go with it', result.includes('Never invent') && result.includes('999 or 911'));

  requests.length = 0;
  script = [
    { content: [{ type: 'tool_use', id: 't2', name: 'query_public_services', input: { query: 'zzzqqq office' } }], stop_reason: 'tool_use', usage: {} },
    { content: [{ type: 'text', text: "AVA doesn't have that number." }], stop_reason: 'end_turn', usage: {} },
  ];
  await ask('number for the zzzqqq office');
  const none = JSON.stringify(requests[1].messages.slice(-1)[0].content);
  ok('no match tells the model not to guess', none.includes('Do not guess a number'), none.slice(0, 300));
  const miss = inserts.find(([t, row]) => t === 'unanswered_queries' && row.category_guess === 'public_service_phone');
  ok('a number AVA could not give is logged for the phone-number agent', miss && miss[1].query_text === 'phone number: zzzqqq office', JSON.stringify(inserts));
  ok('a number AVA could give is not logged', !inserts.some(([t, row]) => row.query_text === 'phone number: police station Georgetown'));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
