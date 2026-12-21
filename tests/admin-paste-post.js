// Source watch: "Paste an announcement" (action paste_post). Run: node tests/admin-paste-post.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
let pass = 0, fail = 0;
const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${!c && i ? ' — ' + i : ''}`); };
const bcrypt = require('bcryptjs'); const hash = bcrypt.hashSync('pw', 4);
const T = { admin_auth: [{ id: 1, password_hash: hash }], watched_sources: [], source_changes: [] };
let noOriginCol = false;
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => ({ from: (t) => ({
  select() { const f = []; const q = { eq(c, v) { f.push([c, v]); return q; }, maybeSingle: async () => ({ data: T[t].find(r => f.every(([c, v]) => r[c] === v)) || null, error: null }) }; return q; },
  async upsert(r, o) { if (!T[t].some(x => x.url === r.url)) T[t].push({ id: T[t].length + 1, ...r }); return { error: null }; },
  async insert(r) {
    if (t === 'source_changes') {
      if ('origin_url' in r && noOriginCol) return { error: { message: 'column "origin_url" of relation "source_changes" does not exist' } };
      if (T[t].some(x => x.source_id === r.source_id && x.new_hash === r.new_hash)) return { error: { code: '23505', message: 'dup' } };
    }
    T[t].push({ id: T[t].length + 1, ...r }); return { error: null };
  },
}) }) } };
const text = 'Nine Mornings 2026, 16-24 December. A pre-dawn celebration on the nine mornings before Christmas with steelpan, string bands and games in Kingstown and nearby communities.\nCaravan booked through Revvel Exp. Stops: Richland Park, Barrouallie and Stubbs.';
global.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: JSON.stringify({ relevant: true, summary: 'Nine Mornings runs 16-24 December.', facts: [{ fact: 'It runs 16-24 December', quote: 'Nine Mornings 2026, 16-24 December' }, { fact: 'Made up', quote: 'free helicopter rides for all' }], relevant_to: ['events_festivals'] }) }] }), text: async () => '' });
process.env.ANTHROPIC_API_KEY = 'k';
const h = require('../netlify/functions/admin-sources.js').handler;
const call = (body) => h({ httpMethod: 'POST', headers: { 'x-admin-secret': 'pw' }, queryStringParameters: { action: 'paste_post' }, body: JSON.stringify(body) });
(async () => {
  let r = await call({ text: 'short' }); ok('too short is refused', r.statusCode === 400);
  r = await call({ text, url: 'javascript:alert(1)' }); ok('a bad link is refused', r.statusCode === 400);
  r = await call({ text, name: 'Nine Mornings (discoversvg.com)', url: 'https://ninemornings.discoversvg.com' });
  const c = T.source_changes[0], s = T.watched_sources[0];
  ok('saved and answered ok', r.statusCode === 200 && JSON.parse(r.body).ok === true, r.body);
  ok('a manual source that is never fetched', s && s.url === 'manual:nine-mornings-discoversvg-com' && s.active === false);
  ok('change is pending, text kind, with the link', c && c.kind === 'text' && c.origin_url === 'https://ninemornings.discoversvg.com' && c.status === undefined);
  ok('only facts quoted from the text are kept', c.facts.length === 1 && c.facts[0].fact.includes('16-24'), JSON.stringify(c.facts));
  r = await call({ text, name: 'Nine Mornings (discoversvg.com)' }); ok('the same text twice gives a clear 409', r.statusCode === 409);
  noOriginCol = true; T.source_changes.length = 0;
  r = await call({ text, name: 'Nine Mornings (discoversvg.com)', url: 'https://ninemornings.discoversvg.com' });
  ok('works even before the origin_url column exists', r.statusCode === 200 && T.source_changes.length === 1 && !('origin_url' in T.source_changes[0]), r.body);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
