// The Entries list: every entry (not only the latest 200), 50 to a page, search, month and status filters,
// kept up to date on every save/change/delete, built once for companies whose entries predate it, companies kept apart.
// Run: node tests/entries-list.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'list-test';
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map(); let gets = 0;
const fakeStore = () => ({ get: async k => { gets++; return mem.has(k) ? JSON.parse(mem.get(k)) : null; }, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js');
const { handler } = require('../netlify/functions/greenlane.js');
const st = gl.store(fakeStore);
let SESS = null;
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers: SESS ? { 'x-gl-session': SESS } : { 'x-gl-pass': 'owner-test' }, body: body ? JSON.stringify(body) : null }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const IMP = ['JOHN SMITH', 'MARY BROWNE', 'KINGSTOWN HARDWARE LTD', 'Palm~Tree / Café & Co', 'GLEN DE ROCHE'];
const entry = (n, extra = {}) => ({ entry: { draft: { invoice: { number: 'INV-' + n, buyer: { name: IMP[n % IMP.length] }, seller: { name: n % 2 ? 'AMAZON.COM' : 'SHEIN' } }, transport: { number: 'BQN' + String(n).padStart(5, '0') }, items: [{ code: '39269090900' }, { code: '82052000000' }] }, totalDue: 100 + n, status: n % 3 ? 'draft' : 'ready', ...extra } });

(async () => {
  // a company with 260 entries made the old way (no list keys yet), spread over three months
  const owner = await A.identify({ headers: { 'x-gl-pass': 'owner-test' } }, st, gl);
  await A.createOrg(st, owner, { name: 'Swift Test Freight', plan: 'enterprise' }); await A.createOrg(st, owner, { name: 'Other Broker Co', plan: 'pro' });
  const u = await A.createUser(st, owner, { org: 'swift-test-freight', email: 'a@swift.test', name: 'Ann', role: 'admin' });
  const s = await A.signIn(st, 'a@swift.test', u.tempPassword); (await A.changePassword(st, await A.identify({ headers: { 'x-gl-session': s.token } }, st, gl), u.tempPassword, 'Longer-pass-123'));
  SESS = (await A.signIn(st, 'a@swift.test', 'Longer-pass-123')).token;
  const months = ['2026-10', '2026-11', '2026-12'];
  for (let n = 1; n <= 260; n++) { const m = months[n % 3], when = `${m}-${String(1 + n % 27).padStart(2, '0')}T10:${String(n % 60).padStart(2, '0')}:00.000Z`;
    const e = entry(n).entry; e.id = 'old' + n; e.created = e.updated = when; mem.set('org/swift-test-freight/entries/' + e.id, JSON.stringify(e)); }
  ok('old entries have no list keys yet', ![...mem.keys()].some(k => k.includes('/ix/')));

  let r = await call('list');
  ok('first open builds the list: all 260 counted (not 200)', r.total === 260 && r.all === 260, `${r.total}/${r.all}`);
  ok('50 to a page', r.entries.length === 50 && r.page === 0);
  ok('newest first', r.entries.every((e, i) => i === 0 || String(r.entries[i - 1].updated) >= String(e.updated)));
  ok('months listed with counts', r.months.length === 3 && r.months[0].month === '2026-12' && r.months.reduce((a, m) => a + m.n, 0) === 260);
  ok('rows carry waybill and importer', r.entries[0].waybill.startsWith('BQN') && IMP.includes(r.entries[0].importer));
  const p6 = await call('list', null, { page: 5 }); ok('last page holds the rest', p6.entries.length === 10, p6.entries.length);
  ok('pages don\'t overlap', new Set([...r.entries, ...(await call('list', null, { page: 1 })).entries].map(e => e.id)).size === 100);

  gets = 0; await call('list'); ok('later opens read the keys, not every entry', gets < 15, gets + ' reads');

  // search
  r = await call('list', null, { q: 'kingstown' }); ok('search importer (any case)', r.total === 52 && r.entries.every(e => /KINGSTOWN/.test(e.importer)), r.total);
  r = await call('list', null, { q: 'INV-137' }); ok('search invoice', r.total === 1 && r.entries[0].invoice === 'INV-137');
  r = await call('list', null, { q: 'BQN00042' }); ok('search waybill', r.total === 1 && r.entries[0].id === 'old42');
  r = await call('list', null, { q: 'shein browne' }); ok('several words all have to match', r.total > 0 && r.entries.every(e => e.supplier === 'SHEIN' && e.importer === 'MARY BROWNE'));
  r = await call('list', null, { q: 'Palm~Tree / Café' }); ok('odd characters in names survive', r.total === 52 && r.entries[0].importer === 'Palm~Tree / Café & Co', r.total + ' ' + (r.entries[0] || {}).importer);
  r = await call('list', null, { q: '2026-11-05' }); ok('search by date', r.total > 0 && r.entries.every(e => e.updated.startsWith('2026-11-05')));
  r = await call('list', null, { month: '2026-10' }); ok('month filter', r.total === 86 && r.entries.every(e => e.updated.startsWith('2026-10')), r.total);
  r = await call('list', null, { status: 'ready' }); ok('status filter', r.total === 86 && r.entries.every(e => e.status === 'ready'), r.total);
  r = await call('list', null, { q: 'nothing like this' }); ok('nothing found', r.total === 0 && r.all === 260);

  // saving keeps the list right
  const sv = await call('save', entry(500)); r = await call('list', null, { q: 'INV-500' });
  ok('a new entry is listed at once', r.total === 1 && r.all === 261 && r.entries[0].id === sv.id);
  const e500 = await call('get', null, { id: sv.id }); e500.draft.invoice.number = 'INV-500B'; e500.totalDue = 999; await call('save', { entry: e500 });
  r = await call('list', null, { q: 'INV-500' }); ok('an edit replaces its row (no duplicate)', r.total === 1 && r.entries[0].invoice === 'INV-500B' && r.entries[0].total === 999 && r.all === 261);
  ok('one list key per entry', [...mem.keys()].filter(k => k.startsWith('org/swift-test-freight/ix/') && k.includes('/' + sv.id + '~')).length === 1);
  const forged = { ...e500, _ix: 'ix/2026-10/old1~x' }; await call('save', { entry: forged });
  ok('a page can\'t point the list key at another entry', [...mem.keys()].some(k => k.includes('/ix/') && k.includes('/old1~')) && (await call('list', null, { q: 'INV-1 ' })).all === 261);
  await call('deleteEntry', { id: sv.id }); r = await call('list', null, { q: 'INV-500' });
  ok('a deleted entry leaves the list', r.total === 0 && r.all === 260 && ![...mem.keys()].some(k => k.includes('/' + sv.id + '~')));
  const st2 = await call('stats'); ok('stats from the list keys', st2.entries === 260 && st2.lines === 520, JSON.stringify(st2));

  // two saves at the same moment leave two keys: the list shows the newest and tidies up
  const sv2 = await call('save', entry(600)); const e600 = await call('get', null, { id: sv2.id });
  const k1 = e600._ix; const later = { ...e600, updated: '2099-01-01T00:00:00.000Z', totalDue: 1 }; mem.set('org/swift-test-freight/' + k1.replace(/~[^~]*~[^~]*~[^~]*~[^~]*~/, '~2099-01-01T00%3A00%3A00.000Z~draft~~1~'), '1');
  r = await call('list', null, { q: 'INV-600' }); ok('duplicate key: one row, the newest', r.total === 1 && r.entries[0].total === 1);
  ok('…and the older key is removed', [...mem.keys()].filter(k => k.includes('/' + sv2.id + '~')).length === 1);

  // companies apart
  const u2 = await A.createUser(st, owner, { org: 'other-broker-co', email: 'b@other.test', name: 'Bob', role: 'admin' });
  const s2 = await A.signIn(st, 'b@other.test', u2.tempPassword); await A.changePassword(st, await A.identify({ headers: { 'x-gl-session': s2.token } }, st, gl), u2.tempPassword, 'Longer-pass-456');
  SESS = (await A.signIn(st, 'b@other.test', 'Longer-pass-456')).token;
  r = await call('list'); ok('another company sees none of them', r.all === 0 && r.total === 0);
  await call('save', entry(700)); r = await call('list'); ok('…only its own', r.all === 1 && r.entries[0].invoice === 'INV-700');

  console.log(out.filter(l => l.startsWith('FAIL')).join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
