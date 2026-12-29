// The dialect exercise (netlify/functions/dialect-wa.js): allowlist, consent, adult check, prompts, voice-note path, corrections,
// stop/skip/withdraw, privacy, and that everyone not on the list is untouched.
// Run: NODE_PATH=/tmp/blobs/node_modules:/home/claude/deps/node_modules node tests/dialect.js
const path = require('path');
const D = require(path.join(__dirname, '../netlify/functions/dialect-wa.js'));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };

const fakeSupabase = require('./fake-kv-supabase.js');
const rows = new Map(); const store = D.kvStore(fakeSupabase(rows));
const mem = { values: () => rows.values(), keys: () => rows.keys() };   // the saved records, for the privacy checks below

const NUM = '1784-555-0100', FROM = 'whatsapp:+17845550100', STRANGER = 'whatsapp:+17845550999';
const sentences = []; let heardNext = 'where yuh going', sttFail = false, fetched = 0;
const fetchAudio = async () => { fetched++; return Buffer.from('ogg'); };
const transcribe = async () => { if (sttFail) throw new Error('boom'); return heardNext; };
let clock = Date.UTC(2026, 11, 29, 14, 0, 0);
const say = async (from, text, extra = {}) => {
  const out = []; const params = { From: from, NumMedia: extra.audio ? '1' : '0', ...(extra.audio ? { MediaContentType0: 'audio/ogg', MediaUrl0: 'https://api.twilio.com/x' } : {}) };
  const r = await D.handle({ params, text, media: extra.audio ? 1 : 0, who: D.whoOf(from), answer: async b => { out.push(b); return { sent: b }; }, twilioAuth: () => 'Basic x', store, now: clock += (extra.gap || 1000), fetchAudio, transcribe });
  return { r, text: out[0] || null };
};
(async () => {
  ok(D.normaliseNumber(NUM) === FROM, 'number written with dashes is normalised');
  ok(D.normaliseNumber('784 555 0100') === FROM && D.normaliseNumber('+1 (784) 555-0100') === FROM && D.normaliseNumber('5550100') === FROM, 'other spellings and a 7-digit local number');
  ok(D.normaliseNumber('12') === null && D.normaliseNumber('') === null, 'rubbish is refused');

  // not on the list: untouched
  let x = await say(FROM, '#dialect'); ok(/isn't open to everyone/.test(x.text), 'keyword from a stranger gets a polite closed message');
  x = await say(FROM, 'where can I get roti?'); ok(x.r === null, 'ordinary question from a stranger goes to AVA as usual');
  x = await say(FROM, '', { audio: true }); ok(x.r === null && fetched === 0, 'voice note from a stranger is not fetched or transcribed');
  x = await say(FROM, '#stop'); ok(x.r === null, '#stop from a stranger is ignored');

  // add by admin: only a hash is stored
  const p = await D.addPerson(store, { number: NUM, label: 'Zonika', region: 'Kingstown' }, clock);
  ok(p.who === D.whoOf(FROM), 'person is keyed by the same salted hash the chat uses');
  ok(![...rows.values()].some(v => /7845550100|17845550100|5550100/.test(JSON.stringify(v))) && ![...rows.keys()].some(k => /5550100/.test(k)), 'the phone number is never stored');
  let threw = false; try { await D.addPerson(store, { number: '784-555-0100', label: 'again' }); } catch (e) { threw = true; } ok(threw, 'adding the same number twice is refused');

  // consent and adult check
  x = await say(STRANGER, 'hello'); ok(x.r === null, 'other numbers still untouched');
  x = await say(FROM, 'hello there'); ok(x.r === null, 'before #dialect, an invited person chats normally');
  x = await say(FROM, '', { audio: true }); ok(/Send #dialect/.test(x.text) && fetched === 0, 'voice note before starting: told to send #dialect, nothing transcribed');
  x = await say(FROM, '#dialect'); ok(/18 or older/.test(x.text) && /do not keep the recording/.test(x.text) && /#withdraw/.test(x.text), 'consent message states 18+, no recording kept, how to withdraw');
  x = await say(FROM, 'maybe'); ok(/Reply YES/.test(x.text), 'anything but yes does not start it');
  x = await say(FROM, '', { audio: true }); ok(/Reply YES/.test(x.text) && fetched === 0, 'a voice note before consent is not transcribed');
  x = await say(FROM, 'YES'); ok(/Question 1 of 10/.test(x.text) && /Send a voice note/.test(x.text), 'YES starts question 1');
  let pr = await store.get('person/' + p.who); ok(pr.consentAt && pr.adult === true && pr.consentVersion === D.CONSENT_VERSION, 'consent, adult confirmation and wording version recorded');

  // voice note, confirm
  x = await say(FROM, 'I will type instead'); ok(/send a voice note/i.test(x.text), 'typed text where a voice note is expected is steered back');
  x = await say(FROM, '', { audio: true }); ok(/I heard: “where yuh going”/.test(x.text) && /\*right\*/.test(x.text) && fetched === 1, 'voice note is transcribed and read back');
  x = await say(FROM, 'right'); ok(/Question 2 of 10/.test(x.text), '"right" saves it and moves to question 2');
  let samples = await D.samplesOf(store, p.who); ok(samples.length === 1 && samples[0].ok === true && samples[0].final === 'where yuh going' && samples[0].pid === 'a1', 'confirmed sample saved with its prompt');

  // voice note, correction
  heardNext = 'hurry up'; x = await say(FROM, '', { audio: true });
  x = await say(FROM, 'hurry up nuh'); ok(/Question 3 of 10/.test(x.text), 'a typed correction also moves on');
  samples = await D.samplesOf(store, p.who); ok(samples[1].ok === false && samples[1].ai === 'hurry up' && samples[1].final === 'hurry up nuh', 'correction saved against what AVA heard');

  // sending the note again in the check step replaces what AVA heard
  heardNext = 'first try'; await say(FROM, '', { audio: true }); heardNext = 'second try'; x = await say(FROM, '', { audio: true });
  ok(/second try/.test(x.text), 'a second voice note while checking replaces the first reading'); await say(FROM, 'right');
  samples = await D.samplesOf(store, p.who); ok(samples.at(-1).final === 'second try' && samples.length === 3, 'only the final reading is kept');

  // failures
  sttFail = true; x = await say(FROM, '', { audio: true }); ok(/couldn't hear/.test(x.text), 'a failed transcription asks to resend, no crash');
  pr = await store.get('person/' + p.who); ok(pr.state === 'voice' && pr.idx === 3, 'a failure does not lose the place'); sttFail = false;
  heardNext = ''; x = await say(FROM, '', { audio: true }); ok(/couldn't make that out/.test(x.text), 'an empty transcript is handled'); heardNext = 'x';

  // skip, stop, resume
  x = await say(FROM, '#skip'); ok(/Question 5 of 10/.test(x.text), '#skip moves on');
  x = await say(FROM, '#stop'); ok(/Stopped/.test(x.text), '#stop stops');
  x = await say(FROM, 'hello'); ok(x.r === null, 'after #stop, ordinary chat goes to AVA');
  x = await say(FROM, '#dialect'); ok(/Question 5 of 10/.test(x.text), '#dialect resumes where she left off, without asking consent again');
  x = await say(FROM, 'hello', { gap: 3 * 3600e3 }); ok(x.r === null, 'a session left for hours closes, so a later "hello" is normal chat');

  // admin views
  const list = await D.listPeople(store); ok(list.length === 1 && list[0].samples === 3 && list[0].right === 2 && list[0].progress === 4 && list[0].consent, 'admin list: progress, answers and accuracy');
  ok((await D.exportAll(store)).length === 3 && (await D.exportAll(store))[0].speaker === 'Zonika', 'export has the words and the speaker label only');
  ok(!JSON.stringify(await D.exportAll(store)).includes(p.who), 'export does not include the hash');
  await D.setStatus(store, p.who, 'paused'); x = await say(FROM, '#dialect'); ok(/paused/.test(x.text), 'paused person is told so');
  x = await say(FROM, '', { audio: true }); ok(x.r === null, 'a paused person\'s voice note is not processed');
  await D.setStatus(store, p.who, 'active'); x = await say(FROM, '#dialect'); ok(/Question 5 of 10/.test(x.text), 'resumed by admin');

  // finish the set
  for (let i = 4; i < 10; i++) { await say(FROM, '', { audio: true }); x = await say(FROM, 'right'); }
  ok(/That's the whole set/.test(x.text), 'finishing the 10th question says thank you');
  x = await say(FROM, '#dialect'); ok(/That's the whole set/.test(x.text), '#dialect after finishing does not restart');

  // daily cap
  const q = await D.addPerson(store, { number: '784-555-0111', label: 'Cap' }, clock); const F2 = 'whatsapp:+17845550111';
  await say(F2, '#dialect'); await say(F2, 'yes');
  for (let i = 0; i < 3; i++) { await say(F2, '', { audio: true }); await say(F2, 'right'); }
  const cp = await store.get('person/' + q.who); cp.tx = 40; cp.day = new Date(clock).toISOString().slice(0, 10); await store.setJSON('person/' + q.who, cp);
  const before = fetched; const last = await say(F2, '', { audio: true });
  ok(/plenty for today/.test(last.text) && fetched === before, 'daily voice-note cap stops fetching and transcribing');

  // withdraw deletes everything
  x = await say(FROM, '#withdraw'); ok(/deleted/.test(x.text), '#withdraw confirms');
  ok((await D.samplesOf(store, p.who)).length === 0, '#withdraw deletes their words');
  x = await say(FROM, '#dialect'); ok(/deleted and this is closed/.test(x.text), 'a withdrawn person stays out');
  ok((await D.auditLog(store)).some(a => /withdrew/.test(a.action)) && (await D.auditLog(store)).some(a => /consented/.test(a.action)), 'audit log records consent and withdrawal');

  // admin removal
  const n = await D.removePerson(store, q.who); ok(n === 3 && !(await store.get('person/' + q.who)), 'admin removal deletes the person and their words');

  // no key configured: told, and the place is kept
  const realTx = transcribe; const savedKey = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  const r3 = await D.addPerson(store, { number: '784-555-0122', label: 'NoKey' }, clock); const F3 = 'whatsapp:+17845550122'; await say(F3, '#dialect'); await say(F3, 'yes');
  const out = []; const rr = await D.handle({ params: { From: F3, NumMedia: '1', MediaContentType0: 'audio/ogg', MediaUrl0: 'u' }, text: '', media: 1, who: D.whoOf(F3), answer: async b => { out.push(b); return 1; }, twilioAuth: () => '', store, now: clock += 1000, fetchAudio });
  ok(/switching that on/.test(out[0] || ''), 'no speech key: a clear message, not a crash'); if (savedKey) process.env.OPENAI_API_KEY = savedKey;

  // which speech service: AVA's own server when STT_URL is set, never a silent switch to a third party
  const savedUrl = process.env.STT_URL, savedKey2 = process.env.OPENAI_API_KEY, realFetch = global.fetch; let hits = [];
  delete process.env.STT_URL; process.env.OPENAI_API_KEY = 'sk-test';
  ok(/OpenAI/.test(D._test.consentText()) && !/own computer/.test(D._test.consentText()), 'consent names OpenAI when OpenAI is the service');
  process.env.STT_URL = 'https://stt.example.test/'; process.env.STT_TOKEN = 'tok-123';
  ok(/AVA's own computer/.test(D._test.consentText()) && !/OpenAI/.test(D._test.consentText()), 'consent says "AVA\'s own computer" when the own server is used');
  ok(D.usingOwnServer(), 'own server is chosen when STT_URL is set');
  global.fetch = async (u, o) => { hits.push({ u, o }); return { ok: true, status: 200, json: async () => ({ text: ' hello from the mini ' }) }; };
  const F4 = 'whatsapp:+17845550155'; await D.addPerson(store, { number: '784-555-0155', label: 'Own' }, clock); await say(F4, '#dialect'); await say(F4, 'yes');
  const o4 = []; await D.handle({ params: { From: F4, NumMedia: '1', MediaContentType0: 'audio/ogg; codecs=opus', MediaUrl0: 'u' }, text: '', media: 1, who: D.whoOf(F4), answer: async b => { o4.push(b); return 1; }, twilioAuth: () => '', store, now: clock += 1000, fetchAudio });
  ok(/hello from the mini/.test(o4[0] || ''), 'voice note is transcribed by the own server');
  ok(hits.length === 1 && hits[0].u === 'https://stt.example.test/transcribe' && hits[0].o.headers.Authorization === 'Bearer tok-123' && hits[0].o.headers['Content-Type'] === 'audio/ogg', 'sent to the own server with the token, once');
  ok(!hits.some(h => /openai/.test(h.u)), 'nothing goes to OpenAI while the own server is set');
  hits = []; global.fetch = async (u, o) => { hits.push({ u }); if (/stt\.example/.test(u)) return { ok: false, status: 502, json: async () => ({}) }; return { ok: true, status: 200, json: async () => ({ text: 'LEAK' }) }; };
  const o5 = []; await D.handle({ params: { From: F4, NumMedia: '1', MediaContentType0: 'audio/ogg', MediaUrl0: 'u' }, text: '', media: 1, who: D.whoOf(F4), answer: async b => { o5.push(b); return 1; }, twilioAuth: () => '', store, now: clock += 1000, fetchAudio });
  ok(/couldn't hear/.test(o5[0] || '') && !hits.some(h => /openai/.test(h.u)), 'if the own server is down, the person is asked to resend: no silent fallback to OpenAI');
  global.fetch = realFetch; if (savedUrl) process.env.STT_URL = savedUrl; else delete process.env.STT_URL; if (savedKey2) process.env.OPENAI_API_KEY = savedKey2; else delete process.env.OPENAI_API_KEY;

  // the store: always the latest saved value, prefix listing, and real errors are not hidden
  const kv = D.kvStore(fakeSupabase(new Map()));
  await kv.setJSON('person/a', { n: 1 }); await kv.setJSON('person/a', { n: 2 });
  ok((await kv.get('person/a')).n === 2, 'a write is read back at once, and overwrites the earlier one');
  ok(await kv.get('person/none') === null, 'a missing key reads as null');
  await kv.setJSON('person/b', {}); await kv.setJSON('sample/a/1', {}); await kv.setJSON('sample/a_x/1', {});
  ok((await kv.list({ prefix: 'person/' })).blobs.map(x => x.key).sort().join() === 'person/a,person/b', 'listing by prefix');
  ok((await kv.list({ prefix: 'sample/a/' })).blobs.length === 1, 'a prefix with an underscore-like neighbour does not leak across');
  await kv.delete('person/a'); ok(await kv.get('person/a') === null, 'delete removes it');
  const bad = D.kvStore(fakeSupabase(new Map(), { fail: 'relation "dialect_kv" does not exist' })); let thrown = '';
  try { await bad.get('k'); } catch (e) { thrown = e.message; } ok(/dialect_kv/.test(thrown), 'a missing table or outage is an error, not silence');

  // the last voice-note result is recorded for the admin tab: where it failed, how long it took, no addresses
  const F6 = 'whatsapp:+17845550166'; await D.addPerson(store, { number: '784-555-0166', label: 'Diag' }, clock); await say(F6, '#dialect'); await say(F6, 'yes');
  const voice = (fa, tr) => D.handle({ params: { From: F6, NumMedia: '1', MediaContentType0: 'audio/ogg', MediaUrl0: 'u' }, text: '', media: 1, who: D.whoOf(F6), answer: async b => b, twilioAuth: () => '', store, now: clock += 1000, fetchAudio: fa, transcribe: tr });
  await voice(async () => { throw new Error('audio fetch 401'); }, transcribe);
  let st6 = await store.get('status/stt'); ok(st6 && st6.ok === false && st6.stage === 'audio' && /401/.test(st6.why), 'a failed audio fetch is recorded as the audio step');
  await voice(fetchAudio, async () => { const e = new Error('fetch failed https://quiet-tunnel.trycloudflare.com/transcribe'); e.cause = { code: 'ENOTFOUND' }; throw e; });
  st6 = await store.get('status/stt'); ok(st6.stage === 'speech' && /ENOTFOUND/.test(st6.why) && !/trycloudflare/.test(st6.why) && /\[address\]/.test(st6.why), 'a failed speech step is recorded, with the web address removed');
  await voice(fetchAudio, async () => { const e = new Error('The operation was aborted'); e.name = 'AbortError'; throw e; });
  st6 = await store.get('status/stt'); ok(/timed out/.test(st6.why), 'a time-out is called a time-out');
  heardNext = 'ok then'; await voice(fetchAudio, transcribe);
  st6 = await store.get('status/stt'); ok(st6.ok === true && typeof st6.ms === 'number' && st6.bytes === 3, 'a success records how long it took');
  ok(!JSON.stringify(st6).includes('ok then'), 'the status never holds what was said');

  // ---- question sets: anchors, drawing, #more, no repeats ----
  const Q = require('../netlify/functions/dialect-prompts.js');
  const sp = await D.addPerson(store, { number: '784-555-0144', label: 'Sets' }, clock); const F9 = 'whatsapp:+17845550144';
  await say(F9, '#dialect'); await say(F9, 'yes');
  const first = (await store.get('person/' + sp.who)).plan;
  ok(first.length === 10 && new Set(first).size === 10, 'the first set is 10 different questions');
  ok(first[0] === 'a1' && first[4] === 'a2' && first[9] === 'a3' && first.filter(i => i[0] === 'a').length === 3, 'the 3 anchors sit at the same places for everyone');
  const themes = {}; first.filter(i => i[0] === 'q').forEach(i => { const t = Q.BY_ID[i].theme; themes[t] = (themes[t] || 0) + 1; });
  ok(Math.max(...Object.values(themes)) <= 2, 'no more than 2 questions from one theme');
  for (let i = 0; i < 10; i++) { await say(F9, '', { audio: true }); x = await say(F9, 'right'); }
  ok(/whole set/.test(x.text), 'a full set finishes');
  x = await say(F9, '#more'); ok(/Question 1 of 10/.test(x.text), '#more after finishing starts a new set');
  const second = (await store.get('person/' + sp.who)).plan;
  ok(second.length === 10 && second.every(i => i[0] === 'q') && !second.some(i => first.includes(i)), 'the second set is 10 new questions, none repeated, no anchors');
  ok(!(await store.get('person/' + sp.who)).seen.some((v, i, a) => a.indexOf(v) !== i), 'the list of questions already given has no duplicates');
  x = await say(F9, '#stop'); x = await say(F9, '#more'); ok(/Question 1 of 10/.test(x.text) && (await store.get('person/' + sp.who)).plan.join() === second.join(), '#more part-way through a set carries on with the same set');
  x = await say(F9, '', { audio: true }); x = await say(F9, 'right'); ok(/Question 2 of 10/.test(x.text), 'answering in the second set moves along');
  const ss = await D.samplesOf(store, sp.who); ok(ss.some(v => v.pid === second[0]), 'a second-set answer is saved against its own question id');
  // a draw never repeats and ends: use up the pool
  let seenAll = [], cnt = 0, firstDraw = true; for (;;) { const d = Q.draw(seenAll, firstDraw); if (!d.length) break; ok(!d.some(i => seenAll.includes(i)), 'draw ' + (cnt + 1) + ' repeats nothing'); seenAll = seenAll.concat(d); cnt++; firstDraw = false; }
  ok(seenAll.length === Q.ALL.length && new Set(seenAll).size === Q.ALL.length, 'every question is asked once, then there are none left');
  // nothing left to ask
  const r0 = await D.addPerson(store, { number: '784-555-0188', label: 'Used up' }, clock); const F7 = 'whatsapp:+17845550188';
  const rec = await store.get('person/' + r0.who); rec.consentAt = clock; rec.adult = true; rec.ex = 12; rec.plan = ['q1']; rec.idx = 1; rec.seen = Q.ALL.map(v => v.id); await store.setJSON('person/' + r0.who, rec);
  x = await say(F7, '#more'); ok(/answered everything I have/.test(x.text), 'when every question has been used, #more says so kindly');
  // a record from before sets existed starts fresh
  const old = await D.addPerson(store, { number: '784-555-0177', label: 'Old' }, clock); const F8 = 'whatsapp:+17845550177';
  const orec = await store.get('person/' + old.who); orec.consentAt = clock; orec.adult = true; delete orec.plan; delete orec.seen; delete orec.ex; orec.idx = 3; orec.state = 'voice'; await store.setJSON('person/' + old.who, orec);
  x = await say(F8, '', { audio: true }); ok(/Send #dialect/.test(x.text), 'a voice note from a record without a set is sent back to #dialect');
  x = await say(F8, '#dialect'); ok(/Question 1 of 10/.test(x.text) && (await store.get('person/' + old.who)).plan.length === 10, '#dialect gives that person a proper set');

  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
