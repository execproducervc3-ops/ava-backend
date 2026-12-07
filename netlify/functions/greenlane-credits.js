// Green Lane credits: the "Pay as you go" plan. 1 credit = one entry = EC$11.
// Starting an entry (reading its documents, its tariff suggestions, or its entry file, whichever comes first)
// uses a credit; after that everything for that entry is included. Its first entry file locks the waybill. Credits are bought by card through Square (charged in US$
// at the EC$ peg), or added by Green Lane's owner for a bank transfer.
//
// Records (one key each, the numbers live in the key so a listing gives the balance):
//   credits/<org>/add/<at>~<qty>~<kind>~<ref>   kind: card | bank | owner (qty may be negative to correct)
//   credits/<org>/ref/<ref>                    a Square payment already credited (never twice)
//   credits/<org>/use/<ticket>                 an entry started (1 credit): its entry, locked waybill, pages read, lines suggested
//
// Square settings (Netlify environment variables, set by the owner):
//   SQUARE_ENV = sandbox | production, SQUARE_APPLICATION_ID, SQUARE_LOCATION_ID, SQUARE_ACCESS_TOKEN
const crypto = require('crypto');

const PLAN = 'per-entry';      // shown as "Per entry (credits)" in the Monitor
const PRICE_XCD = 11;
const XCD_PER_USD = 2.70;            // the EC$ is pegged at 2.70 to the US$
const MAX_PER_PURCHASE = 500;

const safe = s => String(s || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
const isPayg = who => !!who && who.plan === PLAN && who.org !== 'main' && who.role !== 'owner';
const usdCents = qty => Math.round(qty * PRICE_XCD / XCD_PER_USD * 100);
const money = c => (c / 100).toFixed(2);

function square() {
  // trim every value: a pasted env var often carries a trailing space or newline, and "production\n" would
  // silently fall back to sandbox (the SDK then loads sandbox while the App ID is production — a visible mismatch)
  const env = (process.env.SQUARE_ENV || 'sandbox').trim().toLowerCase() === 'production' ? 'production' : 'sandbox';
  const appId = (process.env.SQUARE_APPLICATION_ID || '').trim(), locationId = (process.env.SQUARE_LOCATION_ID || '').trim(), token = (process.env.SQUARE_ACCESS_TOKEN || '').trim();
  if (!appId || !locationId || !token) return null;
  return { env, appId, locationId, token, api: env === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com',
    sdk: env === 'production' ? 'https://web.squarecdn.com/v1/square.js' : 'https://sandbox.web.squarecdn.com/v1/square.js' };
}

async function balance(st, org) {
  org = safe(org); let added = 0, used = 0;
  for (const k of await st.list(`credits/${org}/add/`)) added += Number(k.split('/').pop().split('~')[1]) || 0;
  used = (await st.list(`credits/${org}/use/`)).length;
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

// Plain-language reasons for a declined card. Most declines from SVG are the bank blocking online or overseas use.
const DECLINES = {
  CARD_DECLINED: 'Your bank declined the card. Many local cards are blocked for online or overseas payments: ask your bank to allow them, then try again.',
  GENERIC_DECLINE: 'Your bank declined the card. Many local cards are blocked for online or overseas payments: ask your bank to allow them, then try again.',
  INSUFFICIENT_FUNDS: 'The card doesn\'t have enough funds for this amount.',
  CVV_FAILURE: 'The security code (CVV) didn\'t match. Check the 3 digits on the back of the card.',
  VERIFY_CVV_FAILURE: 'The security code (CVV) didn\'t match. Check the 3 digits on the back of the card.',
  ADDRESS_VERIFICATION_FAILURE: 'The postal code didn\'t match what your bank has on file. Try the postal code your bank uses for you (for example VC0100).',
  INVALID_POSTAL_CODE: 'The postal code didn\'t match what your bank has on file. Try the postal code your bank uses for you (for example VC0100).',
  VERIFY_AVS_FAILURE: 'The postal code didn\'t match what your bank has on file. Try the postal code your bank uses for you (for example VC0100).',
  INVALID_EXPIRATION: 'The expiry date isn\'t right. Check the month and year on the card.',
  EXPIRATION_FAILURE: 'The card has expired.',
  CARD_EXPIRED: 'The card has expired.',
  TRANSACTION_LIMIT: 'The card\'s limit was reached. Try a smaller number of entries, or another card.',
  CARD_NOT_SUPPORTED: 'This card can\'t be used for online payments. Try another card, or pay by bank transfer.',
  CARD_DECLINED_VERIFICATION_REQUIRED: 'Your bank needs to confirm this payment. Try again and complete your bank\'s check when it appears.',
};

// Buying credits: the card was turned into a one-time token by Square's own card form in the browser
// (card details never reach Green Lane); here it is charged, and on success the credits are added.
async function buy(st, who, { qty, sourceId, idem, verificationToken } = {}, fetchImpl = fetch) {
  if (!isPayg(who)) return { status: 400, error: 'Buying entries is for the Per entry plan' };
  const sq = square(); if (!sq) return { status: 503, error: 'Card payments aren\'t set up yet. Pay by bank transfer, or try again later.' };
  qty = Math.trunc(Number(qty) || 0);
  if (qty < 1 || qty > MAX_PER_PURCHASE) return { status: 400, error: `Choose between 1 and ${MAX_PER_PURCHASE} entries` };
  if (!sourceId || typeof sourceId !== 'string' || sourceId.length > 300) return { status: 400, error: 'The card details didn\'t come through. Try again.' };
  const amount = usdCents(qty);
  const body = {
    source_id: sourceId,
    idempotency_key: String(idem || crypto.randomUUID()).replace(/[^a-zA-Z0-9-]/g, '').slice(0, 45) || crypto.randomUUID(),
    amount_money: { amount, currency: 'USD' },
    location_id: sq.locationId,
    autocomplete: true,
    reference_id: safe(who.org).slice(0, 40),
    note: `Green Lane: ${qty} entr${qty === 1 ? 'y' : 'ies'} (EC$${qty * PRICE_XCD}) for ${String(who.orgName || who.org).slice(0, 80)}`.slice(0, 500),
    ...(verificationToken ? { verification_token: String(verificationToken).slice(0, 500) } : {}),
    ...(who.email && /@/.test(who.email) ? { buyer_email_address: String(who.email).slice(0, 255) } : {}),
  };
  let r, j;
  try {
    r = await fetchImpl(sq.api + '/v2/payments', { method: 'POST', headers: { Authorization: 'Bearer ' + sq.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    j = await r.json().catch(() => ({}));
  } catch (e) { return { status: 502, error: 'Couldn\'t reach the card processor. Nothing was charged; try again in a moment.' }; }
  const p = j && j.payment;
  if (!r.ok || !p) {
    const code = ((j && j.errors) || []).map(e => e.code).find(c => DECLINES[c]) || ((j && j.errors && j.errors[0]) || {}).code;
    return { status: 402, declined: true, code: code || null, error: DECLINES[code] || 'The payment didn\'t go through. Nothing was charged. Try again, or pay by bank transfer.' };
  }
  if (p.status !== 'COMPLETED') return { status: 402, error: 'The payment wasn\'t completed. Nothing was added; if your card shows a charge, it will drop off.' , code: p.status };
  if (!p.amount_money || p.amount_money.amount !== amount) return { status: 500, error: 'The amount charged didn\'t match. Contact Green Lane before trying again.' };
  await add(st, who.org, qty, 'card', p.id);
  const b = await balance(st, who.org);
  return { status: 200, ok: true, added: qty, balance: b.balance, chargedUSD: money(amount), receiptUrl: p.receipt_url || null, paymentId: p.id };
}

// What the page needs to show the balance and the card form (never the access token)
async function info(st, who) {
  if (isPayg(who)) await welcome(st, who.org);   // a company already on Per entry before credits existed gets its 3 too
  const sq = square(), b = await balance(st, who.org);
  return { plan: PLAN, payg: isPayg(who), ...b, priceXCD: PRICE_XCD, xcdPerUsd: XCD_PER_USD, usdPerCredit: money(usdCents(1)), maxPerPurchase: MAX_PER_PURCHASE,
    square: sq ? { env: sq.env, appId: sq.appId, locationId: sq.locationId, sdk: sq.sdk } : null, history: await history(st, who.org) };
}

module.exports = { welcome, WELCOME, ticketOf, start, allow, bind, unlock, waybillOf, READ_CAP, LINE_CAP, PLAN, PRICE_XCD, XCD_PER_USD, MAX_PER_PURCHASE, isPayg, usdCents, balance, history, add, use, buy, info, square, DECLINES };
