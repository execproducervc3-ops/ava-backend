// The golden question set: real questions Rohan and users have asked, each with what a good answer must and must not say.
// check() judges one answer; runAll() asks AVA every question through a caller-supplied function. Pure, so it is tested offline.
// required, not read with fs, so the bundler includes it in the function (files read from disk need included_files)
const load = () => JSON.parse(JSON.stringify(require('./questions.json')));
const re = (s) => new RegExp(s, 'im');

function check(q, text) {
  const problems = [], t = String(text || '');
  if (!t.trim()) return { ok: false, problems: ['empty answer'] };
  for (const m of q.must || []) if (!re(m).test(t)) problems.push(`missing /${m}/`);
  for (const m of q.mustNot || []) if (re(m).test(t)) problems.push(`must not say /${m}/`);
  if (q.maxLen && t.length > q.maxLen) problems.push(`too long (${t.length} > ${q.maxLen})`);
  if (q.minLen && t.length < q.minLen) problems.push(`too short (${t.length} < ${q.minLen})`);
  if (/\bon a break\b/i.test(t) && !/break/.test(q.q)) problems.push('AVA said she is on a break');
  return { ok: !problems.length, problems };
}

// ask(question) -> answer text. Questions run one at a time (each is a real model call); `only` limits to some ids.
async function runAll(ask, { only, delayMs = 400 } = {}) {
  const results = [];
  for (const q of load()) {
    if (only && !only.includes(q.id)) continue;
    let text = '', error = null;
    try { text = await ask(q); } catch (e) { error = e.message; }
    const r = error ? { ok: false, problems: ['request failed: ' + error] } : check(q, text);
    results.push({ id: q.id, q: q.q, why: q.why, ok: r.ok, problems: r.problems, text });
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
  }
  return results;
}

// One question through the live function over HTTP. channel 'whatsapp' gets the short style, as on the 784 number.
function askOverHttp(url, headers) {
  return async (q) => {
    const res = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: JSON.stringify({ qa: !!headers, channel: q.channel || 'web', messages: [{ role: 'user', content: q.q }] }), signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json(); return j.text || '';
  };
}
module.exports = { load, check, runAll, askOverHttp };
