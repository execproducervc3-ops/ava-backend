// Local AVA (her own model on Rohan's Mac) reads the web, picks out lasting facts about SVG and sends
// them here. Each one becomes a draft in the admin's Agent drafts tab: nothing reaches AVA's knowledge
// until Rohan approves it there. Protected by a key made in the admin (Agent drafts › Connect local AVA);
// only its hash is stored, in a hidden agent_drafts row.
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const { CATEGORIES, BLOCK } = require('./news-facts.js');

const H = { 'Content-Type': 'application/json' };
const json = (code, body) => ({ statusCode: code, headers: H, body: JSON.stringify(body) });
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const DAILY_CAP = 100;

async function keyOk(key) {
  if (!key || key.length < 24) return false;
  const { data } = await supabase.from('agent_drafts').select('payload').eq('agent', 'local_ava').eq('subject', '__key__').maybeSingle();
  const want = data && data.payload && data.payload.hash;
  if (!want) return false;
  const a = Buffer.from(sha(key)), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

exports.handler = async (event) => {
  const key = (event.headers || {})['x-brain-key'] || (event.headers || {})['X-Brain-Key'];
  if (!(await keyOk(key))) return json(401, { error: 'Local AVA is not connected, or the key is wrong.' });
  // GET: what to look for first, the questions AVA couldn't answer (kept behind the key, as people typed them).
  if (event.httpMethod === 'GET') {
    const { data } = await supabase.from('unanswered_queries').select('query_text').eq('resolved', false).order('occurred_at', { ascending: false }).limit(300);
    return json(200, { gaps: [...new Set((data || []).map(r => String(r.query_text || '').trim()).filter(t => t.length > 3))] });
  }
  if (event.httpMethod !== 'POST') return json(405, { error: 'GET or POST only' });
  let body; try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Bad JSON' }); }
  const list = Array.isArray(body.drafts) ? body.drafts.slice(0, 50) : [];
  const since = new Date(Date.now() - 86400e3).toISOString();
  const { count } = await supabase.from('agent_drafts').select('id', { count: 'exact', head: true }).eq('agent', 'local_ava').gte('created_at', since).neq('subject', '__key__');
  let room = Math.max(0, DAILY_CAP - (count || 0));
  const out = { added: 0, skipped: [] };
  for (const d of list) {
    const fact = String(d.fact || '').trim().slice(0, 500), quote = String(d.quote || '').trim().slice(0, 600);
    const subject = String(d.subject || '').trim().slice(0, 80), url = String(d.source_url || '');
    const why = !CATEGORIES.includes(d.category) ? 'category' : fact.length < 20 ? 'fact too short' : quote.length < 30 ? 'no quote'
      : !/^https?:\/\//.test(url) ? 'no source' : !subject ? 'no label' : BLOCK.test(fact) ? 'sensitive topic (politics, crime, deaths)' : !room ? 'daily limit' : null;
    if (why) { out.skipped.push({ subject, why }); continue; }
    const payload = { type: 'news_fact', origin: 'local_ava', category: d.category, fact, subject, quote, sources: [url],
      article_title: String(d.source_title || '').slice(0, 160) || url, one_source: true, found_at: new Date().toISOString(), model: String(d.model || '').slice(0, 40) };
    const { error, data } = await supabase.from('agent_drafts')
      .upsert({ agent: 'local_ava', kind: 'finding', subject, payload, status: 'pending' }, { onConflict: 'agent,subject', ignoreDuplicates: true }).select('id');
    if (error) { out.skipped.push({ subject, why: error.message }); continue; }
    if (data && data.length) { out.added++; room--; } else out.skipped.push({ subject, why: 'already sent' });
  }
  return json(200, { ok: true, ...out, room });
};
