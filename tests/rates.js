// Exchange rates a company has used are remembered per currency and offered on the next entry; an old one is flagged.
// Run: node tests/rates.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'rates-test';
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) }); return JSON.parse(r.body); };
const draft = (extra = {}) => ({ invoice: { number: 'T1', currency: 'TTD', incoterm: 'FOB', seller: { name: 'S', country: 'TT' }, buyer: { name: 'B' }, charges: { external_freight: 300 }, lines: [{ description: 'x', quantity: 1, unit: 'EA', amount: 1000, origin: 'TT', net_kg: 5 }] }, transport: { kind: 'bl', number: 'B1', gross_kg: 6 }, items: [{ code: '04061000000', source: 'broker', confidence: 1 }], acks: {}, ...extra });
(async () => {
  ok('nothing remembered at first', Object.keys((await call('rates')).rates).length === 0);
  await call('save', { entry: { draft: draft({ exchangeRate: 0.4313, costCurrency: { external_freight: 'BBD' }, rates: { BBD: 1.3568 } }), status: 'draft' } });
  let R = (await call('rates')).rates;
  ok('saving an entry remembers its TT$ rate', R.TTD && R.TTD.rate === 0.4313 && R.TTD.at);
  ok('... and the BB$ rate it used for freight', R.BBD && R.BBD.rate === 1.3568);
  ok('US$ and EC$ are not stored (they fill in by themselves)', !R.USD && !R.XCD);
  await call('save', { entry: { draft: draft({ exchangeRate: 0.4319 }), status: 'draft' } });
  ok('a newer rate replaces the old one', (await call('rates')).rates.TTD.rate === 0.4319);
  // the engine: a rate filled in from memory is noted; an old one asks to be checked
  const d1 = draft({ exchangeRate: 0.4319, rateFrom: { TTD: { rate: 0.4319, at: new Date(Date.now() - 2 * 864e5).toISOString() } } });
  ok('a recent remembered rate is noted', gl.prepare(d1).checks.some(c => c.level === 'ok' && /TTD rate 0\.4319 filled in from the last TTD entry \(2 days ago\)/.test(c.msg)));
  const d2 = draft({ exchangeRate: 0.4319, rateFrom: { TTD: { rate: 0.4319, at: new Date(Date.now() - 20 * 864e5).toISOString() } } });
  ok('one 20 days old asks to be checked against Customs\' rate', gl.prepare(d2).checks.some(c => c.level === 'check' && /TTD rate 0\.4319 is the one last used.*20 days ago/.test(c.msg)));
  const d3 = { ...d2, exchangeRate: 0.4325 };
  ok('once the broker changes it, no more question', !gl.prepare(d3).checks.some(c => /last used/.test(c.msg)));
  // Customs' rate table: one for every company, kept by the owner
  let r = await call('adminRateSet', { code: 'ttd', rate: 0.4313, from: '2026-12-01' });
  ok('the owner adds TT$ to Customs\' table', r.ok && r.customs.TTD.rate === 0.4313 && r.customs.TTD.from === '2026-12-01');
  ok('a code that isn\'t a currency is refused', !!(await call('adminRateSet', { code: 'TTS', rate: 0.43 })).error);
  ok('EC$ can\'t be given a rate', !!(await call('adminRateSet', { code: 'XCD', rate: 1 })).error);
  ok('every company gets the table with its own rates', (await call('rates')).customs.TTD.rate === 0.4313);
  let ar = await call('adminRates');
  ok('the owner sees rates companies used that aren\'t in the table (BB$)', ar.used.some(u => u.code === 'BBD' && !u.inTable) && ar.canEdit === true);
  ok('... and a company rate newer than the table', ar.used.some(u => u.code === 'TTD' && u.inTable));
  r = await call('adminRateDelete', { code: 'TTD' });
  ok('a rate can be taken out of the table', r.ok && !r.customs.TTD);
  // currency codes
  const p1 = gl.prepare(draft({ exchangeRate: 0.43, invoice: { ...draft().invoice, currency: 'TTS' } }));
  ok('a currency code that doesn\'t exist is stopped, with the near ones', p1.checks.some(c => c.level === 'stop' && /TTS isn't a currency code\. Did you mean .*TTD/.test(c.msg)), p1.checks.filter(c => /currency code/.test(c.msg)).map(c => c.msg).join(' / '));
  const p2 = gl.prepare(draft({ exchangeRate: 1.6, invoice: { ...draft().invoice, currency: 'DKK', seller: { name: 'Nuuk Seafood', country: 'GL' } } }));
  ok('Greenland: DKK is a real code, no stop', !p2.checks.some(c => /isn't a currency code/.test(c.msg)));
  const p3 = gl.prepare(draft({ exchangeRate: 2.717, invoice: { ...draft().invoice, currency: 'USD', currency_printed: '$', seller: { name: 'S', country: 'TT' } } }));
  ok('a bare "$" from a Trinidad seller asks to confirm the currency', p3.checks.some(c => c.level === 'check' && /shows only "\$" and the seller is in TT/.test(c.msg)));
  const p4 = gl.prepare(draft({ exchangeRate: 2.717, invoice: { ...draft().invoice, currency: 'USD', currency_printed: '$', seller: { name: 'S', country: 'US' } } }));
  ok('... but not from a US seller', !p4.checks.some(c => /shows only "\$"/.test(c.msg)));
  const p5 = gl.prepare(draft({ exchangeRate: 0.4313, rateFrom: { TTD: { rate: 0.4313, at: '2026-11-01T00:00:00Z', source: 'customs', from: '2026-12-01' } } }));
  ok('a rate from Customs\' table is named as such, with no age question', p5.checks.some(c => /Customs' rate from Green Lane's table \(from 2026-12-01\)/.test(c.msg)) && !p5.checks.some(c => /last used/.test(c.msg)));
  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
