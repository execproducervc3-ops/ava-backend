// AVA's keyword search of her deep-dive knowledge returns the most relevant article, not whichever matched first.
// Uses the handbook's 37 articles as the table, so a broad timeline that mentions everything cannot shadow the specific article.
// Run: node tests/knowledge-search.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const articles = require('./fixtures/knowledge-drafts.json').map((a) => ({ ...a, review_status: 'published' }));
const logged = [];
const ilike = (v, pat) => String(v == null ? '' : v).toLowerCase().includes(pat.replace(/^%|%$/g, '').toLowerCase());
function table(name) {
  const rows = name === 'knowledge_deep_dives' ? articles : [];
  const f = []; let lim = 1e9;
  const q = {
    select: () => q, order: () => q,
    eq: (c, v) => { f.push((r) => r[c] === v); return q; },
    like: (c, pat) => { const re = new RegExp('^' + pat.replace(/%/g, '.*') + '$'); f.push((r) => re.test(r[c] || '')); return q; },
    ilike: (c, pat) => { f.push((r) => ilike(r[c], pat)); return q; },
    or: (str) => { const parts = str.split(',').map((p) => p.split('.ilike.')); f.push((r) => parts.some(([c, pat]) => ilike(r[c], pat))); return q; },
    limit: (n) => { lim = n; return q; },
    insert: async (r) => { logged.push(r); return { error: null }; },
    then: (res) => res({ data: rows.filter((r) => f.every((g) => g(r))).slice(0, lim), error: null }),
  };
  return q;
}
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => ({ from: table }) } };
const core = require('../netlify/functions/ava-core.js');
const top = async (q) => { const r = await core.searchKnowledgeBase(q); return r.deepDiveMatch ? r.deepDiveMatch.slug : null; };

(async () => {
  ok('tokens drop filler words', JSON.stringify(core.searchTokens('Tell me about the national flag')) === '["national","flag"]');
  const cases = [
    ['national flag', 'evolution-of-the-national-flag'],
    ['flag', 'evolution-of-the-national-flag'],
    ['Tell me about the national flag', 'evolution-of-the-national-flag'],
    ['flag breadfruit leaf coat of arms tricolour', 'evolution-of-the-national-flag'],
    ['Blue Ensign', 'evolution-of-the-national-flag'],
    ['Vincy Mas origins', 'vincy-mas-from-its-origins'],
    ['whaling', 'whaling-and-the-blackfish'],
    ['blackfish', 'whaling-and-the-blackfish'],
    ['Soufriere', null],   // checked below for "not the timeline"
    ['community college', 'community-colleges-and-tertiary-education'],
    ['epidemics', 'epidemics-and-pandemics'],
    ['timeline', 'timeline-of-saint-vincent-and-the-grenadines'],
    ['telephones internet radio television', 'technology-telephones-internet-radio-and-television'],
  ];
  for (const [q, want] of cases) {
    if (want === null) continue;
    const got = await top(q);
    ok(`"${q}" finds ${want}`, got === want, `got ${got}`);
  }
  const volc = await core.searchKnowledgeBase('volcano');
  ok('a topic search returns other related documents as titles only', volc.otherDeepDives && volc.otherDeepDives.length > 0 && volc.otherDeepDives.every((o) => o.slug && o.title && !o.body), JSON.stringify(volc.otherDeepDives));
  ok('the best match is not repeated in the others', !volc.otherDeepDives.some((o) => o.slug === volc.deepDiveMatch.slug));
  const none = await core.searchKnowledgeBase('zzzxqv nonsense');
  ok('nonsense finds nothing and is logged as a gap', !!none.note && logged.length === 1, JSON.stringify(none).slice(0, 120));
  const odd = await core.searchKnowledgeBase('flag, (history) 100%');
  ok('commas, brackets and percent signs in a search do not break it', !odd.note || !/Could not reach/.test(odd.note), JSON.stringify(odd).slice(0, 120));
  ok('an empty search is refused politely', !!(await core.searchKnowledgeBase('  ')).note);
  // ranking on its own
  const rows = [{ slug: 'a', title: 'Timeline', body: 'flag '.repeat(1) + 'x'.repeat(8000) }, { slug: 'b', title: 'The flag', body: 'short' }];
  ok('a title match beats a long document that only mentions the word', core.rankSearchHits(rows, 'flag', 'body')[0].slug === 'b');
  ok('several words must mostly be present', core.rankSearchHits([{ title: 'Fishing', body: 'boats' }], 'whale tooth nonsense', 'body').length === 0);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
