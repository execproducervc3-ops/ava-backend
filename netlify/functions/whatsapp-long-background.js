// Background function (name ends in -background; Twilio does not wait for it): finishes a WhatsApp question that did not fit in
// 15 seconds and sends the answer as a second message. Started only by whatsapp.js, with a sealed job (see wa-long-core.js).
// It logs no phone numbers and keeps nothing: the answer goes into the same one-day chat memory as any other reply.
const { getStore, connectLambda } = require('@netlify/blobs');
const L = require('./wa-long-core');

exports.handler = async (event) => {
  const secret = process.env.TWILIO_AUTH_TOKEN;
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const job = L.open(raw, secret);
  if (!job || !job.from || !job.to || !Array.isArray(job.msgs) || !job.msgs.length) { console.warn('WhatsApp long: job refused'); return { statusCode: 401, body: '' }; }
  try { connectLambda(event); } catch (e) {}
  let store = null; try { store = getStore({ name: 'ava-whatsapp' }); } catch (e) {}
  const wa = require('./whatsapp.js')._test;
  const t0 = Date.now();
  let reply = '';
  try {
    const ava = require('./ava-chat.js');
    const r = await ava.handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ messages: job.msgs, deviceId: 'wa-' + String(job.who || '').slice(0, 24), channel: 'whatsapp', long: true }) });
    const out = JSON.parse(r.body || '{}');
    reply = out.text || '';
    const more = wa.extras(out);
    reply = wa.forWhatsApp(reply) + (more ? '\n\n' + more : '');
    if (out.slow) console.log('WhatsApp long: still ran out of time');
  } catch (e) { console.error('WhatsApp long: AVA failed', e && e.message); }
  if (!reply.trim()) reply = L.FAILED;
  let sent = false;
  try { sent = await wa.send(job.to, job.from, reply.slice(0, 1600), store); } catch (e) { console.error('WhatsApp long: send threw', e && e.message); }
  console.log(`WhatsApp long: ${sent ? 'answer sent' : 'answer NOT sent'} after ${Date.now() - t0}ms`);
  if (store && job.who) {
    try {
      const chat = (await store.get('chat/' + job.who, { type: 'json' })) || { msgs: [] };
      chat.msgs = (chat.msgs || []).concat({ role: 'assistant', content: reply.slice(0, 2000) }).slice(-10);
      chat.at = Date.now();
      await store.setJSON('chat/' + job.who, chat);
    } catch (e) { console.error('WhatsApp long: could not save chat', e && e.message); }
  }
  return { statusCode: 200, body: '' };
};
