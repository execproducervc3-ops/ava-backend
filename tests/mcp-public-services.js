// The Claude connector offers query_public_services and answers it with real numbers.
// Run: node tests/mcp-public-services.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
// No database here: the lookup falls back to the bundled numbers.
const sp = require.resolve('@supabase/supabase-js');
const mk = () => { const h = { get: (o, k) => (k in o ? o[k] : (() => new Proxy(o, h))) }; return new Proxy({ then: (res) => res({ data: null, error: { message: 'relation "public_services" does not exist' } }) }, h); };
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => ({ from: () => mk(), rpc: async () => ({ data: null, error: null }) }) } };
const { handler } = require('../netlify/functions/mcp-server.js');
const rpc = async (method, params, id) => {
  const r = await handler({ httpMethod: 'POST', path: '/mcp', headers: { host: 'x.test', 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  const m = /data: (.*)/.exec(r.body); return JSON.parse(m ? m[1] : r.body);
};
(async () => {
  const list = await rpc('tools/list', {}, 1);
  const t = (list.result.tools || []).find((x) => x.name === 'query_public_services');
  ok('the tool is listed', !!t, JSON.stringify(list).slice(0, 200));
  ok('it asks for a query and an optional island', t && t.inputSchema.required.includes('query') && !t.inputSchema.required.includes('island'));
  const call = await rpc('tools/call', { name: 'query_public_services', arguments: { query: 'NEMO' } }, 2);
  const out = JSON.parse(call.result.content[0].text);
  ok('NEMO comes back with its numbers and the source', out.results[0].name.includes('NEMO') && /456-2975/.test(out.results[0].phone) && /public service directory/.test(out.source), JSON.stringify(out).slice(0, 300));
  const island = JSON.parse((await rpc('tools/call', { name: 'query_public_services', arguments: { query: 'customs', island: 'Bequia' } }, 3)).result.content[0].text);
  ok('island narrows it', island.results.length && island.results.every((r) => r.island === 'Bequia'), JSON.stringify(island).slice(0, 300));
  const none = JSON.parse((await rpc('tools/call', { name: 'query_public_services', arguments: { query: 'zzzqqq' } }, 4)).result.content[0].text);
  ok('no match says so and gives no numbers', none.results.length === 0 && /No match/.test(none.note));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
