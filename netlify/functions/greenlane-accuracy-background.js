// TEMPORARY (to be removed after one run): tariff accuracy check. Runs Green Lane's own classifier (both AI stages,
// no remembered lines) on items a licensed broker already classified in real ASYCUDA entries, and stores the scores.
// Not linked from Green Lane. Locked to a one-off token (only its SHA-256 is here) and runs once.
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');
const gl = require('./greenlane-core');
const ITEMS = require('../../tests/fixtures/broker-classified.json').items;
const TOKEN_SHA = '6b0bab1bc71b8915e66d5b4859a5859672fbfcf105a567f2ab34273557338ac3';
const okToken = t => crypto.createHash('sha256').update(String(t || '')).digest('hex') === TOKEN_SHA;
exports.okToken = okToken;
exports.handler = async (event) => {
  if (!okToken((event.headers || {})['x-acc-token'])) return { statusCode: 401, body: 'Unauthorized' };
  try { connectLambda(event); } catch (e) {}
  const st = gl.store(getStore), K = 'accuracy/run';
  const prev = await st.get(K); if (prev && prev.state === 'running' && Date.now() - Date.parse(prev.started) < 15 * 60000) return { statusCode: 202 };
  const run = { state: 'running', started: new Date().toISOString(), done: 0, of: ITEMS.length, rows: [] }; await st.set(K, run);
  try {
    // as the entry screen does it: 6 items a call, and a call that fails is tried again one item at a time
    const tryEach = async (fn, c) => { try { return await fn(c); } catch (e) { run.retried = (run.retried || 0) + 1; run.lastError = String(e.message || e).slice(0, 200);
      const rs = []; for (const x of c) { try { rs.push(...(await fn([x]))); } catch (e2) { run.failedItems = (run.failedItems || 0) + 1; rs.push(null); } } return rs; } };
    for (let i = 0; i < ITEMS.length; i += 6) {
      const part = ITEMS.slice(i, i + 6).map(x => ({ description: x.description, origin: x.origin, fresh: true }));
      const a = await tryEach(cc => gl.classifyA(cc, async () => null), part);
      const idx = part.map((p, k) => k).filter(k => a[k] && a[k].stageA);
      const got = idx.length ? await tryEach(cc => gl.classifyB(cc), idx.map(k => ({ ...part[k], stageA: a[k].stageA }))) : [];
      const b = part.map((p, k) => { const j = idx.indexOf(k); return j >= 0 ? got[j] : null; });
      part.forEach((p, k) => {
        const want = ITEMS[i + k].broker_code, r = b[k] || (a[k] && a[k].final) || {}, code = r.code || '';
        const cands = ((a[k] && a[k].stageA && a[k].stageA.candidates) || []).map(c => c.code);
        run.rows.push({ description: p.description, set: ITEMS[i + k].set, broker: want, greenLane: code, confidence: r.confidence ?? null, alternative: r.alternative || null,
          exact: code === want, sub8: code.slice(0, 8) === want.slice(0, 8), hs6: code.slice(0, 6) === want.slice(0, 6), heading: code.slice(0, 4) === want.slice(0, 4),
          altMatches: r.alternative === want, inCandidates: cands.includes(want), questions: (r.questions || []).length, reason: String(r.reason || '').slice(0, 300) });
      });
      run.done = run.rows.length; await st.set(K, run);
    }
    run.state = 'done';
  } catch (e) { run.state = 'failed'; run.error = String(e.message || e).slice(0, 300); }
  run.finished = new Date().toISOString(); await st.set(K, run);
  return { statusCode: 202 };
};
