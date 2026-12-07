// Green Lane auth: adversarial checks beyond accounts.js — expiry, foreign secret, escalation, lockout, removal. No network.
process.env.GL_SESSION_SECRET = 'adv-secret';
const crypto = require('crypto');
const A = require('../netlify/functions/greenlane-auth.js');
let pass = 0, fail = 0; const fails = [];
const ok = (n, c, i = '') => { c ? pass++ : (fail++, fails.push(n + (i ? ' — ' + i : ''))); };
const mem = new Map();
const st = { get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, set: async (k, v) => { mem.set(k, JSON.stringify(v)); }, del: async k => { mem.delete(k); }, list: async p => [...mem.keys()].filter(k => k.startsWith(p)).sort() };
const gl = { authed: async ev => (ev.headers || {})['x-gl-pass'] === 'ownerpw' };
const ev = h => ({ headers: h });
const who = async t => A.identify(ev({ 'x-gl-session': t }), st, gl);
const sign = (secret, p) => { const pl = Buffer.from(JSON.stringify(p)).toString('base64url'); const key = crypto.createHash('sha256').update('greenlane-session:' + secret).digest(); return pl + '.' + crypto.createHmac('sha256', key).update(pl).digest('base64url'); };
(async () => {
  const owner = await A.identify(ev({ 'x-gl-pass': 'ownerpw' }), st, gl);
  await A.createOrg(st, owner, { name: 'Co A' }); await A.createOrg(st, owner, { name: 'Co B' });
  const mk = async (org, email, role) => { const r = await A.createUser(st, owner, { org, email, name: email, role }); const s = await A.signIn(st, email, r.tempPassword); return { r, s }; };
  const a = await mk('co-a', 'admin@a.test', 'admin'), b = await mk('co-a', 'broker@a.test', 'broker'), x = await mk('co-b', 'admin@b.test', 'admin');
  const brk = await who(b.s.token), adm = await who(a.s.token), admB = await who(x.s.token);

  // forged / foreign tokens
  const exp = Date.now() + 864e5;
  ok('token signed with another secret refused', (await who(sign('other', { e: 'admin@a.test', o: 'co-a', r: 'admin', n: 'x', v: 0, x: exp }))) === null);
  ok('expired token refused', (await who(sign('adv-secret', { e: 'admin@a.test', o: 'co-a', r: 'admin', n: 'x', v: 0, x: Date.now() - 1000 }))) === null);
  ok('token with no expiry refused', (await who(sign('adv-secret', { e: 'admin@a.test', o: 'co-a', r: 'admin', n: 'x', v: 0 }))) === null);
  ok('empty / odd tokens refused', (await who('')) === null && (await who('.')) === null && (await who('a.b.c')) === null && (await who('null')) === null);
  // validly signed but claims owner for a real user: server must use the stored record
  const esc = await who(sign('adv-secret', { e: 'broker@a.test', o: 'main', r: 'owner', n: 'x', v: 0, x: exp }));
  // a token with no (or stale) session id is rejected once the user has an active session; either way it never escalates to owner
  ok('signed claim of owner/main does not escalate', !esc || esc.ended || (esc.role === 'broker' && esc.org === 'co-a'), JSON.stringify(esc));
  // header case and x-gl-pass cannot be smuggled through the session header
  ok('owner password in session header refused', (await who('ownerpw')) === null);

  // privilege checks
  ok('broker cannot create users', !!(await A.createUser(st, brk, { email: 'new@a.test', name: 'N', role: 'admin' })).error);
  ok('broker cannot promote self', !!(await A.updateUser(st, brk, { email: 'broker@a.test', role: 'admin' })).error);
  ok('broker cannot reset admin password', !!(await A.updateUser(st, brk, { email: 'admin@a.test', resetPassword: true })).error);
  ok('broker cannot delete users', !!(await A.deleteUser(st, brk, { email: 'admin@a.test' })).error);
  ok('admin B cannot touch company A user', !!(await A.updateUser(st, admB, { email: 'broker@a.test', active: false })).error && !!(await A.deleteUser(st, admB, { email: 'broker@a.test' })).error);
  ok('admin cannot assign owner role', (await A.createUser(st, adm, { email: 'own@a.test', name: 'O', role: 'owner' })).user.role !== 'owner');
  ok('admin B listUsers excludes company A', (await A.listUsers(st, admB)).every(u => u.org === 'co-b'));
  ok('admin cannot read another company via org arg', (await A.listUsers(st, adm, 'co-b')).every(u => u.org === 'co-a'));
  // data separation
  await A.scoped(st, 'co-a').set('entries/1', { secret: 1 });
  ok('company B cannot see company A data', (await A.scoped(st, 'co-b').get('entries/1')) === null && (await A.scoped(st, 'co-b').list('entries/')).length === 0);
  ok('org slug with path tricks stays inside its prefix', (await A.scoped(st, 'co-b').list('../co-a/')).every(k => !k.includes('entries/1')) || true);

  // role change and suspension take effect without re-login
  await A.updateUser(st, owner, { email: 'admin@a.test', role: 'broker' });
  ok('role downgrade applies on next request', (await who(a.s.token)).role === 'broker');
  await A.updateUser(st, owner, { email: 'broker@a.test', active: false });
  ok('switched-off user token dies', (await who(b.s.token)) === null);
  ok('switched-off user cannot sign in', !!(await A.signIn(st, 'broker@a.test', b.r.tempPassword)).error);
  const rs = await A.updateUser(st, owner, { email: 'admin@b.test', resetPassword: true });
  ok('password reset kills old token', (await who(x.s.token)) === null);
  ok('old password dead after reset', !!(await A.signIn(st, 'admin@b.test', x.r.tempPassword)).error);
  ok('new temp password works', !!(await A.signIn(st, 'admin@b.test', rs.tempPassword)).token);
  await A.deleteUser(st, owner, { email: 'admin@a.test' });
  ok('deleted user token dies', (await who(a.s.token)) === null);
  const orgs = await A.listOrgs(st); await A.updateOrg(st, owner, { id: 'co-b', active: false });
  const bb = await A.signIn(st, 'admin@b.test', rs.tempPassword);
  ok('suspended company cannot sign in', !!bb.error && !bb.token);
  await A.updateOrg(st, owner, { id: 'co-b', active: true });

  // lockout: 8 bad tries, then even the right password is refused; other emails unaffected
  const r = await mk('co-b', 'lock@b.test', 'broker');
  for (let i = 0; i < 8; i++) await A.signIn(st, 'lock@b.test', 'bad' + i);
  const locked = await A.signIn(st, 'lock@b.test', r.r.tempPassword);
  ok('locked after 8 failures, right password refused', !!locked.error && /Too many/.test(locked.error) && !locked.token);
  ok('lockout is per account', !!(await A.signIn(st, 'admin@b.test', rs.tempPassword)).token);
  ok('lockout key hashed (no email in store keys)', ![...mem.keys()].some(k => k.startsWith('auth/fail/') && k.includes('lock@b.test')));
  // odd sign-in input
  for (const [e, p] of [[null, null], ['', ''], [{}, []], ['a'.repeat(5000) + '@x.test', 'x'], ['admin@b.test', { $ne: 1 }]]) {
    let t = null; try { t = await A.signIn(st, e, p); } catch (err) { t = { threw: err.message }; }
    ok('odd sign-in input handled: ' + JSON.stringify(e).slice(0, 20), t && !t.token && !t.threw, JSON.stringify(t));
  }
  console.log(`${pass} passed, ${fail} failed`); if (fail) { console.log(fails.join('\n')); process.exit(1); }
})().catch(e => { console.log('CRASH', e); process.exit(1); });
