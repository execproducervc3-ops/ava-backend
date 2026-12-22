const assert = require('assert');
const H = require('../netlify/functions/health-core');
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };
// tiny in-memory stand-in for a Netlify Blobs store
const mem = () => { const m = new Map(); return { m, setJSON: async (k, v) => m.set(k, JSON.stringify(v)), get: async (k) => m.has(k) ? JSON.parse(m.get(k)) : null, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ blobs: [...m.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) }; };
const now = Date.UTC(2026, 11, 22, 17, 0);
const ev = (kind, ago, x = {}) => ({ at: now - ago * 60e3, kind, ...x });
(async () => {
  await t('events are written, read back in time order and pruned after 7 days', async () => {
    const st = mem();
    await H.record(st, 'model_error', { status: 529 }, now - 10 * 864e5); await H.record(st, 'tool_error', { tool: 'query_news', message: 'x' }, now - 5 * 60e3); await H.record(st, 'model_error', { status: 500 }, now - 60e3);
    const r = await H.recent(st, now - 864e5, now); assert.deepStrictEqual(r.map(e => e.kind), ['tool_error', 'model_error']);
    assert.strictEqual(await H.prune(st, now), 1); assert.strictEqual(st.m.size, 2);
  });
  await t('recording never throws, even with no store or a failing one', async () => {
    assert.strictEqual(await H.record(null, 'x', {}), false); assert.strictEqual(await H.record({ setJSON: async () => { throw new Error('boom'); } }, 'x', {}), false);
  });
  await t('long error text is cut', async () => { const st = mem(); await H.record(st, 'tool_error', { message: 'x'.repeat(5000) }, now); assert((await H.recent(st, 0, now))[0].message.length <= 300); });
  await t('three model failures in 15 minutes alert; two do not', () => {
    assert.strictEqual(H.decide([ev('model_error', 3, { status: 529 }), ev('model_error', 2, { status: 529 })], {}, now).length, 0);
    const a = H.decide([1, 2, 3].map(i => ev('model_error', i, { status: 529 })), {}, now); assert.strictEqual(a.length, 1); assert(/3 times/.test(a[0].text));
  });
  await t('failures older than 15 minutes do not count', () => assert.strictEqual(H.decide([20, 25, 30].map(i => ev('model_error', i, { status: 529 })), {}, now).length, 0));
  await t('the alert says what to check for a bad key and for no credit', () => {
    assert(/ANTHROPIC_API_KEY/.test(H.decide([1, 2, 3].map(i => ev('model_error', i, { status: 401 })), {}, now)[0].text));
    assert(/balance/i.test(H.decide([1, 2, 3].map(i => ev('model_error', i, { status: 400, message: 'Your credit balance is too low' })), {}, now)[0].text) || /balance/i.test(H.decide([1, 2, 3].map(i => ev('model_error', i, { status: 402 })), {}, now)[0].text));
  });
  await t('the same alert is not repeated within 2 hours, then is', () => {
    const evs = [1, 2, 3].map(i => ev('model_error', i, { status: 529 }));
    assert.strictEqual(H.decide(evs, { model_error: now - 3600e3 }, now).length, 0);
    assert.strictEqual(H.decide(evs, { model_error: now - 3 * 3600e3 }, now).length, 1);
  });
  await t('a tool failing 3 times alerts by name; different tools do not add up', () => {
    const a = H.decide([1, 2, 3].map(i => ev('tool_error', i, { tool: 'query_legal_info', message: 'ENOENT' })), {}, now); assert.strictEqual(a.length, 1); assert(/query_legal_info/.test(a[0].text) && /ENOENT/.test(a[0].text));
    assert.strictEqual(H.decide([ev('tool_error', 1, { tool: 'a' }), ev('tool_error', 2, { tool: 'b' }), ev('tool_error', 3, { tool: 'c' })], {}, now).length, 0);
  });
  await t('backup-model answers and timeouts alert at 5', () => {
    assert.strictEqual(H.decide([1, 2, 3, 4].map(i => ev('model_fallback', i)), {}, now).length, 0);
    assert.strictEqual(H.decide([1, 2, 3, 4, 5].map(i => ev('model_fallback', i)), {}, now).length, 1);
    assert.strictEqual(H.decide([1, 2, 3, 4, 5].map(i => ev('model_timeout', i)), {}, now).length, 1);
  });
  await t('failed question checks and stale knowledge alert once per set', () => {
    const a = H.decide([ev('qa_fail', 60, { id: 'id-card' }), ev('qa_fail', 61, { id: 'vehicle-surcharge' })], {}, now); assert.strictEqual(a.length, 1); assert(/id-card/.test(a[0].text));
    const s = H.decide([ev('stale', 600, { area: 'Electoral schedule' })], {}, now); assert(/Electoral schedule/.test(s[0].text));
    assert.strictEqual(H.decide([ev('stale', 600, { area: 'Electoral schedule' })], { 'stale:Electoral schedule': now - 3600e3 }, now).length, 0);
  });
  await t('the Health tab report: counts, failing tools and an overall status', () => {
    const none = H.report([], now); assert.strictEqual(none.status, 'ok'); assert.strictEqual(none.counts.model_error, 0);
    const some = H.report([ev('model_error', 300, { status: 529 }), ev('tool_error', 400, { tool: 'query_news' }), ev('model_fallback', 5)], now);
    assert.strictEqual(some.status, 'watch'); assert.strictEqual(some.counts.model_fallback, 1); assert.strictEqual(some.tools.query_news, 1);
    assert.strictEqual(H.report([1, 2, 3].map(i => ev('model_error', i)), now).status, 'bad');
    assert.strictEqual(H.report([ev('model_error', 3000)], now).counts.model_error, 0, 'older than 24h is not counted');
    assert.strictEqual(H.report(Array.from({ length: 50 }, (_, i) => ev('tool_error', i + 1)), now).recent.length, 30);
  });
  console.log(fail ? `health: ${fail} failed, ${pass} passed` : `health: all ${pass} pass`); process.exit(fail ? 1 : 0);
})();
