// The admin API for public-service phone numbers: needs the admin password, loads the starter numbers once without
// overwriting edits, a changed number goes back to "To check", wrong numbers are refused as bad input.
// Run: node tests/admin-public-services.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const bcrypt = require('bcryptjs');
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };

const table = new Map();          // id -> row
let tableExists = true;
const hash = bcrypt.hashSync('secret-pw', 4);
function from(name) {
  if (name === 'admin_auth') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { password_hash: hash } }) }) }) };
  const missing = { error: { message: 'relation "public_services" does not exist' } };
  return {
    select: (cols, opts) => {
      const q = { order: () => q, limit: () => q, then: (res) => res(!tableExists ? missing : (opts && opts.head ? { count: table.size, error: null } : { data: [...table.values()], error: null })) };
      return q;
    },
    upsert: async (rows, o) => { if (!tableExists) return missing; for (const r of rows) if (!(o.ignoreDuplicates && table.has(r.id))) table.set(r.id, { ...r }); return { error: null }; },
    insert: async (r) => { if (!tableExists) return missing; table.set(r.id, { ...r }); return { error: null }; },
    update: (patch) => {
      const f = [];
      const run = async () => { if (!tableExists) return missing; const hit = [...table.values()].filter((r) => f.every(([c, v]) => r[c] === v)); hit.forEach((r) => table.set(r.id, { ...r, ...patch })); return { error: null, data: hit.map((r) => ({ id: r.id })) }; };
      const q = { eq: (c, v) => { f.push([c, v]); return q; }, select: () => run(), then: (res) => run().then(res) };
      return q;
    },
    delete: () => ({ eq: async (_c, id) => { table.delete(id); return { error: null }; } }),
  };
}
const p = require.resolve('@supabase/supabase-js');
require.cache[p] = { id: p, filename: p, loaded: true, exports: { createClient: () => ({ from }) } };
const { handler } = require('../netlify/functions/admin-public-services.js');
const call = async (action, method, body, pw = 'secret-pw') => {
  const r = await handler({ httpMethod: method, queryStringParameters: { action }, headers: pw ? { 'x-admin-secret': pw } : {}, body: JSON.stringify(body || {}) });
  return { status: r.statusCode, ...JSON.parse(r.body || '{}') };
};

(async () => {
  ok('no password is refused', (await call('list', 'GET', null, '')).status === 401);
  ok('wrong password is refused', (await call('list', 'GET', null, 'nope')).status === 401);

  tableExists = false;
  let r = await call('list', 'GET');
  ok('missing table gives a clear 409', r.status === 409 && /public-services\.sql/.test(r.error), JSON.stringify(r));
  tableExists = true;

  r = await call('seed', 'POST', {});
  const N = r.total;   // the seed list has grown since this test was written (155 then, more now): check it all loads, not a fixed count
  ok('seed loads the whole list', r.status === 200 && N >= 155 && table.size === N, JSON.stringify(r));
  ok('seeded rows start as To check and active', [...table.values()].every((x) => x.checked === 'to_check' && x.status === 'active'));
  ok('seeded rows keep aliases and island', table.get('ps136').island === 'Bequia' && table.get('ps010').aliases.includes('nemo'));

  await call('update', 'POST', { id: 'ps010', checked: 'verified' });
  ok('verified is saved with a time', table.get('ps010').checked === 'verified' && !!table.get('ps010').checked_at);
  await call('update', 'POST', { id: 'ps010', phone: '456-9999' });
  ok('a changed number goes back to To check', table.get('ps010').phone === '456-9999' && table.get('ps010').checked === 'to_check' && table.get('ps010').checked_at === null);
  await call('update', 'POST', { id: 'ps010', phone: '456-8888', checked: 'verified' });
  ok('changing a number and marking it verified together keeps verified', table.get('ps010').phone === '456-8888' && table.get('ps010').checked === 'verified');

  await call('seed', 'POST', {});
  ok('seeding again does not overwrite edits', table.get('ps010').phone === '456-8888' && table.size === N);

  ok('a number with no digits is refused', (await call('update', 'POST', { id: 'ps010', phone: 'call me' })).status === 400);
  ok('a bad check state is refused', (await call('update', 'POST', { id: 'ps010', checked: 'maybe' })).status === 400);
  ok('an empty name is refused', (await call('update', 'POST', { id: 'ps010', name: '  ' })).status === 400);
  ok('bad status is refused', (await call('update', 'POST', { id: 'ps010', status: 'gone' })).status === 400);

  await call('update', 'POST', { id: 'ps011', status: 'hidden' });
  ok('hide works', table.get('ps011').status === 'hidden');

  ok('add needs name, phone and category', (await call('add', 'POST', { name: 'X' })).status === 400);
  r = await call('add', 'POST', { name: 'Test Office', phone: '457-1234', category: 'Government', island: 'Bequia' });
  ok('add works and starts as To check', r.status === 200 && table.get(r.id).checked === 'to_check' && table.get(r.id).island === 'Bequia' && String(r.id).startsWith('x'));
  ok('add refuses an unknown category', (await call('add', 'POST', { name: 'X', phone: '457-1234', category: 'Casino' })).status === 400);
  await call('delete', 'POST', { id: r.id });
  ok('delete works', !table.has(r.id));
  // verify all: only numbers still To check and not hidden
  await call('update', 'POST', { id: 'ps020', checked: 'wrong' });
  await call('update', 'POST', { id: 'ps021', status: 'hidden' });
  const toCheck = [...table.values()].filter((x) => x.checked === 'to_check' && x.status === 'active').length;
  r = await call('verify_all', 'POST', {});
  ok('verify all marks every active To check number', r.status === 200 && r.verified === toCheck && toCheck > 100, JSON.stringify(r));
  ok('verify all leaves Wrong alone', table.get('ps020').checked === 'wrong');
  ok('verify all leaves hidden ones alone', table.get('ps021').checked === 'to_check' && table.get('ps021').status === 'hidden');
  ok('verified rows get a time', table.get('ps030').checked === 'verified' && !!table.get('ps030').checked_at);
  ok('a second verify all finds nothing', (await call('verify_all', 'POST', {})).verified === 0);
  ok('verify all needs the password', (await call('verify_all', 'POST', {}, 'nope')).status === 401);
  // edit details: name, place, note
  r = await call('update', 'POST', { id: 'ps040', name: 'Edited Office', location: 'New Street', note: '' });
  ok('edit saves name, place and note', r.status === 200 && table.get('ps040').name === 'Edited Office' && table.get('ps040').location === 'New Street' && table.get('ps040').note === null);
  ok('edit keeps the number and its Verified state', table.get('ps040').checked === 'verified');
  ok('an empty name is refused', (await call('update', 'POST', { id: 'ps040', name: '  ' })).status === 400);
  ok('unknown action is refused', (await call('wipe', 'POST', {})).status === 400);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
