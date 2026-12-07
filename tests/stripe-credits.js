// Stripe credits: checkout session creation, crediting once on return, idempotency across return + webhook,
// amount tamper rejection, and webhook signature verification. No network: Stripe's API is mocked.
// Run: node tests/stripe-credits.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
process.env.STRIPE_SECRET_KEY = 'sk_test_abc123';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_testsecret';
const crypto = require('crypto');
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const st = { get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, set: async (k, v) => mem.set(k, JSON.stringify(v)), del: async k => mem.delete(k),
  list: async pre => [...mem.keys()].filter(k => k.startsWith(pre)) };
const C = require('../netlify/functions/greenlane-credits.js');
const who = { plan: 'per-entry', org: 'swiftpac', orgName: 'SwiftPac', role: 'admin', email: 'b@swiftpac.com' };

// a fake Stripe API: POST /checkout/sessions returns a session with a url; GET returns a stored session
const SESS = {};
function fakeFetch(makePaid = true, amountOverride) {
  return async (url, opts) => {
    if (url.endsWith('/checkout/sessions') && opts.method === 'POST') {
      const p = new URLSearchParams(opts.body);
      const id = 'cs_test_' + crypto.randomBytes(4).toString('hex');
      SESS[id] = { id, url: 'https://checkout.stripe.com/c/pay/' + id, payment_status: makePaid ? 'paid' : 'unpaid',
        payment_intent: 'pi_' + crypto.randomBytes(4).toString('hex'), amount_total: amountOverride != null ? amountOverride : Number(p.get('line_items[0][price_data][unit_amount]')),
        client_reference_id: p.get('client_reference_id'), metadata: { org: p.get('metadata[org]'), qty: p.get('metadata[qty]'), amount: p.get('metadata[amount]') } };
      return { ok: true, status: 200, json: async () => SESS[id] };
    }
    const m = url.match(/\/checkout\/sessions\/(cs_test_[a-f0-9]+)/);
    if (m) { const s = SESS[m[1]]; return s ? { ok: true, status: 200, json: async () => s } : { ok: false, status: 404, json: async () => ({}) }; }
    return { ok: false, status: 400, json: async () => ({}) };
  };
}

(async () => {
  // welcome credits so there's a baseline
  await C.welcome(st, who.org);
  const base = (await C.balance(st, who.org)).balance;
  ok('welcome gave 3', base === 3, String(base));

  // 1. checkout creates a session URL
  const co = await C.checkout(st, who, { qty: 10, origin: 'https://askvincy.com/' }, fakeFetch());
  ok('checkout returns a Stripe URL', co.status === 200 && /checkout\.stripe\.com/.test(co.url), JSON.stringify(co));
  const sid = Object.keys(SESS).pop();
  ok('session amount is EC$110 => US cents', SESS[sid].amount_total === C.usdCents(10), String(SESS[sid].amount_total));

  // 2. confirm on return credits once
  const r1 = await C.confirmCheckout(st, who, sid, fakeFetch());
  ok('confirm adds 10', r1.status === 200 && r1.added === 10 && r1.balance === base + 10, JSON.stringify(r1));
  // 3. confirming the same session again does NOT double-credit
  const r2 = await C.confirmCheckout(st, who, sid, fakeFetch());
  ok('second confirm is idempotent', r2.status === 200 && r2.alreadyCredited && r2.balance === base + 10, JSON.stringify(r2));

  // 4. the webhook for the same session also doesn't double-credit
  const before = (await C.balance(st, who.org)).balance;
  await C.creditSession(st, SESS[sid]);
  ok('webhook path is idempotent too', (await C.balance(st, who.org)).balance === before, 'balance moved');

  // 4b. the real race: the on-return path and the webhook fire at the same instant for one payment
  const coRace = await C.checkout(st, who, { qty: 7, origin: 'https://askvincy.com' }, fakeFetch());
  const sidRace = Object.keys(SESS).pop();
  const beforeRace = (await C.balance(st, who.org)).balance;
  await Promise.all([C.creditSession(st, SESS[sidRace]), C.creditSession(st, SESS[sidRace]), C.confirmCheckout(st, who, sidRace, fakeFetch())]);
  ok('concurrent credit of one payment adds it exactly once', (await C.balance(st, who.org)).balance === beforeRace + 7, `before ${beforeRace} after ${(await C.balance(st, who.org)).balance}`);

  // 5. a session paid but credited fresh via webhook (broker never returned) still credits once
  const co2 = await C.checkout(st, who, { qty: 5, origin: 'https://askvincy.com' }, fakeFetch());
  const sid2 = Object.keys(SESS).pop();
  const w = await C.creditSession(st, SESS[sid2]);
  ok('webhook credits a never-returned session', w.ok && w.firstTime && w.added === 5, JSON.stringify(w));
  const w2 = await C.creditSession(st, SESS[sid2]);
  ok('…and not twice', w2.ok && !w2.firstTime, JSON.stringify(w2));

  // 6. amount tampering is rejected (session amount != metadata amount)
  const co3 = await C.checkout(st, who, { qty: 10, origin: 'https://askvincy.com' }, fakeFetch(true, 1));  // amount_total forced to 1 cent
  const sid3 = Object.keys(SESS).pop();
  const bad = await C.confirmCheckout(st, who, sid3, fakeFetch());
  ok('mismatched amount refused, no credit', bad.status === 400 && /amount/i.test(bad.error), JSON.stringify(bad));

  // 7. an unpaid session is pending, not credited
  const co4 = await C.checkout(st, who, { qty: 2, origin: 'https://askvincy.com' }, fakeFetch(false));
  const sid4 = Object.keys(SESS).pop();
  const pend = await C.confirmCheckout(st, who, sid4, fakeFetch(false));
  ok('unpaid session is pending', pend.status === 202 && pend.pending, JSON.stringify(pend));

  // 8. another company can't claim this company's session
  const other = { ...who, org: 'westtech', orgName: 'West Tech' };
  const steal = await C.confirmCheckout(st, other, sid, fakeFetch());
  ok('cross-company claim refused', steal.status === 400, JSON.stringify(steal));

  // 9. mode detected from the key prefix
  ok('test key => test mode', C.stripe().mode === 'test');
  process.env.STRIPE_SECRET_KEY = 'sk_live_xyz'; ok('live key => live mode', C.stripe().mode === 'live');
  process.env.STRIPE_SECRET_KEY = ' sk_test_trimmed '; ok('key is trimmed', C.stripe() && C.stripe().mode === 'test');
  process.env.STRIPE_SECRET_KEY = 'pk_test_wrong'; ok('a publishable key is rejected', C.stripe() === null);
  process.env.STRIPE_SECRET_KEY = 'sk_test_abc123';

  // 10. webhook signature verification (mirrors the handler's check)
  const { } = {};
  const verify = (raw, sig, secret) => {
    const parts = Object.fromEntries(String(sig || '').split(',').map(p => p.split('=')));
    const t = parts.t, v1 = parts.v1; if (!t || !v1 || !secret) return false;
    const expected = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
    const a = Buffer.from(expected), b = Buffer.from(v1); if (a.length !== b.length) return false;
    if (!crypto.timingSafeEqual(a, b)) return false;
    if (Math.abs(Date.now() / 1000 - Number(t)) > 600) return false; return true;
  };
  const raw = JSON.stringify({ type: 'checkout.session.completed' });
  const t = Math.floor(Date.now() / 1000);
  const good = crypto.createHmac('sha256', 'whsec_testsecret').update(`${t}.${raw}`).digest('hex');
  ok('valid signature accepted', verify(raw, `t=${t},v1=${good}`, 'whsec_testsecret'));
  ok('tampered body rejected', !verify(raw + 'x', `t=${t},v1=${good}`, 'whsec_testsecret'));
  ok('wrong secret rejected', !verify(raw, `t=${t},v1=${good}`, 'whsec_other'));
  const old = t - 3600;
  const oldSig = crypto.createHmac('sha256', 'whsec_testsecret').update(`${old}.${raw}`).digest('hex');
  ok('stale timestamp rejected', !verify(raw, `t=${old},v1=${oldSig}`, 'whsec_testsecret'));

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
