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
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
