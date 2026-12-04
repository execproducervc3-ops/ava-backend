// Green Lane accounts: companies, users, roles, sessions, data separation, activity log and monitor — no network.
process.env.GL_SESSION_SECRET = process.env.GL_SESSION_SECRET || 'test-secret';
const A = require('../netlify/functions/greenlane-auth.js');
let pass = 0, fail = 0; const fails = [];
const ok = (n, c, info = '') => { c ? pass++ : (fail++, fails.push(n + (info ? ' — ' + info : ''))); };
const mem = new Map();
const st = { get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, set: async (k, v) => { mem.set(k, JSON.stringify(v)); }, del: async k => { mem.delete(k); }, list: async p => [...mem.keys()].filter(k => k.startsWith(p)).sort() };
const gl = { authed: async ev => (ev.headers || {})['x-gl-pass'] === 'ownerpw' };
const ev = h => ({ headers: h });
(async () => {
  const owner = await A.identify(ev({ 'x-gl-pass': 'ownerpw' }), st, gl);
  ok('owner via admin password', owner && owner.role === 'owner' && owner.org === 'main');
  ok('no credentials → nobody', (await A.identify(ev({}), st, gl)) === null);
  ok('wrong admin password → nobody', (await A.identify(ev({ 'x-gl-pass': 'x' }), st, gl)) === null);

  const o1 = await A.createOrg(st, owner, { name: 'Swift Test Freight', plan: 'trial' }); ok('owner creates company', o1.ok && o1.org.id === 'swift-test-freight');
  ok('duplicate company refused', !!(await A.createOrg(st, owner, { name: 'Swift Test Freight' })).error);
  await A.createOrg(st, owner, { name: 'Other Broker Co' });

  const ua = await A.createUser(st, owner, { org: 'swift-test-freight', email: 'Admin@Swift.test', name: 'Ann Admin', role: 'admin' });
  ok('owner creates company admin with temp password', ua.ok && ua.tempPassword && ua.tempPassword.length === 10);
  ok('duplicate email refused', !!(await A.createUser(st, owner, { org: 'swift-test-freight', email: 'admin@swift.test', name: 'X' })).error);
  ok('bad email refused', !!(await A.createUser(st, owner, { org: 'swift-test-freight', email: 'nope', name: 'X' })).error);

  ok('wrong password refused', !!(await A.signIn(st, 'admin@swift.test', 'bad')).error);
  const s1 = await A.signIn(st, 'ADMIN@swift.test', ua.tempPassword); ok('sign in (email any case)', !!s1.token && s1.user.mustChange === true);
  const admin = await A.identify(ev({ 'x-gl-session': s1.token }), st, gl);
  ok('session identifies company admin', admin && admin.role === 'admin' && admin.org === 'swift-test-freight' && admin.orgName === 'Swift Test Freight');
  ok('no session record needed (signed token)', ![...mem.keys()].some(k => k.startsWith('auth/session/')));
  const [pl, mac] = s1.token.split('.'); const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(pl, 'base64url')), r: 'owner', o: 'main' })).toString('base64url') + '.' + mac;
  ok('tampered token refused', (await A.identify(ev({ 'x-gl-session': forged }), st, gl)) === null);
  ok('garbage token refused', (await A.identify(ev({ 'x-gl-session': 'abc.def' }), st, gl)) === null);

  const ub = await A.createUser(st, admin, { org: 'other-broker-co', email: 'bob@swift.test', name: 'Bob Broker', role: 'broker' });
  ok('company admin adds users only to own company', ub.ok && ub.user.org === 'swift-test-freight');
  ok('company admin cannot create companies', !!(await A.createOrg(st, admin, { name: 'Sneaky' })).error);
  const uo = await A.createUser(st, owner, { org: 'other-broker-co', email: 'olga@other.test', name: 'Olga', role: 'broker' });
  ok('admin cannot manage another company\'s user', !!(await A.updateUser(st, admin, { email: 'olga@other.test', active: false })).error);
  ok('admin sees only own users', (await A.listUsers(st, admin)).every(u => u.org === 'swift-test-freight'));
  ok('owner sees all users', (await A.listUsers(st, owner)).length === 3);

  const sb = await A.signIn(st, 'bob@swift.test', ub.tempPassword); const bob = await A.identify(ev({ 'x-gl-session': sb.token }), st, gl);
  ok('short new password refused', !!(await A.changePassword(st, bob, ub.tempPassword, 'short')).error);
  ok('password change needs the current one', !!(await A.changePassword(st, bob, 'wrong', 'a-much-longer-pass')).error);
  ok('password changed', (await A.changePassword(st, bob, ub.tempPassword, 'a-much-longer-pass')).ok);
  ok('old password no longer works', !!(await A.signIn(st, 'bob@swift.test', ub.tempPassword)).error);
  const sb2 = await A.signIn(st, 'bob@swift.test', 'a-much-longer-pass'); ok('new password works, no longer temporary', sb2.token && !sb2.user.mustChange);

  // data separation
  const sBob = A.scoped(st, 'swift-test-freight'), sOlga = A.scoped(st, 'other-broker-co'), sMain = A.scoped(st, 'main');
  await sBob.set('entries/e1', { id: 'e1' }); await sOlga.set('entries/e2', { id: 'e2' }); await sMain.set('entries/e0', { id: 'e0' });
  ok('company sees only its entries', JSON.stringify(await sBob.list('entries/')) === '["entries/e1"]');
  ok('other company sees only its entries', JSON.stringify(await sOlga.list('entries/')) === '["entries/e2"]');
  ok('owner company keeps the original keys', (await sMain.list('entries/')).includes('entries/e0') && mem.has('entries/e0'));
  ok('company cannot read another company\'s entry', (await sBob.get('entries/e2')) === null);

  // switching off a user ends their sessions
  await A.updateUser(st, admin, { email: 'bob@swift.test', active: false });
  ok('deactivated user\'s session ends', (await A.identify(ev({ 'x-gl-session': sb2.token }), st, gl)) === null);
  ok('deactivated user cannot sign in', !!(await A.signIn(st, 'bob@swift.test', 'a-much-longer-pass')).error);
  ok('admin cannot switch off own account', !!(await A.updateUser(st, admin, { email: 'admin@swift.test', active: false })).error);
  const rs = await A.updateUser(st, admin, { email: 'bob@swift.test', active: true, resetPassword: true }); ok('reset gives a new temp password', rs.tempPassword && rs.tempPassword.length === 10);

  // suspended company
  await A.updateOrg(st, owner, { id: 'swift-test-freight', active: false });
  ok('suspended company: sessions stop', (await A.identify(ev({ 'x-gl-session': s1.token }), st, gl)) === null);
  ok('suspended company: sign-in refused', /suspended/.test((await A.signIn(st, 'admin@swift.test', ua.tempPassword)).error || ''));
  await A.updateOrg(st, owner, { id: 'swift-test-freight', active: true });

  // lockout
  for (let i = 0; i < 8; i++) await A.signIn(st, 'olga@other.test', 'bad');
  ok('locked after repeated failures', /Too many/.test((await A.signIn(st, 'olga@other.test', uo.tempPassword)).error || ''));

  // log and monitor
  const ann = await A.identify(ev({ 'x-gl-session': (await A.signIn(st, 'admin@swift.test', ua.tempPassword)).token }), st, gl);
  for (const a of ['signin', 'read', 'read', 'classify', 'classify', 'classify', 'save', 'export']) await A.log(st, ann, a, { invoice: 'INV-1' });
  await A.log(st, { org: 'other-broker-co', email: 'olga@other.test', name: 'Olga' }, 'read');
  const mo = await A.monitor(st, owner); const sw = mo.companies.find(c => c.id === 'swift-test-freight');
  ok('monitor counts per company', sw.photosRead === 2 && sw.linesClassified === 3 && sw.entriesSaved === 1 && sw.xmlExports === 1 && sw.signIns === 1 && sw.activeUsers === 1, JSON.stringify(sw));
  ok('monitor lists every company for the owner', mo.companies.length === 3);
  const ma = await A.monitor(st, ann), aa = await A.activity(st, ann, { org: 'main' });
  ok('company admin sees only their company', ma.companies.length === 1 && aa.rows.length && aa.rows.every(r => r.org === 'swift-test-freight'), JSON.stringify(aa.rows.map(r => r.org)));
  const ao = await A.activity(st, owner);
  ok('recent activity has details', ao.rows.some(r => r.invoice === 'INV-1' && r.user === 'admin@swift.test'));
  // activity comes a page at a time, newest first, and can be filtered by company
  ok('activity: one page, newest first', ao.rows.length <= 15 && ao.rows.every((r, i, a) => !i || a[i - 1].at >= r.at) && ao.total >= ao.rows.length && ao.pages === Math.max(1, Math.ceil(ao.total / 15)));
  const af = await A.activity(st, owner, { org: 'swift-test-freight' });
  ok('activity: owner filters by company', af.rows.length && af.rows.every(r => r.org === 'swift-test-freight') && af.total <= ao.total);
  const last = await A.activity(st, owner, { page: 999 });
  ok('activity: a page past the end gives the last page', last.page === last.pages - 1);

  // A removed person's session ends, even when the token is old and their record is simply gone.
  const uz = await A.createUser(st, owner, { org: 'swift-test-freight', email: 'zed@swift.test', name: 'Zed' });
  const tz = (await A.signIn(st, 'zed@swift.test', uz.tempPassword)).token;
  ok('new person signed in', !!(await A.identify(ev({ 'x-gl-session': tz }), st, gl)));
  await A.deleteUser(st, owner, { email: 'zed@swift.test' });
  ok('removed person: fresh session ends', (await A.identify(ev({ 'x-gl-session': tz }), st, gl)) === null);
  const realNow = Date.now; Date.now = () => realNow() + 3600e3;
  await st.del('auth/gone/zed@swift.test');
  ok('removed person: older session ends', (await A.identify(ev({ 'x-gl-session': tz }), st, gl)) === null);
  Date.now = realNow;
  const uz2 = await A.createUser(st, owner, { org: 'swift-test-freight', email: 'zed@swift.test', name: 'Zed' });
  ok('same email can be added again', !!uz2.tempPassword && !!(await A.identify(ev({ 'x-gl-session': (await A.signIn(st, 'zed@swift.test', uz2.tempPassword)).token }), st, gl)));
  await A.deleteUser(st, owner, { email: 'zed@swift.test' });

  ok('cannot remove a company that still has people', !!(await A.deleteOrg(st, owner, { id: 'other-broker-co' })).error);
  ok('remove a person', (await A.deleteUser(st, owner, { email: 'olga@other.test' })).ok && (await A.listUsers(st, owner, 'other-broker-co')).length === 0);
  ok('remove an empty company', (await A.deleteOrg(st, owner, { id: 'other-broker-co' })).ok && !(await A.listOrgs(st)).some(o => o.id === 'other-broker-co'));
  ok('admin cannot remove companies', !!(await A.deleteOrg(st, ann, { id: 'swift-test-freight' })).error);
  console.log(`${pass} passed, ${fail} failed`); if (fails.length) console.log(fails.join('\n')); process.exit(fail ? 1 : 0);
})();
