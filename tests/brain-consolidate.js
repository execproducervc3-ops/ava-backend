// Local AVA's finds from one batch are folded into one fuller draft per topic; one wrong find can be taken out.
// Run: node tests/brain-consolidate.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.ANTHROPIC_API_KEY ||= 'k';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + String(info).slice(0, 200) : ''}`); };

// ---- a small in-memory database that understands the calls the code makes
const tables = { agent_drafts: [], admin_auth: [], unanswered_queries: [] };
let seq = 1;
const T = (n) => tables[n] || (tables[n] = []);
const col = (r, c) => c === 'payload->>merged_into' ? (r.payload && r.payload.merged_into != null ? String(r.payload.merged_into) : null) : r[c];
function builder(name) {
  const f = []; let lim = 1e9, ord = null, mode = 'select', patch = null, range = null, head = false, wantCount = false;
  const match = (r) => f.every(([op, c, v]) => op === 'eq' ? r[c] === v : op === 'neq' ? r[c] !== v : op === 'is' ? (col(r, c) == null) === (v === null) : op === 'in' ? v.includes(r[c]) : true);
  const run = () => {
    if (mode === 'update') { T(name).filter(match).forEach((r) => Object.assign(r, patch)); return { data: null, error: null }; }
    let d = T(name).filter(match);
    if (ord) d = d.slice().sort((a, b) => (a[ord.c] > b[ord.c] ? 1 : a[ord.c] < b[ord.c] ? -1 : 0) * (ord.asc ? 1 : -1));
    const n = d.length;
    if (range) d = d.slice(range[0], range[1] + 1);
    return { data: head ? null : d.slice(0, lim), count: wantCount ? n : null, error: null };
  };
  const q = {
    select(c, o) { if (o && o.head) head = true; if (o && o.count) wantCount = true; return q; }, order(c, o) { ord = { c, asc: !o || o.ascending !== false }; return q; }, limit(n) { lim = n; return q; }, range(a, b) { range = [a, b]; return q; },
    eq: (c, v) => (f.push(['eq', c, v]), q), neq: (c, v) => (f.push(['neq', c, v]), q), is: (c, v) => (f.push(['is', c, v]), q), in: (c, v) => (f.push(['in', c, v]), q),
    gte: () => q, not: () => q, ilike: () => q, or: () => q,
    update(p) { mode = 'update'; patch = p; return q; },
    maybeSingle: async () => ({ data: run().data[0] || null, error: null }),
    upsert(r, o = {}) {
      const added = [];
      [].concat(r).forEach((x) => { const i = o.onConflict ? T(name).findIndex((y) => o.onConflict.split(',').every((k) => y[k] === x[k])) : T(name).findIndex((y) => y.agent === x.agent && y.subject === x.subject);
        if (i >= 0) { if (!o.ignoreDuplicates) Object.assign(T(name)[i], x); } else { const row = Object.assign({ id: seq++, created_at: new Date(Date.now() + seq).toISOString() }, x); T(name).push(row); added.push({ id: row.id }); } });
      const res = { error: null, data: added };
      return { select: async () => res, then: (fn) => fn(res) };
    },
    then: (res, rej) => Promise.resolve(run()).then(res, rej),
  };
  return q;
}
const db = { from: builder };
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => db } };

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const C = require('../netlify/functions/brain-consolidate.js');

// the model, as a script: it groups by whatever the test says
let modelReply = null, modelCalls = 0; const triggered = [];
process.env.URL = 'https://example.test'; process.env.ADMIN_SECRET = 'adm';
global.fetch = async (url) => { if (/\.netlify\/functions\//.test(String(url))) { triggered.push(String(url).split('/').pop()); return { status: 202, ok: true }; } modelCalls++; if (modelReply === 'fail') return { ok: false }; return { ok: true, json: async () => ({ content: [{ text: modelReply }] }) }; };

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
  tables.agent_drafts.push({ id: seq++, agent: 'local_ava', subject: '__key__', payload: { hash: crypto.createHash('sha256').update(key).digest('hex') }, status: 'rejected', created_at: '2020-01-01' });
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
  const rows = tables.agent_drafts.filter(x => x.agent === 'local_ava' && x.subject !== '__key__' && !(x.payload && x.payload.merged_into));
  ok('4 finds became 3 drafts, not 4', rows.length === 3 && r.added === 3 && r.merged === 2, JSON.stringify({ n: rows.length, r }));
  const merged = rows.find(x => x.payload.items);
  ok('the merged draft holds both finds with their quotes and sources', merged && merged.payload.items.length === 2 && merged.payload.items.every(i => i.quote && i.source) && merged.payload.sources.length === 2);
  ok('merged draft is a news_fact the existing approve path understands', merged.payload.type === 'news_fact' && merged.payload.category === 'vincy_mas' && merged.payload.fact.includes('2023') && merged.payload.one_source === false);
  ok('the merged subject carries the topic and the day', /^Road March winners · \d{4}-\d\d-\d\d$/.test(merged.subject), merged.subject);
  ok('a find with no partner is exactly what it was before', rows.some(x => x.subject === 'Carnival dates' && !x.payload.items && x.payload.quote && x.payload.one_source === true));
  ok('each find folded in keeps a record under its own name', ['Road March 2023', 'Road March 2022'].every(sj => tables.agent_drafts.some(x => x.subject === sj && x.status === 'rejected' && x.payload.merged_into === merged.subject)));
  const calls0 = modelCalls;
  r = JSON.parse((await send(facts)).body);
  ok('the same batch sent again adds nothing: every find is recognised as already sent', r.added === 0 && r.skipped.length === 4 && r.skipped.every(x => /already sent/.test(x.why)) && modelCalls === calls0, JSON.stringify(r));
  modelReply = JSON.stringify({ groups: [{ topic: 'Road March winners', ids: [0, 1], paragraph: 'The Road March was won in 2021 by a soca artist and in 2020 by a different artist whose song the whole island sang along to.' }] });
  r = JSON.parse((await send([f('vincy_mas', 'Road March 2021', 'The 2021 Road March was won by a soca artist from Kingstown.', 11), f('vincy_mas', 'Road March 2020', 'The 2020 Road March was won by an artist whose song everyone sang.', 12)])).body);
  ok('a second batch on the same topic the same day is kept as its own numbered draft', r.added === 1 && tables.agent_drafts.some(x => /\(2\)$/.test(x.subject)), JSON.stringify(r));
  tables.agent_drafts = tables.agent_drafts.filter(x => x.subject === '__key__');

  modelReply = 'fail';
  r = JSON.parse((await send([f('economy', 'Bank A', 'A bank opened a new branch in Kingstown this year after a long wait.', 5), f('economy', 'Bank B', 'A second bank moved its head office to a new building in Kingstown.', 6)])).body);
  const plain = tables.agent_drafts.find(x => x.payload && x.payload.category === 'economy' && x.payload.items);
  ok('if the model is down the two economy finds are still one draft, facts joined as written', plain && plain.payload.fact.includes('A bank opened') && plain.payload.fact.includes('A second bank'), JSON.stringify(r));

  r = JSON.parse((await send([f('vincy_mas', 'Copy', quote, 7, quote), f('vincy_mas', 'Politics', 'The election campaign of a party leader started with a big rally.', 8)])).body);
  ok('copied and sensitive finds are still turned away', r.added === 0 && r.skipped.length === 2, JSON.stringify(r));
  ok('a wrong key is refused', (await B.handler({ httpMethod: 'POST', headers: { 'x-brain-key': 'z'.repeat(30) }, body: '{}' })).statusCode === 401);

  // --- the drafts already waiting
  tables.agent_drafts = tables.agent_drafts.filter(x => x.subject === '__key__');
  const M = require('../netlify/functions/brain-merge-pending.js');
  tables.admin_auth.push({ id: 1, password_hash: await bcrypt.hash('pw', 4) });
  const A = require('../netlify/functions/admin-agent.js');
  const adm = (method, action, qs = {}, body = {}) => A.handler({ httpMethod: method, headers: { 'x-admin-secret': 'pw' }, queryStringParameters: Object.assign({ action }, qs), body: JSON.stringify(body) });
  const pend = (subject, category, fact, n, extra = {}) => { const row = { id: seq++, agent: 'local_ava', kind: 'finding', subject, status: 'pending', created_at: new Date(2026, 11, 20, 8, n).toISOString(), payload: Object.assign({ type: 'news_fact', origin: 'local_ava', category, fact, subject, quote: `Page text ${n}: ${subject} in some detail so it is long enough.`, sources: ['https://s.example/' + n], article_title: 'Article ' + n, one_source: true, model: 'qwen' }, extra) }; tables.agent_drafts.push(row); return row; };
  const a = pend('Road March 2019', 'vincy_mas', 'The 2019 Road March was won by a soca artist with a song about the island.', 1);
  const b = pend('Road March 2018', 'vincy_mas', 'The 2018 Road March was won by a band song that every band played.', 2);
  const c = pend('Carnival dates', 'vincy_mas', 'Vincy Mas is held in late June and early July every year.', 3);
  const d4 = pend('Road March 2017', 'vincy_mas', 'The 2017 Road March went to a calypso.', 4, { items: [{ fact: 'The 2017 Road March went to a calypso.', quote: 'q17 text of the page that says so', source: 'https://s.example/40', title: 'A40' }, { fact: 'It was played at every fete that year.', quote: 'q17b text of the page that says so', source: 'https://s.example/41', title: 'A41' }], sources: ['https://s.example/40', 'https://s.example/41'], one_source: false });
  const e5 = pend('La Soufriere', 'geography', 'La Soufriere is an active volcano in the north of St Vincent.', 5);
  const askRM = async (sys, user) => { const ids = JSON.parse(user.slice(user.indexOf('['))).filter(x => /Road March/.test(x.fact)).map(x => x.id); return JSON.stringify({ groups: ids.length > 1 ? [{ topic: 'Road March winners', ids, paragraph: 'The Road March was won by a soca artist in 2019, by a band song in 2018 and by a calypso in 2017, and each one was played at nearly every fete on the island.' }] : [] }); };
  let s = await M.mergePending({ db, ask: askRM, check: B.paragraphOk, now: Date.parse('2026-12-26T20:00:00Z') });
  ok('three pending Road March drafts (one already merged) become one', s.merged_drafts === 1 && s.folded_in === 3 && s.pending_before === 5 && s.pending_after === 3, JSON.stringify(s));
  const nm = tables.agent_drafts.find(x => x.status === 'pending' && x.payload.items && /Road March winners/.test(x.subject));
  ok('the new draft holds all four finds, with their quotes and sources', nm && nm.payload.items.length === 4 && nm.payload.sources.length === 4 && nm.payload.items.every(i => i.quote && i.source) && nm.payload.one_source === false);
  ok('the drafts folded in leave the pending list but are kept as records', [a, b, d4].every(x => x.status === 'rejected' && x.payload.merged_into === nm.subject));
  ok('drafts with no partner are untouched', c.status === 'pending' && e5.status === 'pending' && !c.payload.merged_into);
  let lr = JSON.parse((await adm('GET', 'list', { status: 'rejected' })).body);
  ok('the folded-in drafts do not clutter the Rejected list', !lr.drafts.some(x => x.payload && x.payload.merged_into), JSON.stringify(lr.drafts && lr.drafts.length));
  lr = JSON.parse((await adm('GET', 'list', { status: 'pending' })).body);
  ok('the pending list shows the merged draft and the two singles', lr.drafts.length === 3, JSON.stringify(lr.drafts && lr.drafts.length));
  const n0 = tables.agent_drafts.length;
  s = await M.mergePending({ db, ask: askRM, check: B.paragraphOk, now: Date.parse('2026-12-26T21:00:00Z') });
  ok('running it again changes nothing', s.merged_drafts === 0 && s.folded_in === 0 && tables.agent_drafts.length === n0, JSON.stringify(s));
  const x1 = pend('Road March 2016', 'vincy_mas', 'The 2016 Road March was won by a soca song that nobody forgot.', 6);
  s = await M.mergePending({ db, ask: askRM, check: B.paragraphOk, now: Date.parse('2026-12-26T22:00:00Z') });
  ok('a new find on the same topic joins the existing merged draft, which is replaced', s.merged_drafts === 1 && nm.status === 'rejected' && x1.status === 'rejected' && tables.agent_drafts.some(x => x.status === 'pending' && x.payload.items && x.payload.items.length === 5), JSON.stringify(s));
  pend('Road March 2015', 'vincy_mas', 'The 2015 Road March was won by a soca song.', 7);
  const pendingN = tables.agent_drafts.filter(x => x.status === 'pending').length;
  s = await M.mergePending({ db, ask: async () => null, check: B.paragraphOk, now: Date.parse('2026-12-26T23:00:00Z') });
  ok('with no usable model answer nothing is merged and the drafts stay as they are', s.merged_drafts === 0 && tables.agent_drafts.filter(x => x.status === 'pending').length === pendingN && s.errors.length > 0, JSON.stringify(s));
  const rr = JSON.parse((await adm('POST', 'run', {}, { agent: 'merge_finds' })).body);
  ok('"Merge similar finds" starts the background job', rr.ok && triggered.includes('agent-consolidate-background') && /Merging started/.test(rr.message), JSON.stringify(rr));

  // --- taking one find out of a merged draft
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
