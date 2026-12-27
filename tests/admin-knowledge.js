// "What AVA knows" overview: grouped counts, missing tables flagged, drafts counted separately, password required.
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
let pass = 0, fail = 0;
const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${i && !c ? ' - ' + String(i).slice(0, 200) : ''}`); };
const bcrypt = require('bcryptjs');
const rows = { reference_knowledge: 10, knowledge_deep_dives: 49, knowledge_articles: 5, directory_listings: 300, agent_drafts: [
  { status: 'pending', subject: 'a', payload: {} }, { status: 'pending', subject: 'b', payload: { merged_into: 'x' } }, { status: 'approved', subject: 'c', payload: {} }, { status: 'pending', subject: '__key__', payload: {} }] };
const hash = bcrypt.hashSync('pw', 4);
const db = { from(t) {
  const f = []; const q = {
    select() { return q; }, eq: (c, v) => (f.push(['eq', c, v]), q), neq: (c, v) => (f.push(['neq', c, v]), q), is: (c, v) => (f.push(['is', c, v]), q), maybeSingle: async () => ({ data: t === 'admin_auth' ? { password_hash: hash } : null }),
    then: (res) => {
      const d = rows[t];
      if (d === undefined) return res({ count: null, error: { message: 'relation does not exist' } });
      if (typeof d === 'number') return res({ count: d, error: null });
      const n = d.filter((r) => f.every(([op, c, v]) => op === 'eq' ? r[c] === v : op === 'neq' ? r[c] !== v : (r.payload && r.payload.merged_into != null ? 1 : 0) === 0)).length;
      return res({ count: n, error: null });
    } };
  return q; } };
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => db } };
const K = require('../netlify/functions/admin-knowledge.js');
(async () => {
  const o = await K.overview(db);
  const g = (k) => o.groups.find((x) => x.key === k);
  ok('knowledge group totals its stores', g('knowledge').total === 64, g('knowledge').total);
  ok('a store that does not exist is flagged, not an error', g('knowledge').stores.find((s) => s.table === 'legal_review').missing === true);
  ok('drafts count only pending, real ones (no merged markers, no key row)', g('waiting').stores[0].count === 1, g('waiting').stores[0].count);
  ok('drafts are not in the "she knows" total', o.total_known === 64 + 300, o.total_known);
  ok('six groups in a fixed order', o.groups.map((x) => x.key).join() === 'knowledge,places,prices,travel,watch,waiting');
  const call = (h, qs) => K.handler({ httpMethod: 'GET', headers: h, queryStringParameters: qs });
  ok('no password, no numbers', (await call({}, { action: 'overview' })).statusCode === 401);
  const r = await call({ 'x-admin-secret': 'pw' }, { action: 'overview' });
  ok('with the password it returns the overview', r.statusCode === 200 && JSON.parse(r.body).groups.length === 6);
  ok('unknown action is refused', (await call({ 'x-admin-secret': 'pw' }, { action: 'x' })).statusCode === 400);
  // --- coverage check
  const data = {
    knowledge_articles: [{ topic: 'Bequia whaling', body: 'Bequia has a long whaling tradition. ' + 'word '.repeat(20), review_status: 'published' }, { topic: 'Draft', body: 'Mustique island', review_status: 'draft' }, { topic: 'Kingstown', body: 'Kingstown is the capital.', review_status: 'published' }],
    knowledge_deep_dives: [{ title: 'Bequia history', body: 'Bequia and Canouan and the Tobago Cays.' }],
    reference_knowledge: [{ title: 'Geography', summary: 'La Soufriere eruption and Kingstown.' }],
  };
  const cdb = { from(t) { const f = []; const q = { select() { return q; }, eq: (c, v) => (f.push([c, v]), q), range: async () => (data[t] ? { data: data[t].filter((r) => f.every(([c, v]) => r[c] === v)), error: null } : { data: null, error: { message: 'missing' } }) }; return q; } };
  const cv = await K.coverage(cdb);
  const item = (l) => cv.groups.flatMap((g) => g.items).find((i) => i.label === l);
  ok('only published articles are counted', cv.documents.articles === 2, JSON.stringify(cv.documents));
  ok('words are counted per store and in total', cv.words.articles === 6 + 20 + 4 && cv.words.total === cv.words.articles + cv.words.deep_dives + cv.words.reference, JSON.stringify(cv.words));
  ok('a subject mentioned in several documents is counted across them', item('Bequia').docs === 2 && item('Kingstown').docs === 2, JSON.stringify([item('Bequia'), item('Kingstown')]));
  ok('a draft article does not count towards coverage', item('Mustique').docs === 0 && item('Mustique').level === 'none');
  ok('levels: none, thin, ok', item('Mayreau').level === 'none' && item('Bequia').level === 'thin' && cv.none > 0 && cv.thin >= 1);
  const miss = await K.coverage({ from: () => ({ select() { return this; }, eq() { return this; }, range: async () => ({ data: null, error: { message: 'x' } }) }) });
  ok('missing tables give zero words, not a crash', miss.words.total === 0 && miss.checked > 40);
  const cr = await K.handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { action: 'coverage' } });
  ok('coverage also needs the password', cr.statusCode === 401);

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
