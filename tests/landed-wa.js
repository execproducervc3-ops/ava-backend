process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost'; process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const assert = require('assert');
const W = require('../netlify/functions/landed-wa');
let pass = 0, fail = 0; const t = async (n, f) => { try { await f(); pass++; } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };
const okFetch = (len = 10) => async () => ({ ok: true, arrayBuffer: async () => new Uint8Array(len).buffer });
const URL1 = 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages/MM1/Media/ME1';
const photo = (read, over = {}) => W.fromPhoto({ url: URL1, type: 'image/jpeg', auth: 'Basic x', read, ...over });
(async () => {
  await t('only Twilio addresses are fetched', () => { assert.ok(W.twilioMedia(URL1)); assert.ok(W.twilioMedia('https://media.twiliocdn.com/x')); assert.ok(!W.twilioMedia('https://evil.com/api.twilio.com')); assert.ok(!W.twilioMedia('http://api.twilio.com/x')); assert.ok(!W.twilioMedia('https://api.twilio.com.evil.com/x')); });
  global.fetch = okFetch();
  await t('item photo gives a landed estimate and remembers it', async () => {
    const r = await photo(async () => ({ kind: 'goods', currency: 'USD', items: [{ description: 'sunglasses', short_name: 'Sunglasses', unit_price: 50, quantity: 1, est_weight_lb: 1 }] }));
    assert.ok(/I read: sunglasses at US\$50\.00/.test(r.reply) && /Landed in St Vincent: EC\$/.test(r.reply) && /real package weight/.test(r.reply) && r.landed.items.length === 1);
  });
  await t('weight reply redoes it', async () => {
    const r = await photo(async () => ({ kind: 'goods', currency: 'USD', items: [{ description: 'sunglasses', unit_price: 50, quantity: 1, est_weight_lb: 1 }] }));
    const f = W.weightFollowUp(r.landed, '3 lb'); assert.ok(/With 3 lb/.test(f) && /Landed in St Vincent/.test(f));
    assert.strictEqual(W.weightFollowUp(r.landed, 'what is the duty on shoes'), null);
    assert.strictEqual(W.weightFollowUp(r.landed, '3 lb', Date.now() + 31 * 60000), null);
    assert.strictEqual(W.weightFollowUp(null, '3'), null); assert.strictEqual(W.weightFollowUp(r.landed, '900'), null);
  });
  const veh = (o = {}) => ({ kind: 'vehicle', currency: 'USD', items: [], vehicle: { make_model: 'Toyota Aqua', year: 2019, engine_cc: 1500, fuel: 'Hybrid(Petrol)', seats: 5, fob_usd: 6000, total_usd: 7500, total_to: 'Kingstown', ...o } });
  await t('vehicle listing delivered to Kingstown gives the landed cost', async () => { const r = await photo(async () => veh()); assert.ok(/I read 2019 Toyota Aqua/.test(r.reply) && /Estimated landed cost: EC\$/.test(r.reply) && /30% of CIF/.test(r.reply)); });
  await t('vehicle with a total to another port asks for shipping, then a number finishes it', async () => { const r = await photo(async () => veh({ total_usd: 6400, total_to: 'Mombasa' })); assert.ok(/shipping to Kingstown/.test(r.reply) && r.landed.vehicle); const f = W.vehicleFollowUp(r.landed, '1,500'); assert.ok(/Estimated landed cost/.test(f)); assert.strictEqual(W.vehicleFollowUp(r.landed, 'hello'), null); assert.strictEqual(W.weightFollowUp(r.landed, '3'), null); });
  await t('vehicle missing the engine size says what is missing', async () => assert.ok(/engine size/.test((await photo(async () => veh({ engine_cc: null }))).reply)));
  await t('a pick-up listing asks for the gross vehicle weight', async () => assert.ok(/gross vehicle weight/.test((await photo(async () => veh({ make_model: 'Toyota Hilux' }))).reply)));
  await t('electric vehicle is declined', async () => assert.ok(/battery size/.test((await photo(async () => veh({ fuel: 'Electric' }))).reply)));
  await t('no priced item is said plainly', async () => assert.ok(/couldn't find an item with a price/.test((await photo(async () => ({ kind: 'goods', items: [{ description: 'x', unit_price: 0 }] }))).reply)));
  await t('the caption is passed to the reader, trimmed', async () => { let got; await photo(async (l, ms, note) => { got = note; return { kind: 'goods', items: [] }; }, { note: 'x'.repeat(500) }); assert.strictEqual(got.length, 300); });
  await t('no price in the picture explains what to include', async () => { const r = await photo(async () => ({ kind: 'goods', items: [] })); assert.ok(/caption/.test(r.reply) && /weight in lb/.test(r.reply)); });
  await t('foreign currency is declined', async () => assert.ok(/GBP/.test((await photo(async () => ({ kind: 'goods', currency: 'GBP', items: [{ description: 'dress', unit_price: 20 }] }))).reply)));
  await t('reader failure falls back to typing', async () => assert.ok(/type the item/.test((await photo(async () => { throw new Error('x'); })).reply)));
  await t('non-image type refused', async () => assert.ok(/JPEG, PNG or WebP/.test((await photo(async () => ({}), { type: 'audio/ogg' })).reply)));
  await t('oversize picture refused', async () => { global.fetch = okFetch(5 * 1024 * 1024); assert.ok(/too big/.test((await photo(async () => ({}))).reply)); global.fetch = okFetch(); });
  await t('non-Twilio address refused, nothing fetched', async () => { let called = false; global.fetch = async () => { called = true; return { ok: true }; }; const r = await photo(async () => ({}), { url: 'https://evil.com/x' }); assert.ok(!called && /couldn't open/.test(r.reply)); });
  console.log(fail ? `landed-wa: ${pass} passed, ${fail} failed` : `landed-wa: all ${pass} pass`); process.exit(fail ? 1 : 0);
})();
