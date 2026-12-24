// Importing handbook articles as pending drafts, and approving them into AVA's deep-dive table.
// Needs the admin password; bad drafts are refused; re-importing never duplicates or revives a decided draft;
// approval publishes one article with the reviewer's edits and refuses a slug AVA already has.
// Run: node tests/admin-import-deep-dives.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const bcrypt = require('bcryptjs');
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const hash = bcrypt.hashSync('secret-pw', 4);
const tables = { agent_drafts: [], knowledge_deep_dives: [] };
let nextId = 1;
function from(name) {
  if (name === 'admin_auth') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { password_hash: hash } }) }) }) };
  const rows = tables[name];
  return {
    select: () => {
      const f = [];
      const q = { eq: (c, v) => { f.push((r) => r[c] === v); return q; }, not: () => q, order: () => q, limit: () => q,
        maybeSingle: async () => ({ data: rows.find((r) => f.every((g) => g(r))) || null, error: null }),
        then: (res) => res({ data: rows.filter((r) => f.every((g) => g(r))), error: null }) };
      return q;
    },
    insert: async (r) => { if (name === 'agent_drafts' && !['gap_research', 'data_quality', 'local_ava'].includes(r.agent)) return { error: { message: 'violates check constraint "agent_drafts_agent_check"' } }; rows.push({ id: nextId++, created_at: 'now', ...r }); return { error: null }; },
    update: (patch) => { const f = []; const q = { eq: (c, v) => { f.push((r) => r[c] === v); return q; },
      then: (res) => { rows.filter((r) => f.every((g) => g(r))).forEach((r) => Object.assign(r, patch)); return res({ error: null }); } }; return q; },
  };
}
const p = require.resolve('@supabase/supabase-js');
require.cache[p] = { id: p, filename: p, loaded: true, exports: { createClient: () => ({ from }) } };
const { handler } = require('../netlify/functions/admin-agent.js');
const call = async (action, method, body, pw = 'secret-pw') => {
  const r = await handler({ httpMethod: method, queryStringParameters: { action }, headers: pw ? { 'x-admin-secret': pw } : {}, body: JSON.stringify(body || {}) });
  return { status: r.statusCode, ...JSON.parse(r.body || '{}') };
};
const text = (n) => ('Saint Vincent and the Grenadines has a long story that students should know. ').repeat(n);
const art = (slug, extra = {}) => ({ category: 'history', slug, title: `Title of ${slug}`, body: text(4), source_url: null, review_note: 'Check the date.', ...extra });

(async () => {
  ok('no password is refused', (await call('import_deep_dives', 'POST', { drafts: [art('a')] }, '')).status === 401);
  ok('an empty file is refused', (await call('import_deep_dives', 'POST', { drafts: [] })).status === 400);

  let r = await call('import_deep_dives', 'POST', { drafts: [
    art('good-one'), art('good-two', { category: 'vincy_mas' }),
    art('bad-cat', { category: 'sports' }), art('Bad Slug!'), art('too-short', { body: 'short' }),
    art('has-link', { body: text(4) + ' See https://example.com' }),
  ] });
  ok('two good drafts are added, four bad ones skipped', r.status === 200 && r.added === 2 && r.skipped.length === 4, JSON.stringify(r));
  ok('drafts are pending findings of type deep_dive', tables.agent_drafts.length === 2 && tables.agent_drafts.every((d) => d.status === 'pending' && d.kind === 'finding' && d.payload.type === 'deep_dive' && d.agent === 'gap_research'));
  ok('nothing is published by importing', tables.knowledge_deep_dives.length === 0);

  r = await call('import_deep_dives', 'POST', { drafts: [art('good-one', { title: 'Better title' })] });
  ok('re-importing a pending draft refreshes it, no duplicate', r.updated === 1 && r.added === 0 && tables.agent_drafts.length === 2 && tables.agent_drafts[0].payload.title === 'Better title', JSON.stringify(r));

  const d1 = tables.agent_drafts[0];
  r = await call('approve', 'POST', { id: d1.id, title: 'Edited by Rohan', category: 'culture', body: text(5) });
  ok('approve publishes one article', r.status === 200 && r.published === 1 && tables.knowledge_deep_dives.length === 1, JSON.stringify(r));
  const live = tables.knowledge_deep_dives[0];
  ok('it carries the reviewer edits, is published and has no source link', live.title === 'Edited by Rohan' && live.category === 'culture' && live.review_status === 'published' && live.source_url === null && live.slug === 'good-one' && live.body.length > 300);
  ok('the draft is marked approved', d1.status === 'approved');
  r = await call('approve', 'POST', { id: d1.id });
  ok('approving twice is refused', r.status === 409);

  r = await call('import_deep_dives', 'POST', { drafts: [art('good-one')] });
  ok('an approved article is never re-added', r.added === 0 && r.skipped.length === 1 && /already/.test(r.skipped[0].why), JSON.stringify(r));

  const d2 = tables.agent_drafts[1];
  tables.knowledge_deep_dives.push({ slug: 'good-two' });
  r = await call('approve', 'POST', { id: d2.id });
  ok('a slug AVA already has is refused with 409', r.status === 409 && d2.status === 'pending', JSON.stringify(r));
  tables.knowledge_deep_dives.pop();
  r = await call('approve', 'POST', { id: d2.id, body: 'too short' });
  ok('an edit that makes the text too short is refused', r.status === 400 && d2.status === 'pending', JSON.stringify(r));
  r = await call('reject', 'POST', { id: d2.id });
  ok('reject leaves nothing published', r.status === 200 && d2.status === 'rejected' && tables.knowledge_deep_dives.length === 1);
  r = await call('import_deep_dives', 'POST', { drafts: [art('good-two')] });
  ok('a rejected draft is not revived', r.added === 0 && /rejected/.test(r.skipped[0].why), JSON.stringify(r));

  // replacing an article that is already published (opt-in only)
  tables.agent_drafts.length = 0; tables.knowledge_deep_dives.length = 0;
  tables.knowledge_deep_dives.push({ slug: 'flag', category: 'history', title: 'Old', body: 'old body', review_status: 'published' });
  r = await call('import_deep_dives', 'POST', { drafts: [art('flag', { title: 'New flag' })] });
  ok('a published article is left alone by default', r.replaced === 0 && tables.knowledge_deep_dives[0].body === 'old body' && /already in/.test(r.skipped[0].why), JSON.stringify(r));
  r = await call('import_deep_dives', 'POST', { drafts: [art('flag', { title: 'New flag' })], replace_published: true });
  ok('with the box ticked its text is replaced', r.replaced === 1 && tables.knowledge_deep_dives[0].title === 'New flag' && tables.knowledge_deep_dives[0].body.length > 200 && tables.agent_drafts.length === 0, JSON.stringify(r));
  r = await call('import_deep_dives', 'POST', { drafts: [art('brand-new')], replace_published: true });
  ok('with the box ticked a new article still arrives as a draft', r.added === 1 && r.replaced === 0, JSON.stringify(r));
  r = await call('import_deep_dives', 'POST', { drafts: [{ ...art('flag'), body: 'too short' }], replace_published: true });
  ok('a bad replacement is refused and the published text stays', r.replaced === 0 && tables.knowledge_deep_dives[0].title === 'New flag', JSON.stringify(r));

  // the real file
  const real = require('fs').existsSync(__dirname + '/fixtures/knowledge-drafts.json') ? require('./fixtures/knowledge-drafts.json') : null;
  if (real) {
    tables.agent_drafts.length = 0; tables.knowledge_deep_dives.length = 0;
    r = await call('import_deep_dives', 'POST', { drafts: real });
    ok(`the handbook file loads all ${real.length} articles`, r.added === real.length && !r.skipped.length, JSON.stringify(r.skipped));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
