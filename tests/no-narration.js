// AVA must never show the person her thinking-aloud. Text written before or between tool calls (and while a search is paused)
// is dropped; only the answer after the lookups is sent. If a turn ends with no answer, one plain last call still answers.
// Run: node tests/no-narration.js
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
const askWA = async (text) => { const r = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ messages: [{ role: 'user', content: text }], deviceId: 'wa-test', channel: 'whatsapp' }) }); return { status: r.statusCode, ...JSON.parse(r.body || '{}') }; };
const { answerText } = require('../netlify/functions/ava-chat.js');
const T = (text) => ({ type: 'text', text });
const U = { usage: {} };
(async () => {
  // pure function
  ok('plain text is kept whole', answerText([T('Hello'), T('there')], false) === 'Hello\n\nthere');
  ok('text before a tool call is dropped', answerText([T('Let me look that up.'), { type: 'tool_use', id: 'x', name: 'query_directory', input: {} }], true) === '');
  ok('a paused search gives nothing yet', answerText([T('Let me retry the web search.'), { type: 'server_tool_use', id: 's', name: 'web_search', input: {} }], true) === '');
  ok('only the text after a finished search is kept', answerText([T('Let me search.'), { type: 'server_tool_use', id: 's', name: 'web_search', input: {} }, { type: 'web_search_tool_result', tool_use_id: 's', content: [] }, T('The flag has three bands.')], false) === 'The flag has three bands.');
  ok('thinking blocks are not tools and not text', answerText([{ type: 'thinking', thinking: 'hmm' }, T('Answer.')], false) === 'Answer.');
  ok('a search with no text after it gives nothing', answerText([T('Searching.'), { type: 'server_tool_use', id: 's', name: 'web_search', input: {} }, { type: 'web_search_tool_result', tool_use_id: 's', content: [] }], false) === '');

  // end to end: narration before a tool call never reaches the person
  script = [
    { content: [T('Let me look that up.'), { type: 'tool_use', id: 't1', name: 'query_directory', input: { category: 'pharmacy' } }], stop_reason: 'tool_use', ...U },
    { content: [T('Neither tool had flag details, so I\'ll check the web.'), { type: 'tool_use', id: 't2', name: 'query_directory', input: { category: 'pharmacy' } }], stop_reason: 'tool_use', ...U },
    { content: [T('The flag is a vertical tricolour of blue, gold and green.')], stop_reason: 'end_turn', ...U },
  ];
  let r = await ask('Tell me about the national flag');
  ok('only the final answer is sent', r.text === 'The flag is a vertical tricolour of blue, gold and green.', JSON.stringify(r.text));
  ok('none of the thinking-aloud is in it', !/Let me|Neither tool|I'll check/.test(r.text || ''));

  // the loop ends on a tool call with no answer: one last plain call answers instead of showing the narration
  script = [1, 2, 3, 4].map((i) => ({ content: [T(`Let me retry number ${i}.`), { type: 'tool_use', id: 't' + i, name: 'query_directory', input: { category: 'pharmacy' } }], stop_reason: 'tool_use', ...U }));
  script.push({ content: [T('I could not find the flag details, but I can tell you where to look.')], stop_reason: 'end_turn', ...U });
  requests.length = 0;
  r = await ask('Tell me about the national flag');
  ok('with no answer after four rounds, the last plain call answers', /could not find the flag details/.test(r.text || '') && !/Let me retry/.test(r.text || ''), JSON.stringify(r.text));
  ok('that last call forbids tools', requests.length === 5 && requests[4].tool_choice && requests[4].tool_choice.type === 'none');

  // a search inside one response: the words before it are dropped, the answer after it kept
  script = [{ content: [T('Let me retry the web search.'), { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'svg flag' } }, { type: 'web_search_tool_result', tool_use_id: 's1', content: [] }, T('The flag was adopted in 1985.')], stop_reason: 'end_turn', ...U }];
  r = await ask('Tell me about the national flag');
  ok('web search narration is dropped, the answer kept', r.text === 'The flag was adopted in 1985.', JSON.stringify(r.text));

  // a paused search: its text is dropped, the continuation is the answer
  script = [
    { content: [T('Searching now.'), { type: 'server_tool_use', id: 's2', name: 'web_search', input: { query: 'x' } }], stop_reason: 'pause_turn', ...U },
    { content: [T('Here is the answer.')], stop_reason: 'end_turn', ...U },
  ];
  r = await ask('Tell me about the national flag');
  ok('a paused turn adds nothing, the continuation is sent', r.text === 'Here is the answer.', JSON.stringify(r.text));

  // an ordinary answer is untouched
  script = [{ content: [T('Kingstown is the capital.')], stop_reason: 'end_turn', ...U }];
  r = await ask('capital?');
  ok('a plain answer is unchanged', r.text === 'Kingstown is the capital.');

  // WhatsApp gets the rule written down too
  requests.length = 0; script = [{ content: [T('Kingstown.')], stop_reason: 'end_turn', ...U }];
  await askWA('capital?');
  ok('the WhatsApp style tells her not to narrate', JSON.stringify(requests[0].system).includes('Never describe what you are doing'));

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
