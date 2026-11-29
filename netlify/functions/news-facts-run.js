// Scheduled (every 6 hours): checks the newest LOCAL news articles for lasting facts and leaves
// drafts for the review page (see news-facts.js). Separate from ingest-news so that job's time
// budget is untouched. Remembers what it has checked in a hidden agent_drafts row ("__news_cursor__").
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const { spotFact, addNewsFact } = require('./news-facts.js');
const { REGIONAL_TAGS } = require('./news-sources');

const CURSOR = '__news_cursor__', PER_RUN = 10, BUDGET_MS = 22000;

exports.handler = async () => {
  const t0 = Date.now();
  const { data: cur } = await supabase.from('agent_drafts').select('payload').eq('agent', 'gap_research').eq('subject', CURSOR).maybeSingle();
  const seen = new Set((cur && cur.payload && cur.payload.checked) || []);
  const since = new Date(Date.now() - 3 * 24 * 3600e3).toISOString();      // only recent news: older facts are history, not updates
  const { data: rows, error } = await supabase.from('knowledge_articles')
    .select('topic, body, source, source_url, published_at')
    .gte('published_at', since)
    .or(`source.is.null,source.not.in.(${REGIONAL_TAGS.join(',')})`)
    .order('published_at', { ascending: true }).limit(80);
  if(error) return { statusCode: 500, body: error.message };
  const todo = (rows || []).filter(r => r.source_url && !seen.has(r.source_url)).slice(0, PER_RUN);
  let checked = 0, drafted = 0;
  for(const a of todo){
    if(Date.now() - t0 > BUDGET_MS) break;
    const found = await spotFact(a.topic, a.body, a.source_url);
    if(found && await addNewsFact(found, { url: a.source_url, title: a.topic, published_at: a.published_at })) drafted++;
    seen.add(a.source_url); checked++;
  }
  const checkedList = [...seen].slice(-400);
  await supabase.from('agent_drafts').upsert({ agent: 'gap_research', kind: 'finding', subject: CURSOR, status: 'rejected', payload: { checked: checkedList } },
    { onConflict: 'agent,subject' });
  return { statusCode: 200, body: JSON.stringify({ checked, drafted, waiting: todo.length - checked }) };
};
