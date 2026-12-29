// The dialect exercise: a few invited people help teach AVA how Vincentians really speak, by WhatsApp voice notes.
//
// How it works (all of it only for numbers Rohan has added in the admin "Dialect" tab; everyone else is untouched):
//   1. The person sends #dialect. AVA never messages first. AVA explains what is kept and asks for a YES (18 or over).
//   2. AVA asks one short question at a time; the person answers with a voice note.
//   3. AVA transcribes it, says what she heard, and the person confirms ("right") or types what they actually said.
//   4. Only the words are kept (what AVA heard, what the person said). The recording is never stored.
//   Each exercise is 10 questions (see dialect-prompts.js). #more starts another 10 new ones. #stop pauses, #skip moves on,
//   #withdraw deletes everything kept about the person.
//
// Privacy: like AVA's chat memory, the phone number is never stored. The allowlist is keyed by the same salted hash.
// Data lives in its own Supabase table (dialect_kv), apart from the code. Everything fails closed: if storage or the allowlist
// cannot be read, the message is handled as an ordinary WhatsApp message.
//
// Speech to text, one of two (never both, and never a silent switch to a third party):
//   STT_URL + STT_TOKEN   AVA's own server on the Mac mini (tools/stt-server), so the audio stays on her own machine. Preferred.
//   OPENAI_API_KEY        OpenAI's hosted transcription (optional STT_MODEL, default gpt-4o-transcribe), only when STT_URL is not set.
// The consent message names whichever is in use, so what people agree to is what happens.
const crypto = require('crypto');
const Q = require('./dialect-prompts.js');
const PROMPTS = Q.ALL;

const CONSENT_VERSION = 'v2-2026-12-28';  // v2: the wording names where the voice note is processed
const SESSION_MS = 2 * 3600e3;          // after two hours of silence a session is closed; #dialect picks it up again
const DAILY_TX = 40;                    // voice notes transcribed per person per day, to keep costs in check
const MAX_AUDIO = 10 * 1024 * 1024;
const STT_MS = 11000;                   // Twilio waits 15 s in total

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const whoOf = from => sha('ava-wa-salt:' + from);            // the same derivation whatsapp.js uses

// "1784-433-5012", "784 433 5012", "+1 (784) 433-5012", "4335012" -> "whatsapp:+17844335012"
function normaliseNumber(input) {
  const d = String(input || '').replace(/\D/g, '');
  if (d.length === 7) return 'whatsapp:+1784' + d;
  if (d.length === 10) return 'whatsapp:+1' + d;
  if (d.length >= 11 && d.length <= 15) return 'whatsapp:+' + d;
  return null;
}

const KEYWORD = /^\s*#\s*(dialect|more|stop|skip|withdraw)\s*[.!]?\s*$/i;
const YES = /^\s*(yes|y|yeah|yep|yea|i agree|i do|ok|okay)\b/i;
const RIGHT = /^\s*(right|yes|yep|yeah|correct|ok|okay|good|perfect|that'?s?\s*(it|right|correct|good))\W*$/i;

const usingOwnServer = () => !!process.env.STT_URL;
function consentText() {
  return [
    'Thank you for helping teach AVA how Vincentians really speak. 🦜',
    '',
    "Here's the deal:",
    '• I ask short questions. You answer with a voice note, about 30 seconds or less.',
    '• I type back what I heard, and you tell me if I got it wrong.',
    usingOwnServer()
      ? "• Your voice note is turned into words on AVA's own computer. I do not keep the recording."
      : "• Your voice note is sent to OpenAI's speech service to be turned into words. I do not keep the recording.",
    '• I keep the words (what I heard and what you said). They are used to help AVA understand how people speak here, and are seen by the AVA team.',
    '• Stop any time with #stop. Send #withdraw and everything kept about you is deleted.',
    '',
    'Reply YES if you are 18 or older and happy to go ahead.',
  ].join('\n');
}

const promptText = p => `Question ${p.idx + 1} of ${p.plan.length}:\n${Q.BY_ID[p.plan[p.idx]].text}\n\nSend a voice note 🎙️ (or type #skip).`;
const DONE_TEXT = "That's the whole set. Thank you! 🦜 Your words are saved. Send #more whenever you would like another set of new questions.";
const NO_MORE_TEXT = "You have answered everything I have for now. Thank you so much! 🦜 Rohan will let you know when there are more.";
// Gives the person their next list of questions (their first, or the next after finishing one). Returns false when nothing new is left.
function startExercise(p) {
  const first = !p.ex; const plan = Q.draw(p.seen || [], first);
  if (!plan.length) return false;
  p.ex = (p.ex || 0) + 1; p.plan = plan; p.idx = 0; p.pending = null; p.seen = (p.seen || []).concat(plan);
  return true;
}
const unfinished = p => Array.isArray(p.plan) && p.idx < p.plan.length;

// Where it is kept: a small key/value table in Supabase (tools/sql/dialect.sql), not Netlify Blobs. Blobs can serve a copy that is a
// minute old, so a voice note sent right after "YES" saw the state from before it and saving that undid the YES. Postgres always
// returns what was last saved. The four calls below are all the rest of this file uses, so a test can pass in any store with them.
function kvStore(sb) {
  const T = 'dialect_kv', fail = e => { throw new Error('dialect store: ' + (e && e.message || e)); };
  return {
    get: async k => { const { data, error } = await sb.from(T).select('value').eq('key', k).maybeSingle(); if (error) fail(error); return data ? data.value : null; },
    setJSON: async (k, v) => { const { error } = await sb.from(T).upsert({ key: k, value: v, updated_at: new Date().toISOString() }); if (error) fail(error); },
    delete: async k => { const { error } = await sb.from(T).delete().eq('key', k); if (error) fail(error); },
    list: async ({ prefix }) => { const { data, error } = await sb.from(T).select('key').like('key', String(prefix).replace(/[\\%_]/g, '\\$&') + '%'); if (error) fail(error); return { blobs: (data || []).map(r => ({ key: r.key })) }; },
  };
}
function open() {
  const { createClient } = require('@supabase/supabase-js');
  return kvStore(createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }));
}

const getPerson = (store, who) => store.get('person/' + who, { type: 'json' });
const putPerson = (store, p) => store.setJSON('person/' + p.who, p);
async function audit(store, who, label, action, actor) {
  const at = Date.now();
  try { await store.setJSON('audit/' + String(at).padStart(14, '0') + '-' + crypto.randomBytes(3).toString('hex'), { at, who: who.slice(0, 8), label, action, actor }); } catch (e) {}
}

async function listKeys(store, prefix) {
  const out = []; const r = await store.list({ prefix });
  for (const b of (r && r.blobs) || []) out.push(b.key);
  return out;
}
async function deleteSamples(store, who) {
  const keys = await listKeys(store, 'sample/' + who + '/');
  for (const k of keys) await store.delete(k);
  return keys.length;
}

// ---- speech to text ----
const EXT = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/amr': 'amr', 'audio/webm': 'webm', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };
async function fetchAudio(url, auth) {
  const r = await fetch(url, { headers: { Authorization: auth }, redirect: 'follow' });
  if (!r.ok) throw new Error('audio fetch ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_AUDIO) throw new Error('audio too large');
  return buf;
}
async function transcribeOpenAI(buf, type) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) { const e = new Error('no STT key'); e.code = 'NO_KEY'; throw e; }
  const base = String(type || 'audio/ogg').split(';')[0].trim().toLowerCase();
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: base }), 'voice.' + (EXT[base] || 'ogg'));
  fd.append('model', process.env.STT_MODEL || 'gpt-4o-transcribe');
  fd.append('response_format', 'json');
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), STT_MS);
  try {
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: fd, signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('stt ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
    return String(j.text || '').trim();
  } finally { clearTimeout(timer); }
}

// AVA's own server on the Mac mini (tools/stt-server): audio in, words out, nothing kept there.
async function transcribeOwn(buf, type) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), STT_MS);
  try {
    const r = await fetch(String(process.env.STT_URL).replace(/\/+$/, '') + '/transcribe', { method: 'POST', headers: { Authorization: 'Bearer ' + (process.env.STT_TOKEN || ''), 'Content-Type': String(type || 'audio/ogg').split(';')[0] }, body: buf, signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('own stt ' + r.status);
    return String(j.text || '').trim();
  } finally { clearTimeout(timer); }
}
const transcribeAny = (buf, type) => (usingOwnServer() ? transcribeOwn : transcribeOpenAI)(buf, type);

// The last voice-note result (worked and how long it took, or where it failed and why), shown in the admin Dialect tab so a failure
// can be found without digging through logs. Reasons are short, with web addresses removed; no recordings, no words, no secrets.
const why = e => [e && e.code, e && e.cause && e.cause.code, e && e.name === 'AbortError' ? 'timed out' : '', e && e.message].filter(Boolean).join(' ').replace(/https?:\/\/\S+/g, '[address]').slice(0, 160);
const note = async (store, v) => { try { await store.setJSON('status/stt', v); } catch (e) {} };

// ---- the WhatsApp side ----
// ctx: { event, params, text, media, who, answer, twilioAuth, now?, store?, fetchAudio?, transcribe? }
// Returns the answer() result when the message belongs to the exercise, or null to let AVA handle it as usual.
async function handle(ctx) {
  const { params, text, media, who, answer } = ctx;
  const now = ctx.now || Date.now();
  const audio = media > 0 && /^audio\//i.test(params.MediaContentType0 || '');
  const kwm = KEYWORD.exec(text || ''); const kw = kwm ? kwm[1].toLowerCase() : null;
  if (!kw && !audio && !text) return null;

  let store, p;
  try { store = ctx.store || open(ctx.event); p = await getPerson(store, who); } catch (e) { console.error('Dialect: storage', e && e.message); return null; }
  if (!p) return kw === 'dialect' ? answer("That isn't open to everyone yet. 🦜") : null;
  if (p.status === 'withdrawn') return kw === 'dialect' ? answer('Your words were deleted and this is closed for you. Ask Rohan if you would like to join again.') : null;
  if (p.status === 'paused') return kw === 'dialect' ? answer('This is paused for the moment. 🦜') : null;

  if (p.state !== 'idle' && now - (p.last || 0) > SESSION_MS) p.state = 'idle';
  if (p.state !== 'idle' && p.state !== 'consent' && !Array.isArray(p.plan)) p.state = 'idle'; // a record from before sets existed: start fresh with #dialect
  p.last = now;
  const save = () => putPerson(store, p);
  const ask = async () => { await save(); return answer(promptText(p)); };
  const finish = async () => { p.state = 'idle'; await save(); await audit(store, p.who, p.label, 'finished', 'person'); return answer(DONE_TEXT); };
  const next = async () => { p.idx++; p.pending = null; if (p.idx >= p.plan.length) return finish(); p.state = 'voice'; return ask(); };
  // begin or carry on: pick up the unfinished exercise, or draw a new one when the last is done (asNew) or there has been none yet
  const begin = async asNew => {
    if (unfinished(p)) { p.state = 'voice'; p.pending = null; return ask(); }
    if (p.plan && !asNew) { p.state = 'idle'; await save(); return answer(DONE_TEXT); }
    if (!startExercise(p)) { p.state = 'idle'; await save(); return answer(NO_MORE_TEXT); }
    p.state = 'voice'; return ask();
  };

  if (kw === 'withdraw') {
    const n = await deleteSamples(store, p.who);
    p.status = 'withdrawn'; p.state = 'idle'; p.pending = null; await save(); await audit(store, p.who, p.label, 'withdrew (' + n + ' samples deleted)', 'person');
    return answer('Done. Everything kept about you has been deleted. Thank you for trying it. 🦜');
  }
  if (kw === 'stop') { p.state = 'idle'; p.pending = null; await save(); return answer('Stopped. Send #dialect whenever you want to carry on. 🦜'); }
  if (kw === 'dialect' || kw === 'more') {
    p.status = 'active';
    if (!p.consentAt) { p.state = 'consent'; await save(); return answer(consentText()); }
    return begin(kw === 'more');
  }
  if (kw === 'skip') {
    if (p.state === 'voice' || p.state === 'check') return next();
    return null;
  }

  if (p.state === 'idle') return audio ? (await save(), answer('Send #dialect to start the exercise. 🦜')) : null;

  if (p.state === 'consent') {
    if (text && YES.test(text)) {
      p.consentAt = now; p.consentVersion = CONSENT_VERSION; p.adult = true;
      await audit(store, p.who, p.label, 'consented (18+) ' + CONSENT_VERSION, 'person');
      return begin(false);
    }
    await save(); return answer('Reply YES if you are 18 or older and happy to go ahead, or send #stop.');
  }

  if (p.state === 'check' && text && !audio) {
    const right = RIGHT.test(text);
    const at = now, pr = Q.BY_ID[p.plan[p.idx]];
    await store.setJSON('sample/' + p.who + '/' + String(at).padStart(14, '0') + '-' + pr.id, { pid: pr.id, prompt: pr.text, ai: p.pending.ai, final: right ? p.pending.ai : text.trim(), ok: right, at });
    return next();
  }

  if (audio) {
    const today = new Date(now).toISOString().slice(0, 10);
    if (p.day !== today) { p.day = today; p.tx = 0; }
    if (p.tx >= DAILY_TX) { await save(); return answer("That's plenty for today. Thank you! Send #dialect tomorrow to carry on. 🦜"); }
    let heard, stage = 'audio', t0 = Date.now();
    try {
      const buf = await (ctx.fetchAudio || fetchAudio)(params.MediaUrl0, ctx.twilioAuth ? ctx.twilioAuth() : '');
      p.tx++; stage = 'speech'; const t1 = Date.now();
      heard = await (ctx.transcribe || transcribeAny)(buf, params.MediaContentType0);
      await note(store, { ok: true, at: now, ms: Date.now() - t1, bytes: buf.length, via: usingOwnServer() ? 'own' : 'openai' });
    } catch (e) {
      console.error('Dialect: transcription failed', stage, e && e.code || '', e && e.message);
      await note(store, { ok: false, at: now, stage, ms: Date.now() - t0, via: usingOwnServer() ? 'own' : 'openai', why: why(e) });
      await save();
      return answer(e && e.code === 'NO_KEY' ? "I can't listen to voice notes just yet. Rohan is switching that on. 🦜" : "I couldn't hear that one. Please try sending it again.");
    }
    if (!heard) { await save(); return answer("I couldn't make that out. Try again closer to the phone, or send #skip."); }
    p.pending = { ai: heard }; p.state = 'check'; await save();
    return answer(`I heard: “${heard}”\n\nIf that's right, reply *right*. If not, type what you actually said.`);
  }

  // in a session, but typed text where a voice note was expected
  if (p.state === 'voice') { await save(); return answer('Please send a voice note 🎙️ so I can hear it, or type #skip.'); }
  await save();
  return answer('Reply *right* if I heard you correctly, type what you said, or send the voice note again.');
}

// ---- the admin side (used by admin-dialect.js) ----
async function addPerson(store, { number, label, region }, now = Date.now()) {
  const n = normaliseNumber(number); if (!n) throw new Error('That does not look like a phone number.');
  const who = whoOf(n); const existing = await getPerson(store, who).catch(() => null);
  if (existing && existing.status !== 'withdrawn') throw new Error('That number is already in the list.');
  const p = { who, label: String(label || '').trim().slice(0, 60) || 'Unnamed', region: String(region || '').trim().slice(0, 60), status: 'invited', state: 'idle', idx: 0, pending: null, ex: 0, plan: null, seen: [], added: now, last: 0, tx: 0, day: '' };
  await putPerson(store, p); await audit(store, who, p.label, 'added', 'admin');
  return p;
}
async function listPeople(store) {
  const people = [];
  for (const k of await listKeys(store, 'person/')) {
    const p = await store.get(k, { type: 'json' }); if (!p) continue;
    const samples = []; for (const sk of await listKeys(store, 'sample/' + p.who + '/')) { const s = await store.get(sk, { type: 'json' }); if (s) samples.push(s); }
    people.push({ who: p.who, label: p.label, region: p.region, status: p.status, state: p.state, progress: Math.min(p.idx || 0, (p.plan || []).length || Q.EXERCISE_SIZE), total: (p.plan || []).length || Q.EXERCISE_SIZE, exercise: p.ex || 0, consent: !!p.consentAt, samples: samples.length, right: samples.filter(s => s.ok).length, last: p.last || 0, added: p.added });
  }
  return people.sort((a, b) => a.added - b.added);
}
async function samplesOf(store, who) {
  const out = []; for (const k of await listKeys(store, 'sample/' + who + '/')) { const s = await store.get(k, { type: 'json' }); if (s) out.push(s); }
  return out.sort((a, b) => a.at - b.at);
}
async function setStatus(store, who, status) {
  if (!['active', 'paused', 'invited'].includes(status)) throw new Error('Unknown status');
  const p = await getPerson(store, who); if (!p) throw new Error('No such person');
  if (p.status === 'withdrawn') throw new Error('This person withdrew. Add them again if they ask to rejoin.');
  p.status = status === 'invited' && p.consentAt ? 'active' : status; if (status === 'paused') p.state = 'idle';
  await putPerson(store, p); await audit(store, who, p.label, 'status ' + p.status, 'admin'); return p;
}
async function removePerson(store, who) {
  const p = await getPerson(store, who); if (!p) throw new Error('No such person');
  const n = await deleteSamples(store, who); await store.delete('person/' + who);
  await audit(store, who, p.label, 'removed by admin (' + n + ' samples deleted)', 'admin'); return n;
}
async function exportAll(store) {
  const rows = [];
  for (const k of await listKeys(store, 'person/')) {
    const p = await store.get(k, { type: 'json' }); if (!p) continue;
    for (const s of await samplesOf(store, p.who)) rows.push({ speaker: p.label, region: p.region, prompt_id: s.pid, prompt: s.prompt, ai_heard: s.ai, said: s.final, ai_was_right: s.ok, at: new Date(s.at).toISOString() });
  }
  return rows;
}
async function auditLog(store, limit = 50) {
  const keys = (await listKeys(store, 'audit/')).sort().slice(-limit).reverse(); const out = [];
  for (const k of keys) { const a = await store.get(k, { type: 'json' }); if (a) out.push(a); }
  return out;
}

module.exports = { handle, why, usingOwnServer, open, kvStore, CONSENT_VERSION, normaliseNumber, whoOf, addPerson, listPeople, samplesOf, setStatus, removePerson, exportAll, auditLog, PROMPTS, _test: { KEYWORD, YES, RIGHT, consentText } };
