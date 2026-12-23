// Long WhatsApp answers: when a question will not fit in Twilio's 15 seconds, AVA sends a short "working on it" line straight away,
// hands the question to a background function, and sends the full answer as a second message a little later.
// The person's WhatsApp number has to travel to that background function, so it goes sealed (AES-256-GCM, key made from the
// Twilio token), is never logged, and is only usable for two minutes. Nothing about it is stored.
const crypto = require('crypto');

const TTL_MS = 2 * 60e3;
const HOLDING = "Working on that one, give me a moment. 🦜";
const FAILED = "Sorry, I couldn't finish that one. Try asking it a little more specifically. 🦜";

const keyFor = (secret) => crypto.createHash('sha256').update('ava-wa-long:' + String(secret || '')).digest();

function seal(job, secret, now = Date.now()) {
  if (!secret) throw new Error('no secret to seal with');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFor(secret), iv);
  const enc = Buffer.concat([c.update(JSON.stringify({ ...job, at: now }), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

// Returns the job, or null when the seal is not ours, was tampered with, or is older than two minutes.
function open(sealed, secret, now = Date.now()) {
  try {
    if (!secret) return null;
    const buf = Buffer.from(String(sealed || ''), 'base64');
    if (buf.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', keyFor(secret), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    const job = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
    if (!job || !(now - job.at >= 0) || now - job.at > TTL_MS) return null;
    return job;
  } catch { return null; }
}

// Hands a question to the background function. Resolves true only when Netlify accepted it.
async function dispatch(job, { secret, base, fetchFn = fetch }) {
  if (!secret || !base) return false;
  try {
    const res = await fetchFn(`${base}/.netlify/functions/whatsapp-long-background`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: seal(job, secret),
    });
    return !!(res && (res.status === 202 || res.status === 200));
  } catch (e) { console.error('WhatsApp long: hand-off failed', e && e.message); return false; }
}

module.exports = { seal, open, dispatch, HOLDING, FAILED, TTL_MS };
