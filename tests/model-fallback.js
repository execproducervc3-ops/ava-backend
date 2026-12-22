// The main model failing must not mean AVA failing: a transient error is retried once on the backup model, a tool that throws
// does not sink the answer, and a dead key is reported honestly rather than retried. No network: fetch is replaced.
process.env.SUPABASE_URL = 'http://localhost:1'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.ANTHROPIC_API_KEY = 'k';
const assert = require('assert');
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };
const ok = (text, content) => ({ ok: true, status: 200, json: async () => ({ content: content || [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }), text: async () => '' });
const bad = (status, body) => ({ ok: false, status, text: async () => body || 'err', json: async () => ({}) });
let calls;
const run = async (script, channel) => {
  calls = [];
  global.fetch = async (url, opts) => { if (!/anthropic/.test(url)) return bad(500); const b = JSON.parse(opts.body); calls.push({ model: b.model, tools: (b.tools || []).map(x => x.name), body: b }); return script(calls.length, b); };
  delete require.cache[require.resolve('../netlify/functions/ava-chat.js')];
  const h = require('../netlify/functions/ava-chat.js').handler;
  const r = await h({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ channel, messages: [{ role: 'user', content: 'hello there' }] }) });
  return { r, j: JSON.parse(r.body) };
};
(async () => {
  await t('overloaded main model -> answered by the backup model', async () => {
    const { r, j } = await run(n => n === 1 ? bad(529, 'overloaded') : ok('Backup answer'));
    assert.strictEqual(r.statusCode, 200); assert.strictEqual(j.text, 'Backup answer'); assert.strictEqual(calls.length, 2);
    assert.notStrictEqual(calls[1].model, calls[0].model);
  });
  await t('the backup model is only offered AVA\'s own lookups (no web search or code execution)', async () => {
    await run(n => n === 1 ? bad(503) : ok('x'));
    assert(calls[0].tools.includes('web_search')); assert(!calls[1].tools.includes('web_search') && !calls[1].tools.includes('code_execution'));
    assert(calls[1].tools.includes('query_directory'));
  });
  await t('rate limit (429) is retried on the backup too', async () => { const { j } = await run(n => n === 1 ? bad(429) : ok('ok again')); assert.strictEqual(j.text, 'ok again'); });
  await t('a bad key (401) is not retried and AVA says she is on a break', async () => {
    const { r, j } = await run(() => bad(401, 'invalid x-api-key')); assert.strictEqual(calls.length, 1); assert(j.unavailable && /break/.test(j.text)); assert.strictEqual(r.statusCode, 200);
  });
  await t('no credit (400 credit balance) is not retried', async () => { const { j } = await run(() => bad(400, 'Your credit balance is too low')); assert.strictEqual(calls.length, 1); assert(j.unavailable); });
  await t('both models failing ends in the honest on-a-break message, not a crash', async () => { const { r, j } = await run(() => bad(529)); assert.strictEqual(calls.length, 2); assert(j.unavailable); assert.strictEqual(r.statusCode, 200); });
  await t('a normal answer uses one call and the main model only', async () => { const { j } = await run(() => ok('Fine')); assert.strictEqual(j.text, 'Fine'); assert.strictEqual(calls.length, 1); });
  await t('lottery tool is never offered on WhatsApp, on either model', async () => {
    await run(n => n === 1 ? bad(529) : ok('x'), 'whatsapp'); assert(calls.every(c => !c.tools.includes('generate_lucky_numbers')));
  });
  await t('a lookup that throws does not sink the answer', async () => {
    require('../netlify/functions/ava-core.js').queryNewsDB = async () => { throw new Error('db down'); };
    const { r, j } = await run((k, b) => {
      if (k === 1) return ok('', [{ type: 'tool_use', id: 't1', name: 'query_news', input: { topic: 'latest' } }]);
      const last = b.messages[b.messages.length - 1]; const res = JSON.stringify(last.content);
      return ok(/lookup failed/.test(res) ? 'I could not check that right now.' : 'unexpected');
    });
    assert.strictEqual(r.statusCode, 200); assert(/could not check/.test(j.text), JSON.stringify(j).slice(0, 200));
  });
  console.log(fail ? `model-fallback: ${fail} failed, ${pass} passed` : `model-fallback: all ${pass} pass`);
  process.exit(fail ? 1 : 0);
})();
