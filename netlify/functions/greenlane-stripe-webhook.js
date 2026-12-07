// Stripe webhook: the safety net for credit purchases. If a broker pays but closes the tab before being
// redirected back, Stripe still calls this, and the credits are added. Verifies Stripe's signature with
// STRIPE_WEBHOOK_SECRET; crediting is idempotent (keyed on the payment), so it never double-credits with
// the on-return path. No secrets are logged.
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const C = require('./greenlane-credits');

function verify(raw, sig, secret) {
  const parts = Object.fromEntries(String(sig || '').split(',').map(p => p.split('=')));
  const t = parts.t, v1 = parts.v1; if (!t || !v1 || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(v1);
  if (a.length !== b.length) return false;
  if (!crypto.timingSafeEqual(a, b)) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 600) return false;   // reject events older than 10 minutes
  return true;
}

exports.handler = async (event) => {
  const sp = C.stripe();
  if (!sp || !sp.webhookSecret) return { statusCode: 503, body: 'Stripe webhook not configured' };
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const sig = (event.headers || {})['stripe-signature'] || (event.headers || {})['Stripe-Signature'];
  if (!verify(raw, sig, sp.webhookSecret)) return { statusCode: 400, body: 'Bad signature' };
  let evt; try { evt = JSON.parse(raw); } catch (e) { return { statusCode: 400, body: 'Bad body' }; }
  try {
    connectLambda(event);   // must run before any Blobs access
    if (evt.type === 'checkout.session.completed' || evt.type === 'checkout.session.async_payment_succeeded') {
      await C.creditSession(gl.store(getStore), evt.data.object);   // idempotent; the on-return path may have credited already
    }
  } catch (e) { /* acknowledge anyway so Stripe doesn't hammer retries; the on-return path still covers it */ }
  return { statusCode: 200, body: 'ok' };
};
