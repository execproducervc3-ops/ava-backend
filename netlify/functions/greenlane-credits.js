// Green Lane credits: the "Pay as you go" plan. 1 credit = one entry = EC$11.
// Starting an entry (reading its documents, its tariff suggestions, or its entry file, whichever comes first)
// uses a credit; after that everything for that entry is included. Its first entry file locks the waybill. Credits are bought by card through Stripe Checkout (charged in US$
// at the EC$ peg), or added by Green Lane's owner for a bank transfer.
//
// Records (one key each, the numbers live in the key so a listing gives the balance):
//   credits/<org>/add/<at>~<qty>~<kind>~<ref>   kind: card | bank | owner (qty may be negative to correct)
//   credits/<org>/ref/<ref>                    a Stripe payment already credited (never twice)
//   credits/<org>/use/<ticket>                 an entry started (1 credit): its entry, locked waybill, pages read, lines suggested
//
const crypto = require('crypto');

const PLAN = 'per-entry';      // shown as "Per entry (credits)" in the Monitor
const PRICE_XCD = 11;
const XCD_PER_USD = 2.70;            // the EC$ is pegged at 2.70 to the US$
const MAX_PER_PURCHASE = 500;

const safe = s => String(s || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
const isPayg = who => !!who && who.plan === PLAN && who.org !== 'main' && who.role !== 'owner';
const usdCents = qty => Math.round(qty * PRICE_XCD / XCD_PER_USD * 100);
const money = c => (c / 100).toFixed(2);

// Stripe settings (Netlify environment variables, set by the owner):
//   STRIPE_SECRET_KEY     (sk_live_... for real payments, sk_test_... for testing — the mode is read from this prefix,
//                          so there is no separate environment switch to get wrong)
//   STRIPE_WEBHOOK_SECRET (whsec_... — signs the "payment completed" callback; the safety net if the payer closes the tab)
function stripe() {
  const key = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!/^sk_(test|live)_/.test(key)) return null;   // no key, or not a secret key
  return { key, mode: key.startsWith('sk_live_') ? 'live' : 'test', webhookSecret: (process.env.STRIPE_WEBHOOK_SECRET || '').trim(), api: 'https://api.stripe.com/v1' };
}
// Stripe's API takes form-encoded bodies, including nested keys like metadata[org]
function form(obj, pre, out = []) {
  for (const [k, v] of Object.entries(obj)) { if (v == null) continue; const key = pre ? `${pre}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out); else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(v)); }
  return out.join('&');
}
async function stripeApi(sp, path, { method = 'GET', body, idem } = {}, fetchImpl = fetch) {
  const headers = { Authorization: 'Bearer ' + sp.key }; if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded'; if (idem) headers['Idempotency-Key'] = idem;
  const r = await fetchImpl(sp.api + path, { method, headers, body: body ? form(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}

async function balance(st, org) {
  org = safe(org); let added = 0; const seenCard = new Set();
  for (const k of await st.list(`credits/${org}/add/`)) {
    const [, qty, kind, ref] = k.split('/').pop().split('~');
    // a card payment is counted once per payment ref: the on-return path and the webhook can both write a line
    // for the same payment (the ref-guard in add() is check-then-set, so a race can slip a duplicate through)
    if (kind === 'card' && ref) { if (seenCard.has(ref)) continue; seenCard.add(ref); }
    added += Number(qty) || 0;
  }
  const used = (await st.list(`credits/${org}/use/`)).length;
  return { added, used, balance: added - used };
}

async function history(st, org, n = 25) {
  org = safe(org);
  const adds = (await st.list(`credits/${org}/add/`)).map(k => { const [at, qty, kind] = k.split('/').pop().split('~'); return { at, qty: Number(qty) || 0, kind }; });
  return adds.sort((a, b) => b.at.localeCompare(a.at)).slice(0, n);
}

// 3 welcome credits, once per company, the first time it is put on the Per entry plan
const WELCOME = 3;
async function welcome(st, org) {
  const k = `credits/${safe(org)}/welcome`; if (await st.get(k)) return false;
  await st.set(k, { at: new Date().toISOString(), qty: WELCOME }); await add(st, org, WELCOME, 'welcome'); return true;
}
async function add(st, org, qty, kind, ref) {
  org = safe(org); qty = Math.trunc(Number(qty) || 0); if (!qty) return false;
  if (ref) { const rk = `credits/${org}/ref/${safe(ref)}`; if (await st.get(rk)) return false; await st.set(rk, { at: new Date().toISOString(), qty }); }
  await st.set(`credits/${org}/add/${new Date().toISOString()}~${qty}~${safe(kind) || 'owner'}~${safe(ref) || crypto.randomBytes(3).toString('hex')}`, 1);
  return true;
}

// ---- Using credits: one credit starts one entry (single entries only; batches are Enterprise)
// Starting an entry uses 1 credit and gives a ticket. Reading documents and tariff suggestions need the ticket
// (within fair-use caps); saving binds the ticket to the entry; the first entry file locks its waybill.
const READ_CAP = 25;    // document pages read per entry
const LINE_CAP = 300;   // tariff suggestions per entry
const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const waybillOf = d => norm(((d || {}).manifest || {}).bol_reference || (((d || {}).transport) || {}).number);
const tkey = (org, t) => `credits/${safe(org)}/use/${safe(t)}`;

async function start(st, who) {
  if (!isPayg(who)) return { ok: true, ticket: null };
  const b = await balance(st, who.org);
  if (b.balance < 1) return { ok: false, noCredits: true, balance: b.balance, error: 'You have no entries left. Buy entries to start an entry (EC$11 each).' };
  const ticket = Date.now().toString(36) + crypto.randomBytes(6).toString('hex');
  await st.set(tkey(who.org, ticket), { at: new Date().toISOString(), user: who.email, entry: null, waybill: null, reads: 0, lines: 0 });
  return { ok: true, ticket, balance: b.balance - 1 };
}
async function ticketOf(st, who, ticket) { const t = safe(ticket); return t ? await st.get(tkey(who.org, t)) : null; }
// Reading or tariff work on an entry: needs a started entry, within its caps
async function allow(st, who, ticket, kind, n = 1) {
  if (!isPayg(who)) return { ok: true };
  const t = await ticketOf(st, who, ticket);
  if (!t) return { ok: false, needCredit: true, error: 'Start the entry first: it uses 1 of your entries.' };
  if (kind === 'read' && t.reads + n > READ_CAP) return { ok: false, error: `This entry has read ${READ_CAP} pages, the most for one entry. Start a new entry for another shipment.` };
  if (kind === 'lines' && t.lines + n > LINE_CAP) return { ok: false, error: `This entry has had ${LINE_CAP} tariff suggestions, the most for one entry. Contact Green Lane if this shipment needs more.` };
  if (kind === 'read') t.reads += n; else if (kind === 'lines') t.lines += n;
  await st.set(tkey(who.org, ticket), t); return { ok: true };
}
// Saving: the entry keeps the ticket it started with; a ticket belongs to one entry only
async function bind(st, who, ticket, entryId, had) {
  if (had) return had;
  const t = await ticketOf(st, who, ticket); if (!t) return undefined;
  if (t.entry && t.entry !== entryId) return undefined;
  if (!t.entry) { t.entry = entryId; await st.set(tkey(who.org, ticket), t); }
  return safe(ticket);
}
// Making the entry file: the entry must have been started; the first file locks the waybill
async function use(st, who, e) {
  if (!isPayg(who)) return { ok: true };
  const t = e && e.ticket ? await ticketOf(st, who, e.ticket) : null;
  if (!t || (t.entry && t.entry !== e.id)) return { ok: false, needCredit: true, error: 'Start the entry first: it uses 1 of your entries.' };
  const wb = waybillOf(e.draft);
  if (t.waybill && wb !== t.waybill) return { ok: false, locked: true, waybill: t.waybill, error: `This entry's waybill is locked to ${t.waybill}, from its first download. Another shipment needs a new entry. If it was a typo, contact Green Lane to unlock it.` };
  if (!t.waybill) { t.waybill = wb; t.entry = t.entry || e.id; t.firstFile = new Date().toISOString(); await st.set(tkey(who.org, e.ticket), t); }
  return { ok: true };
}
// Owner: unlock a waybill (a typo locked in by mistake)
async function unlock(st, org, waybill) {
  const wb = norm(waybill); let n = 0; if (!wb) return 0;
  for (const k of await st.list(`credits/${safe(org)}/use/`)) { const t = await st.get(k); if (t && t.waybill === wb) { t.waybill = null; await st.set(k, t); n++; } }
  return n;
}

// Buying credits with Stripe Checkout: Green Lane creates a hosted checkout session and sends the broker to
// Stripe's own secure page (card details never reach Green Lane). On return the session is verified and the
// credits are added; a webhook does the same as a safety net if the broker closes the tab before coming back.
// Either path credits at most once, keyed on the payment so a reload or a double callback can't double-credit.
async function checkout(st, who, { qty, origin } = {}, fetchImpl = fetch) {
  if (!isPayg(who)) return { status: 400, error: 'Buying entries is for the Per entry plan' };
  const sp = stripe(); if (!sp) return { status: 503, error: 'Card payments aren\'t set up yet. Pay by bank transfer, or try again later.' };
  qty = Math.trunc(Number(qty) || 0);
  if (qty < 1 || qty > MAX_PER_PURCHASE) return { status: 400, error: `Choose between 1 and ${MAX_PER_PURCHASE} entries` };
  const base = String(origin || '').replace(/\/+$/, '') + '/greenlane/';
  const amount = usdCents(qty);
  const body = {
    mode: 'payment',
    'line_items[0][quantity]': 1,
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': amount,
    'line_items[0][price_data][product_data][name]': `Green Lane: ${qty} customs ${qty === 1 ? 'entry' : 'entries'}`,
    'line_items[0][price_data][product_data][description]': `${qty} × EC$${PRICE_XCD} for ${String(who.orgName || who.org).slice(0, 80)}`,
    client_reference_id: safe(who.org).slice(0, 60),
    success_url: base + '?paid={CHECKOUT_SESSION_ID}',
    cancel_url: base + '?paycancel=1',
    'metadata[org]': safe(who.org).slice(0, 60),
    'metadata[qty]': String(qty),
    'metadata[amount]': String(amount),
    ...(who.email && /@/.test(who.email) ? { customer_email: String(who.email).slice(0, 255) } : {}),
  };
  let res;
  try { res = await stripeApi(sp, '/checkout/sessions', { method: 'POST', body, idem: 'co-' + safe(who.org) + '-' + qty + '-' + Date.now() }, fetchImpl); }
  catch (e) { return { status: 502, error: 'Couldn\'t reach the card processor. Nothing was charged; try again in a moment.' }; }
  if (!res.ok || !res.j || !res.j.url) return { status: 502, error: 'Couldn\'t start the payment. Nothing was charged; try again in a moment.' };
  return { status: 200, ok: true, url: res.j.url };
}

// Credit a paid Checkout Session once: used by both the return from Stripe and the webhook. Verifies the
// session belongs to this company, was actually paid, and that the amount matches what we asked for.
async function creditSession(st, session, expectOrg) {
  if (!session || session.payment_status !== 'paid') return { ok: false, pending: true };
  const org = safe((session.metadata && session.metadata.org) || session.client_reference_id);
  if (!org || (expectOrg && org !== safe(expectOrg))) return { ok: false, error: 'This payment is for another company.' };
  const qty = Math.trunc(Number((session.metadata && session.metadata.qty) || 0));
  const want = Math.trunc(Number((session.metadata && session.metadata.amount) || 0));
  if (qty < 1) return { ok: false, error: 'Nothing to add for this payment.' };
  if (want && Number(session.amount_total) !== want) return { ok: false, error: 'The amount charged didn\'t match. Contact Green Lane before trying again.' };
  const ref = String(session.payment_intent || session.id);
  const added = await add(st, org, qty, 'card', ref);   // idempotent on ref: a second call adds nothing
  const b = await balance(st, org);
  return { ok: true, firstTime: added, org, added: qty, balance: b.balance, chargedUSD: money(session.amount_total || want) };
}

// The broker is back from Stripe with a session id: fetch it, confirm it's paid, add the credits once.
async function confirmCheckout(st, who, sessionId, fetchImpl = fetch) {
  const sp = stripe(); if (!sp) return { status: 503, error: 'Card payments aren\'t set up.' };
  const id = String(sessionId || ''); if (!/^cs_/.test(id)) return { status: 400, error: 'Bad payment reference.' };
  let res;
  try { res = await stripeApi(sp, '/checkout/sessions/' + encodeURIComponent(id) + '?expand[]=payment_intent', {}, fetchImpl); }
  catch (e) { return { status: 502, error: 'Couldn\'t check the payment. If your card was charged, your entries will appear shortly.' }; }
  if (!res.ok || !res.j || !res.j.id) return { status: 404, error: 'Payment not found.' };
  const s = res.j; if (s.payment_intent && typeof s.payment_intent === 'object') s.payment_intent = s.payment_intent.id;
  const r = await creditSession(st, s, who.org);
  if (!r.ok) return r.pending ? { status: 202, pending: true, error: 'Your payment is still processing. Your entries will appear once it clears.' } : { status: 400, error: r.error };
  const bal = await balance(st, who.org);
  return { status: 200, ok: true, added: r.added, balance: bal.balance, chargedUSD: r.chargedUSD, alreadyCredited: !r.firstTime };
}

// What the page needs to show the balance and whether card payment is available (never the secret key)
async function info(st, who) {
  if (isPayg(who)) await welcome(st, who.org);   // a company already on Per entry before credits existed gets its 3 too
  const sp = stripe(), b = await balance(st, who.org);
  return { plan: PLAN, payg: isPayg(who), ...b, priceXCD: PRICE_XCD, xcdPerUsd: XCD_PER_USD, usdPerCredit: money(usdCents(1)), maxPerPurchase: MAX_PER_PURCHASE,
    stripe: sp ? { mode: sp.mode } : null, history: await history(st, who.org) };
}

module.exports = { welcome, WELCOME, ticketOf, start, allow, bind, unlock, waybillOf, READ_CAP, LINE_CAP, PLAN, PRICE_XCD, XCD_PER_USD, MAX_PER_PURCHASE, isPayg, usdCents, balance, history, add, use, checkout, confirmCheckout, creditSession, info, stripe };
