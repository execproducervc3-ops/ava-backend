// A question AVA couldn't answer, from somewhere other than askvincy.com's own chat:
// her own brain on the Pal Box / Mac, or the Event Pal page. Goes into unanswered_queries, the same
// "Knowledge gaps" list the daily gap-research agent works through.
//   POST /api/gap  { q: "What is Arnos Vale?", from: "ava-brain" | "eventpal-page" }
// Public, so: short text only, known senders only, and the same question isn't logged twice in a day.
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const FROM = ['ava-brain', 'eventpal-page', 'pal-phone'];
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const res = (code, obj) => ({ statusCode: code, headers: { ...CORS, 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return res(405, { error: 'POST only' });
  let b; try { b = JSON.parse(event.body || '{}'); } catch { return res(400, { error: 'Bad request' }); }
  const q = String(b.q || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  const from = FROM.includes(b.from) ? b.from : null;
  if (!from || q.length < 4) return res(400, { error: 'Bad request' });
  const since = new Date(Date.now() - 24 * 3600e3).toISOString();
  const { data: dup } = await supabase.from('unanswered_queries').select('query_text').ilike('query_text', q).gte('occurred_at', since).limit(1);
  if (dup && dup.length) return res(200, { ok: true, duplicate: true });
  const { error } = await supabase.from('unanswered_queries').insert({ query_text: q, category_guess: `from:${from}` });
  return error ? res(500, { error: 'Not logged' }) : res(200, { ok: true });
};
