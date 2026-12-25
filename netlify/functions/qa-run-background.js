// Background function (name ends in -background; up to 15 minutes): asks the live AVA every question in tools/qa/questions.json
// and logs each wrong answer to the health log (kind qa_fail), which health-watch turns into a Telegram alert.
// Started once a day by qa-schedule.js. Each question is one real model call.
const { getStore, connectLambda } = require('@netlify/blobs');
const H = require('./health-core');
const Q = require('../../tools/qa/core');
const MAX_MS = 13 * 60e3;

exports.handler = async (event) => {
  const key = (event.headers || {})['x-agent-key'];
  if (!process.env.ADMIN_SECRET || key !== process.env.ADMIN_SECRET) return { statusCode: 401, body: 'Unauthorized' };
  try { connectLambda(event); } catch (e) {}
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL;
  if (!base) return { statusCode: 500, body: 'no site URL' };
  const st = H.store(getStore), started = Date.now();
  const ask = Q.askOverHttp(`${base}/.netlify/functions/ava-chat`, { 'x-agent-key': process.env.ADMIN_SECRET });
  const results = [];
  for (const q of Q.load()) {
    if (Date.now() - started > MAX_MS) { console.log('qa-run: stopped at the time limit'); break; }
    const [r] = await Q.runAll(ask, { only: [q.id], delayMs: 300 });
    results.push(r);
    if (!r.ok) { console.log('qa FAIL', r.id, r.problems.join('; '), '| said:', r.text.replace(/\s+/g, ' ').slice(0, 200)); await H.record(st, 'qa_fail', { id: r.id, problem: r.problems.join('; ') }); }
  }
  const bad = results.filter(r => !r.ok);
  try { if (st) await st.setJSON('qa_last', { at: Date.now(), asked: results.length, failed: bad.map(r => ({ id: r.id, q: r.q, problems: r.problems, said: r.text.replace(/\s+/g, ' ').slice(0, 300) })) }); } catch (e) {}
  console.log(`qa-run: ${results.length - bad.length}/${results.length} passed${bad.length ? '; failed: ' + bad.map(r => r.id).join(', ') : ''}`);
  return { statusCode: 200, body: JSON.stringify({ asked: results.length, failed: bad.map(r => r.id) }) };
};
