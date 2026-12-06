// TEMPORARY (removed after the run): tariff accuracy check, two rounds, on items licensed brokers classified in real
// ASYCUDA entries. Round 1 ("r1"): Green Lane's classifier as is, nothing answered. Round 2 ("r2"): a simulated
// broker answers Green Lane's own questions from the facts of the goods (the wording of the line the broker used,
// never its code), and CARICOM-origin goods get the certificate-of-origin fact; then Green Lane rechecks, exactly
// as "Recheck with my answers" does. Locked to a one-off token (only its SHA-256 is here).
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const ITEMS = require('../../tests/fixtures/broker-classified.json').items;
const TOKEN_SHA = 'ffb6b11e2a9e29e75b975ae1029ce4513d488d327f79fe3cd2d1d6939907e4c9';
const okToken = t => crypto.createHash('sha256').update(String(t || '')).digest('hex') === TOKEN_SHA;
exports.okToken = okToken;
const CARICOM = new Set(['AG', 'BB', 'BS', 'BZ', 'DM', 'GD', 'GY', 'HT', 'JM', 'KN', 'LC', 'MS', 'SR', 'TT', 'VC']);
const facts = x => { const l = gl.line(x.broker_code) || {}; return [l.hs, l.desc].filter(Boolean).join(' › ').replace(/\b\d{4,}\b/g, '').slice(0, 400); };
const cert = x => { if (!CARICOM.has(x.origin)) return null; const d = String((gl.line(x.broker_code) || {}).desc || '');
  return /third countr/i.test(d) ? 'No CARICOM certificate of origin was supplied, so CARICOM preference is not claimed.' : /mdc|ldc/i.test(d) ? 'A CARICOM certificate of origin was supplied.' : null; };
async function brokerAnswers(list) {   // list: [{n, description, facts, questions}] -> {n: [{q,a}]}
  const sys = 'You are a customs broker in St Vincent with the goods and their paperwork in front of you. For each item you are given the facts you know about the goods. Answer each question in a few words, using only those facts. If the facts do not settle a question, answer exactly "unknown". Never mention tariff codes, headings, chapters or duty rates. Reply with JSON only: {"items":[{"n":0,"answers":["..."]}]}';
  let t = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: gl.MODEL, max_tokens: 4000, system: sys, messages: [{ role: 'user', content: JSON.stringify(list) }] }) });
    if (r.status === 429 || r.status === 529) { await new Promise(z => setTimeout(z, 2000 * (attempt + 1))); continue; }
    const j = await r.json(); t = ((j.content || []).find(c => c.type === 'text') || {}).text || ''; break;
  }
  const aa = t.indexOf('{'), bb = t.lastIndexOf('}'); if (aa < 0 || bb < aa) throw new Error('no JSON from answers');
  const o = JSON.parse(t.slice(aa, bb + 1)); const out = {};
  for (const it of o.items || []) { const src = list.find(x => x.n === it.n); if (src) out[it.n] = src.questions.map((q, k) => ({ q, a: String((it.answers || [])[k] || 'unknown') })).filter(x => !/^unknown$/i.test(x.a.trim())); }
  return out;
}
exports.handler = async (event) => {
  if (!okToken((event.headers || {})['x-acc-token'])) return { statusCode: 401, body: 'Unauthorized' };
  try { connectLambda(event); } catch (e) {}
  const mode = (event.queryStringParameters || {}).mode === 'r2' ? 'r2' : 'r1';
  const st = gl.store(getStore), K = 'accuracy/' + mode;
  const prev = await st.get(K); if (prev && prev.state === 'running' && Date.now() - Date.parse(prev.started) < 15 * 60000) return { statusCode: 202 };
  const r1 = mode === 'r2' ? await st.get('accuracy/r1') : null;
  if (mode === 'r2' && !(r1 && r1.state === 'done')) { await st.set(K, { state: 'failed', error: 'round 1 not done' }); return { statusCode: 202 }; }
  const run = { state: 'running', mode, started: new Date().toISOString(), done: 0, of: ITEMS.length, rows: [], retried: 0, failedItems: 0, answered: 0, answersGiven: 0 }; await st.set(K, run);
  const tryEach = async (fn, c) => { try { return await fn(c); } catch (e) { run.retried++; run.lastError = String(e.message || e).slice(0, 200);
    const rs = []; for (const x of c) { try { rs.push(...(await fn([x]))); } catch (e2) { run.failedItems++; rs.push(null); } } return rs; } };
  try {
    for (let i = 0; i < ITEMS.length; i += 6) {
      const src = ITEMS.slice(i, i + 6);
      let part = src.map(x => ({ description: x.description, origin: x.origin, fresh: true }));
      if (mode === 'r2') {
        const prevRows = r1.rows.slice(i, i + 6);
        const ask = prevRows.map((r, k) => ({ n: k, description: src[k].description, facts: facts(src[k]), questions: (r.questionText || []) })).filter(x => x.questions.length);
        let ans = {}; if (ask.length) { try { ans = await brokerAnswers(ask); } catch (e) { run.lastError = 'answers: ' + String(e.message).slice(0, 150); } }
        part = part.map((p, k) => { const a = [...(ans[k] || [])], c = cert(src[k]); if (c) a.push({ q: 'Is there a CARICOM certificate of origin?', a: c });
          if (a.length) { run.answered++; run.answersGiven += a.length; } return a.length ? { ...p, answers: a } : p; });
      }
      const a = await tryEach(cc => gl.classifyA(cc, async () => null), part);
      const idx = part.map((p, k) => k).filter(k => a[k] && a[k].stageA);
      const got = idx.length ? await tryEach(cc => gl.classifyB(cc), idx.map(k => ({ ...part[k], stageA: a[k].stageA }))) : [];
      const b = part.map((p, k) => { const j = idx.indexOf(k); return j >= 0 ? got[j] : null; });
      part.forEach((p, k) => {
        const want = src[k].broker_code, r = b[k] || {}, code = r.code || '';
        const cands = ((a[k] && a[k].stageA && a[k].stageA.candidates) || []).map(c => c.code);
        run.rows.push({ description: p.description, origin: p.origin, set: src[k].set, broker: want, greenLane: code, confidence: r.confidence ?? null, alternative: r.alternative || null,
          exact: code === want, sub8: code.slice(0, 8) === want.slice(0, 8), hs6: code.slice(0, 6) === want.slice(0, 6), heading: code.slice(0, 4) === want.slice(0, 4),
          altMatches: r.alternative === want, inCandidates: cands.includes(want), questionText: r.questions || [], answers: p.answers || [], reason: String(r.reason || '').slice(0, 300) });
      });
      run.done = run.rows.length; await st.set(K, run);
      await new Promise(z => setTimeout(z, 1200));   // space the batches so the AI rate limit doesn't cascade
    }
    run.state = 'done';
  } catch (e) { run.state = 'failed'; run.error = String(e.message || e).slice(0, 300); }
  run.finished = new Date().toISOString(); await st.set(K, run);
  return { statusCode: 202 };
};
