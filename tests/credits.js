// Per entry (credits): buying with Square (faked), starting an entry, caps, the waybill lock, owner tools.
// Run: node tests/credits.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'credits-test'; process.env.ANTHROPIC_API_KEY = 'test-key';
for (const k of ['SQUARE_ENV', 'SQUARE_APPLICATION_ID', 'SQUARE_LOCATION_ID', 'SQUARE_ACCESS_TOKEN']) delete process.env[k];
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
// fake Square and fake Claude
let sq = { status: 200, id: 'pay1', amount: null, errors: null }, sent = [];
global.fetch = async (url, opt) => {
  url = String(url);
  if (url.includes('squareupsandbox.com/v2/payments')) { const b = JSON.parse(opt.body); sent.push({ url, b, auth: opt.headers.Authorization });
    if (sq.errors) return { ok: false, status: 402, json: async () => ({ errors: sq.errors }) };
    return { ok: true, status: 200, json: async () => ({ payment: { id: sq.id, status: sq.pstatus || 'COMPLETED', amount_money: { amount: sq.amount != null ? sq.amount : b.amount_money.amount, currency: 'USD' }, receipt_url: 'https://squareup.com/receipt/preview/' + sq.id } }) }; }
  if (url.includes('anthropic')) return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: JSON.stringify({ lines: [{ n: 0, hs6: '820520', reason: 'hammers' }] }) }], usage: { input_tokens: 10, output_tokens: 5 } }) };
  throw new Error('no network: ' + url);
};
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js'), C = require('../netlify/functions/greenlane-credits.js');
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}, h = { 'x-gl-pass': 'owner-test' }) => { const r = await handler({ httpMethod: body === null ? 'GET' : 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const base = () => ({ invoice: { number: 'T-1', date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'SUPPLIER', country: 'US' }, buyer: { name: 'TEST IMPORTER' }, charges: {}, lines: [{ description: 'Claw hammer', quantity: 24, unit: 'EA', unit_price: 9, amount: 216, origin: 'CN' }] },
  transport: { kind: 'awb', number: 'BQN2504', from: 'Aguadilla', pieces: 3, gross_kg: 410, freight: 310 }, manifest: { manifest_ref: '2026 38', bol_reference: 'BQN2504', packages: 3, package_code: 'PK', gross_kg: 410, location_code: 'AIACS', bol_nature: '23', consignee_code: 'C0000001' },
  consigneeCode: 'C0000001', exchangeRate: 2.717, acks: {}, overrides: {}, items: [{ code: '82052000000', source: 'broker', confidence: 1 }] });
const signin = async (org, email) => { const owner = { email: 'owner', name: 'o', org: 'main', role: 'owner' }; const u = await A.createUser(gl.store(fakeStore), owner, { org, email, name: 'B', role: 'admin' });
  let t = (await call('signin', { email, password: u.tempPassword }, {}, {})).token; await call('password', { old: u.tempPassword, new: org + '-password-1' }, {}, { 'x-gl-session': t });
  return { 'x-gl-session': (await call('signin', { email, password: org + '-password-1' }, {}, {})).token }; };

(async () => {
  const st = gl.store(fakeStore), owner = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, owner, { name: 'Credit Co', plan: 'per-entry' }); await A.createOrg(st, owner, { name: 'Monthly Co', plan: 'monthly' });
  const H = await signin('credit-co', 'b@credit.test'), M = await signin('monthly-co', 'b@monthly.test');

  // ---- nothing yet
  let i = await call('credits', null, {}, H);
  ok('a new Per entry company gets 3 welcome credits, card payments off', i.payg && i.balance === 3 && i.history[0].kind === 'welcome' && i.square === null && i.priceXCD === 11, JSON.stringify(i));
  await A.updateOrg(st, owner, { id: 'credit-co', plan: 'monthly' }); await A.updateOrg(st, owner, { id: 'credit-co', plan: 'per-entry' });
  ok('switching plans off and back on gives no more', (await C.balance(st, 'credit-co')).balance === 3);
  await A.updateOrg(st, owner, { id: 'monthly-co', plan: 'per-entry' });
  ok('a company moved onto Per entry gets its 3 too', (await C.balance(st, 'monthly-co')).balance === 3);
  await A.updateOrg(st, owner, { id: 'monthly-co', plan: 'monthly' });
  await C.add(st, 'credit-co', -3, 'owner');   // the rest of this test starts from none
  ok('reading needs a started entry', (await call('read', { image: { mediaType: 'image/jpeg', data: 'x' } }, {}, H)).status === 402);
  ok('tariff suggestions need a started entry', (await call('classifyA', { items: [{ description: 'hammers' }] }, {}, H)).status === 402);
  let r = await call('creditStart', {}, {}, H);
  ok('no credits: cannot start an entry', r.status === 402 && r.noCredits, JSON.stringify(r));
  r = await call('buyCredits', { qty: 2, sourceId: 'cnon:card-nonce-ok' }, {}, H);
  ok('card payments not set up: clear message, nothing added', r.status === 503 && (await C.balance(st, 'credit-co')).balance === 0, JSON.stringify(r));

  // ---- buying with Square (test mode)
  Object.assign(process.env, { SQUARE_ENV: 'sandbox', SQUARE_APPLICATION_ID: 'sandbox-sq0idb-test', SQUARE_LOCATION_ID: 'LTEST', SQUARE_ACCESS_TOKEN: 'EAAAtest' });
  i = await call('credits', null, {}, H);
  ok('the page gets the card form settings, never the access token', i.square && i.square.appId === 'sandbox-sq0idb-test' && i.square.env === 'sandbox' && !JSON.stringify(i).includes('EAAAtest'), JSON.stringify(i.square));
  r = await call('buyCredits', { qty: 2, sourceId: 'cnon:card-nonce-ok', idem: 'abc-123' }, {}, H);
  const s0 = sent[0] && sent[0].b;
  ok('2 credits bought', r.status === 200 && r.added === 2 && r.balance === 2, JSON.stringify(r));
  ok('charged US$8.15 (2 × EC$11 at 2.70), to the right location, with the token only', s0 && s0.amount_money.amount === 815 && s0.amount_money.currency === 'USD' && s0.location_id === 'LTEST' && s0.source_id === 'cnon:card-nonce-ok' && s0.idempotency_key === 'abc-123' && sent[0].auth === 'Bearer EAAAtest', JSON.stringify(s0));
  ok('receipt link returned', /receipt/.test(r.receiptUrl || ''));
  r = await call('buyCredits', { qty: 2, sourceId: 'cnon:card-nonce-ok', idem: 'abc-123' }, {}, H);
  ok('the same Square payment is never credited twice', (await C.balance(st, 'credit-co')).balance === 2, JSON.stringify(r));
  sq = { id: 'pay2', errors: [{ code: 'GENERIC_DECLINE', category: 'PAYMENT_METHOD_ERROR' }] };
  r = await call('buyCredits', { qty: 5, sourceId: 'cnon:card-nonce-declined' }, {}, H);
  ok('declined card: plain reason about the bank, nothing added', r.status === 402 && /bank/i.test(r.error) && (await C.balance(st, 'credit-co')).balance === 2, JSON.stringify(r));
  sq = { id: 'pay3', amount: 1 };
  r = await call('buyCredits', { qty: 5, sourceId: 'cnon:x' }, {}, H);
  ok('amount charged not matching: nothing added', r.status === 500 && (await C.balance(st, 'credit-co')).balance === 2, JSON.stringify(r));
  sq = { id: 'pay4' };
  ok('0 credits refused', (await call('buyCredits', { qty: 0, sourceId: 'cnon:x' }, {}, H)).status === 400);
  ok('a Monthly company cannot buy credits', (await call('buyCredits', { qty: 1, sourceId: 'cnon:x' }, {}, M)).status === 400);

  // ---- starting an entry
  r = await call('creditStart', {}, {}, H); const T1 = r.ticket;
  ok('starting an entry uses 1 credit', r.status === 200 && T1 && r.balance === 1 && (await C.balance(st, 'credit-co')).balance === 1, JSON.stringify(r));
  ok('tariff suggestions work on the started entry', (await call('classifyA', { items: [{ description: 'hammers' }], ticket: T1 }, {}, H)).status === 200);
  ok('a made-up ticket does not', (await call('classifyA', { items: [{ description: 'hammers' }], ticket: 'nope123' }, {}, H)).status === 402);

  // save, prepare, entry file
  const e1 = await call('save', { entry: { draft: base(), ticket: T1 } }, {}, H);
  ok('the entry keeps its credit', (await call('get', null, { id: e1.id }, H)).ticket === T1);
  const p = await call('prepare', { draft: base(), entryId: e1.id }, {}, H);
  ok('checks and duty shown, the entry file held back', p.status === 200 && p.creditLocked && !p.xml && p.assessment, JSON.stringify({ l: p.creditLocked, x: !!p.xml }));
  ok('the trial route cannot hand out files', (await call('trialExport', { id: e1.id }, {}, H)).status === 400);
  let x = await call('creditExport', { id: e1.id }, {}, H);
  ok('entry file made', x.status === 200 && /<ASYCUDA/.test(x.xml || '') && x.credits === 1, JSON.stringify(x).slice(0, 200));
  // fixing values: free, no credit used
  const d2 = base(); d2.invoice.lines[0].amount = 999; await call('save', { entry: { id: e1.id, draft: d2 } }, {}, H);
  x = await call('creditExport', { id: e1.id }, {}, H);
  ok('fixing values and downloading again is free', x.status === 200 && (await C.balance(st, 'credit-co')).balance === 1, JSON.stringify(x).slice(0, 160));
  // the page can't swap the ticket on a save
  await call('save', { entry: { id: e1.id, draft: d2, ticket: 'other' } }, {}, H);
  ok('a save never swaps the entry\'s credit', (await call('get', null, { id: e1.id }, H)).ticket === T1);
  // another shipment on the same entry: locked
  const d3 = base(); d3.transport.number = 'BQN9999'; d3.manifest.bol_reference = 'BQN9999'; await call('save', { entry: { id: e1.id, draft: d3 } }, {}, H);
  x = await call('creditExport', { id: e1.id }, {}, H);
  ok('another waybill on a downloaded entry is refused', x.status === 409 && x.locked && /BQN2504/.test(x.error), JSON.stringify(x));
  // a second entry can't borrow the first entry's credit
  const e2 = await call('save', { entry: { draft: d3, ticket: T1 } }, {}, H);
  ok('a credit belongs to one entry only', !(await call('get', null, { id: e2.id }, H)).ticket);
  ok('so the second entry has no file without its own credit', (await call('creditExport', { id: e2.id }, {}, H)).status === 402);
  // reset = deleting; the credit is not returned
  await call('deleteEntry', { id: e2.id }, {}, H);
  ok('deleting an entry gives no credit back', (await C.balance(st, 'credit-co')).balance === 1);

  // ---- owner tools
  r = await call('adminCredits', { org: 'credit-co', unlock: 'BQN-2504' });
  x = await call('creditExport', { id: e1.id }, {}, H);
  ok('owner unlocks a waybill typo: the corrected entry downloads, and locks again on the new one', r.status === 200 && x.status === 200 && (await call('creditExport', { id: e1.id }, {}, H)).status === 200, JSON.stringify(r));
  r = await call('adminCredits', { org: 'credit-co', qty: 5, kind: 'bank' });
  ok('owner adds 5 credits for a bank transfer', r.status === 200 && (r.companies.find(c => c.id === 'credit-co') || {}).balance === 6, JSON.stringify(r));
  ok('the company itself cannot add credits', (await call('adminCredits', { org: 'credit-co', qty: 50 }, {}, H)).status === 403);
  ok('owner sees only Per entry companies there', r.companies.length === 1 && r.square === true && r.squareEnv === 'sandbox');

  // ---- caps per entry
  const tk = `credits/credit-co/use/${T1}`, t = JSON.parse(mem.get(tk)); t.lines = C.LINE_CAP; mem.set(tk, JSON.stringify(t));
  r = await call('classifyA', { items: [{ description: 'hammers' }], ticket: T1 }, {}, H);
  ok('tariff suggestions stop at the cap for one entry', r.status === 402 && /most for one entry/.test(r.error), JSON.stringify(r));
  t.reads = C.READ_CAP; mem.set(tk, JSON.stringify(t));
  ok('reading stops at the cap for one entry', (await call('read', { image: { mediaType: 'image/jpeg', data: 'x' }, ticket: T1 }, {}, H)).status === 402);

  // ---- other plans untouched
  const pm = await call('prepare', { draft: base() }, {}, M);
  ok('a Monthly company gets its entry file as before', pm.status === 200 && /<ASYCUDA/.test(pm.xml || '') && !pm.creditLocked);
  ok('and tariff suggestions without credits', (await call('classifyA', { items: [{ description: 'hammers' }] }, {}, M)).status === 200);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
