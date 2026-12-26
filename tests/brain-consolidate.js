// Local AVA's finds from one batch are folded into one fuller draft per topic; one wrong find can be taken out.
// Run: node tests/brain-consolidate.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.ANTHROPIC_API_KEY ||= 'k';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + String(info).slice(0, 200) : ''}`); };

// ---- a tiny in-memory database (agent_drafts, admin_auth, unanswered_queries)
const tables = { agent_drafts: [], admin_auth: [], unanswered_queries: [] };
let seq = 1;
const db = { from(name) {
  const T = tables[name] || (tables[name] = []);
  const sel = () => { const f = []; let lim = 1e9; const q = {
    eq(c, v) { f.push([c, v]); return q; }, neq(c, v) { f.push([c, v, 'neq']); return q; }, gte() { return q; }, limit(n) { lim = n; return q; },
    order() { return q; }, not() { return q; }, select() { return q; },
    maybeSingle: async () => ({ data: T.filter(r => f.every(([c, v, k]) => k ? r[c] !== v : r[c] === v))[0] || null, error: null }),
    then: (res) => res({ data: T.filter(r => f.every(([c, v, k]) => k ? r[c] !== v : r[c] === v)).slice(0, lim), count: T.length, error: null }),
  }; return q; };
  return {
    select(cols, o) { const q = sel(); if (o && o.head) { const f = q.then; q.then = (res) => res({ count: T.filter(r => r.agent === 'local_ava' && r.subject !== '__key__').length, error: null }); } return q; },
    upsert(rows, o = {}) {
      const rr = [].concat(rows); const added = [];
      for (const r of rr) { const i = T.findIndex(x => x.agent === r.agent && x.subject === r.subject);
        if (i >= 0) { if (!o.ignoreDuplicates) Object.assign(T[i], r); } else { const row = { id: seq++, created_at: new Date().toISOString(), ...r }; T.push(row); added.push({ id: row.id }); } }
      const res = { error: null, data: added };
      return { select: async () => res, then: (f) => f(res) };
    },
    update(patch) { return { eq: async (c, v) => { T.filter(r => r[c] === v).forEach(r => Object.assign(r, patch)); return { error: null }; }, ilike: async () => ({ error: null }) }; },
  };
} };
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => db } };

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const C = require('../netlify/functions/brain-consolidate.js');

// the model, as a script: it groups by whatever the test says
let modelReply = null, modelCalls = 0;
global.fetch = async () => { modelCalls++; if (modelReply === 'fail') return { ok: false }; return { ok: true, json: async () => ({ content: [{ text: modelReply }] }) }; };

(async () => {
  const it = (category, subject, fact) => ({ category, subject, fact, quote: 'q'.repeat(40), url: 'https://example.org/' + subject.replace(/\W/g, ''), title: subject, model: 'qwen' });
  const items = [
    it('vincy_mas', 'Road March 2023', 'Road March in 2023 was won by a Vincentian band leader with a soca tune.'),
    it('vincy_mas', 'Carnival dates', 'Vincy Mas is held in late June and early July each year.'),
    it('vincy_mas', 'Road March 2022', 'The 2022 Road March went to a song that was played by nearly every band on the road.'),
    it('geography', 'Mt Soufriere', 'La Soufriere is an active volcano in the north of St Vincent.'),
  ];

  // --- the pure merge
  const ask = async () => JSON.stringify({ groups: [{ topic: 'Road March winners', ids: [0, 2], paragraph: 'The Road March was won in 2023 by a Vincentian band leader with a soca tune, and in 2022 by a song played by nearly every band on the road.' }] });
  let g = await C.consolidate(items, ask);
  ok('two Road March finds become one group', g.some(x => x.topic === 'Road March winners' && x.items.length === 2));
  ok('the find with no partner in its category stays on its own', g.filter(x => x.items.length === 1).length === 3 - 1 + 0 || g.filter(x => x.items.length === 1).length === 2);
  ok('a different category is never merged in', g.find(x => x.category === 'geography').items.length === 1);
  ok('nothing is lost or repeated', g.reduce((n, x) => n + x.items.length, 0) === items.length);

  g = await C.consolidate(items, null);
  const mas = g.find(x => x.category === 'vincy_mas');
  ok('with no model, a category still becomes one draft, facts as written', mas.items.length === 3 && mas.paragraph.includes('Vincy Mas is held') && mas.plain === true);

  g = await C.consolidate(items, async () => 'not json at all');
  ok('a garbled model answer falls back to the joined facts', g.find(x => x.category === 'vincy_mas').items.length === 3);

  g = await C.consolidate(items, async () => JSON.stringify({ groups: [{ topic: 'x', ids: [0, 1], paragraph: 'too short' }, { topic: 'Same twice', ids: [0, 2, 99, 'a'], paragraph: 'The Road March was won in 2023 by a band leader with a soca tune, and in 2022 a song was played by nearly every band.' }] }));
  ok('a too-short paragraph is dropped and bad ids are ignored', g.some(x => x.topic === 'Same twice' && x.items.length === 2) && !g.some(x => x.topic === 'x'));
  g = await C.consolidate(items, ask, () => false);
  ok('a paragraph that fails the safety check is not used', g.every(x => x.items.length === 1));

  // --- the batch endpoint
  const key = 'k'.repeat(30);
  tables.agent_drafts.push({ id: seq++, agent: 'local_ava', subject: '__key__', payload: { hash: crypto.createHash('sha256').update(key).digest('hex') }, status: 'rejected' });
  const B = require('../netlify/functions/brain-drafts.js');
  const quote = 'The page says the Road March was won in 2023 by a band leader and in 2022 by a widely played song, held in late June each year.';
  const send = (facts, extra = {}) => B.handler({ httpMethod: 'POST', headers: { 'x-brain-key': key }, body: JSON.stringify({ drafts: facts, ...extra }) });
  const f = (category, subject, fact, n, q) => ({ category, subject, fact, quote: q || `Page text number ${n}: ${subject} is described in detail here so the quote is long enough to count.`, source_url: 'https://news.example/' + n, source_title: 'Article ' + n, model: 'qwen' });
  modelReply = JSON.stringify({ groups: [{ topic: 'Road March winners', ids: [0, 2], paragraph: 'The Road March was won in 2023 by a Vincentian band leader with a soca tune, and in 2022 by a song that nearly every band played on the road.' }] });
  const facts = [
    f('vincy_mas', 'Road March 2023', 'In 2023 a Vincentian band leader won the Road March with a soca tune.', 1),
    f('vincy_mas', 'Carnival dates', 'Vincy Mas is held in late June and early July every year.', 2),
    f('vincy_mas', 'Road March 2022', 'In 2022 the Road March went to a song that nearly every band played.', 3),
    f('geography', 'La Soufriere', 'La Soufriere is an active volcano at the north end of St Vincent island.', 4),
  ];
  let r = JSON.parse((await send(facts)).body);
  ok('batch accepted', r.ok === true, JSON.stringify(r));
  const rows = tables.agent_drafts.filter(x => x.agent === 'local_ava' && x.subject !== '__key__');
  ok('4 finds became 3 drafts, not 4', rows.length === 3 && r.added === 3 && r.merged === 2, JSON.stringify({ n: rows.length, r }));
  const merged = rows.find(x => x.payload.items);
  ok('the merged draft holds both finds with their quotes and sources', merged && merged.payload.items.length === 2 && merged.payload.items.every(i => i.quote && i.source) && merged.payload.sources.length === 2);
  ok('merged draft is a news_fact the existing approve path understands', merged.payload.type === 'news_fact' && merged.payload.category === 'vincy_mas' && merged.payload.fact.includes('2023') && merged.payload.one_source === false);
  ok('the merged subject carries the topic and the day', /^Road March winners · \d{4}-\d\d-\d\d$/.test(merged.subject), merged.subject);
  ok('a find with no partner is exactly what it was before', rows.some(x => x.subject === 'Carnival dates' && !x.payload.items && x.payload.quote && x.payload.one_source === true));
  const before = modelCalls;
  r = JSON.parse((await send(facts)).body);
  ok('sending the same batch again adds nothing new for the single finds', r.added <= 1, JSON.stringify(r));
  ok('and a repeat of the merged topic on the same day is kept as its own numbered draft, not lost', tables.agent_drafts.some(x => /\(2\)$/.test(x.subject)));
  tables.agent_drafts = tables.agent_drafts.filter(x => x.subject === '__key__' || x.subject === merged.subject || x.subject === 'Carnival dates');

  modelReply = 'fail';
  r = JSON.parse((await send([f('economy', 'Bank A', 'A bank opened a new branch in Kingstown this year after a long wait.', 5), f('economy', 'Bank B', 'A second bank moved its head office to a new building in Kingstown.', 6)])).body);
  const plain = tables.agent_drafts.find(x => x.payload && x.payload.category === 'economy' && x.payload.items);
  ok('if the model is down the two economy finds are still one draft, facts joined as written', plain && plain.payload.fact.includes('A bank opened') && plain.payload.fact.includes('A second bank'), JSON.stringify(r));

  r = JSON.parse((await send([f('vincy_mas', 'Copy', quote, 7, quote), f('vincy_mas', 'Politics', 'The election campaign of a party leader started with a big rally.', 8)])).body);
  ok('copied and sensitive finds are still turned away', r.added === 0 && r.skipped.length === 2, JSON.stringify(r));
  ok('a wrong key is refused', (await B.handler({ httpMethod: 'POST', headers: { 'x-brain-key': 'z'.repeat(30) }, body: '{}' })).statusCode === 401);

  // --- taking one find out of a merged draft
  tables.admin_auth.push({ id: 1, password_hash: await bcrypt.hash('pw', 4) });
  const A = require('../netlify/functions/admin-agent.js');
  const drop = (id, index) => A.handler({ httpMethod: 'POST', headers: { 'x-admin-secret': 'pw' }, queryStringParameters: { action: 'drop_item' }, body: JSON.stringify({ id, index }) });
  const three = { id: seq++, agent: 'local_ava', kind: 'finding', subject: 'Three finds', status: 'pending', payload: { type: 'news_fact', origin: 'local_ava', category: 'vincy_mas', fact: 'old paragraph', subject: 'Three finds', sources: ['https://a/1', 'https://a/2', 'https://a/3'], one_source: false,
    items: [1, 2, 3].map(n => ({ fact: `Find number ${n} says something checkable about the festival in year ${2020 + n}.`, quote: 'quote '.repeat(8), source: 'https://a/' + n, title: 'T' + n })) } };
  tables.agent_drafts.push(three);
  modelReply = JSON.stringify({ groups: [{ topic: 'Festival', ids: [0, 1], paragraph: 'Find number 1 says something checkable about the festival in year 2021, and find number 3 does so for 2023, nothing else is claimed here at all.' }] });
  let d = JSON.parse((await drop(three.id, 1)).body);
  ok('removing one of three leaves two, and the text is written again from them', d.ok && d.remaining === 2 && three.payload.items.length === 2 && !three.payload.items.some(i => i.source === 'https://a/2'), JSON.stringify(d));
  ok('the wrong find is gone from the sources too', three.payload.sources.length === 2 && !three.payload.sources.includes('https://a/2'));
  ok('the new paragraph does not mention the removed find', !/year 2022/.test(three.payload.fact), three.payload.fact);
  modelReply = 'fail';
  d = JSON.parse((await drop(three.id, 0)).body);
  ok('removing down to one turns it back into a plain single draft', d.remaining === 1 && !three.payload.items && three.payload.fact.includes('year 2023') && three.payload.quote && three.payload.one_source === true, JSON.stringify(three.payload).slice(0, 200));
  d = JSON.parse((await drop(three.id, 0)).body);
  ok('a draft with no find to remove says so', d.error);
  const lone = { id: seq++, agent: 'local_ava', kind: 'finding', subject: 'Lone', status: 'pending', payload: { type: 'news_fact', category: 'vincy_mas', fact: 'x', sources: ['https://b'], items: [{ fact: 'only', quote: 'q', source: 'https://b', title: 't' }] } };
  tables.agent_drafts.push(lone);
  d = JSON.parse((await drop(lone.id, 0)).body);
  ok('removing the last find rejects the whole draft', d.remaining === 0 && lone.status === 'rejected');
  ok('no password, no removal', (await A.handler({ httpMethod: 'POST', headers: {}, queryStringParameters: { action: 'drop_item' }, body: '{}' })).statusCode === 401);

  // --- publishing a merged draft lists all its sources
  const NF = require('../netlify/functions/news-facts.js');
  ok('news-facts still exports publishNewsFact', typeof NF.publishNewsFact === 'function');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
