// The demo page's enquiries: saved, listed for the owner only, marked handled, removed.
// Run: node tests/enquiries.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'enq-test'; delete process.env.WATCH_BOT_TOKEN;
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
let LAG = null;   // like the live store: a key just saved can read as missing for a moment
const fakeStore = () => ({ get: async k => (LAG && LAG.test(k)) ? null : mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js');
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}, h = { 'x-gl-pass': 'owner-test' }) => { const r = await handler({ httpMethod: body === null ? 'GET' : 'POST', queryStringParameters: { action, ...q }, headers: h, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
(async () => {
  for (let i = 0; i < 3; i++) { const r = await call('enquiry', { name: 'Broker ' + i, company: 'Co ' + i, email: 'b' + i + '@co.test', phone: '784 457 123' + i, whatsapp: i === 1 ? '784 593 0000' : '', kind: 'A customs broker', plan: i === 2 ? 'Enterprise' : 'Single entries', perMonth: '10–50', message: 'Hello ' + i }, {}, { 'x-nf-client-connection-ip': '10.0.0.' + i }); if (r.status !== 200) console.log(r); await new Promise(r => setTimeout(r, 5)); }
  const bad = await call('enquiry', { name: 'X', email: 'not-an-email', phone: '4571234' }, {}, { 'x-nf-client-connection-ip': '10.0.1.1' });
  ok('an email is required', bad.status === 400 && /email/.test(bad.error));
  const bad2 = await call('enquiry', { name: 'X', email: 'x@co.test', phone: '' }, {}, { 'x-nf-client-connection-ip': '10.0.1.2' });
  ok('a phone number is required', bad2.status === 400 && /phone/.test(bad2.error));
  let r = await call('adminEnquiries', null);
  ok('owner sees the 3 enquiries, newest first', r.status === 200 && r.rows.length === 3 && r.open === 3 && r.rows[0].name === 'Broker 2' && r.rows[0].plan === 'Enterprise' && r.rows[0].email === 'b2@co.test' && r.rows[0].phone === '784 457 1232' && r.rows[1].whatsapp === '784 593 0000', JSON.stringify(r).slice(0, 300));
  const id = r.rows[0].id;
  r = await call('adminEnquiries', { id, handled: true });
  ok('marking one handled takes it off the open list', r.open === 2 && r.rows.length === 2 && !r.rows.some(e => e.id === id));
  r = await call('adminEnquiries', null, { show: 'handled' });
  ok('it is under Handled, with when and by whom', r.rows.length === 1 && r.rows[0].id === id && r.rows[0].handled && r.rows[0].handledBy);
  r = await call('adminEnquiries', { id, handled: false });
  ok('undo puts it back', r.open === 3);
  r = await call('adminEnquiries', { id, remove: true });
  ok('remove (spam) deletes it', r.open === 2 && (await call('adminEnquiries', null, { show: 'all' })).total === 2);
  ok('a missing enquiry is a clear error', (await call('adminEnquiries', { id: 'nope', handled: true })).status === 404);
  // a company admin cannot see enquiries
  const st = gl.store(fakeStore), owner = { email: 'owner', name: 'o', org: 'main', role: 'owner' };
  await A.createOrg(st, owner, { name: 'Some Co', plan: 'monthly' }); const u = await A.createUser(st, owner, { org: 'some-co', email: 'a@some.test', name: 'A', role: 'admin' });
  let t = (await call('signin', { email: 'a@some.test', password: u.tempPassword }, {}, {})).token; await call('password', { old: u.tempPassword, new: 'some-co-password-1' }, {}, { 'x-gl-session': t });
  t = (await call('signin', { email: 'a@some.test', password: 'some-co-password-1' }, {}, {})).token;
  ok('a company admin cannot see enquiries', (await call('adminEnquiries', null, {}, { 'x-gl-session': t })).status === 403);
  // ---- turning an enquiry into an account
  const C = require('../netlify/functions/greenlane-credits.js');
  let list = (await call('adminEnquiries', null)).rows, e1 = list.find(e => e.plan === 'Single entries');
  let su = await call('adminEnquirySetup', { id: e1.id, orgName: 'Setup Brokers', plan: 'per-entry', name: e1.name, email: e1.email });
  ok('Set up account: company, Company admin login, temporary password', su.status === 200 && su.org.id === 'setup-brokers' && su.org.plan === 'per-entry' && su.user.role === 'admin' && su.user.email === e1.email && su.tempPassword, JSON.stringify(su));
  ok('the new Per entry company has its 3 welcome credits', (await C.balance(st, 'setup-brokers')).balance === 3);
  const after = (await call('adminEnquiries', null, { show: 'all' })).rows.find(e => e.id === e1.id);
  ok('the enquiry is marked handled, with the company it became', after.handled && after.setup && after.setup.org === 'setup-brokers');
  const login = await call('signin', { email: e1.email, password: su.tempPassword }, {}, {});
  ok('they can sign in with the temporary password (and must change it)', login.status === 200 && login.token && login.user && login.user.mustChange, JSON.stringify(login).slice(0, 200));
  const e2 = list.find(e => e.id !== e1.id);
  let dup = await call('adminEnquirySetup', { id: e2.id, orgName: 'Another Co', plan: 'trial', name: 'X', email: e1.email });
  ok('an email that already has a login: refused, says where', dup.status === 409 && dup.userExists && /Setup Brokers/.test(dup.error), JSON.stringify(dup));
  dup = await call('adminEnquirySetup', { id: e2.id, orgName: 'setup brokers', plan: 'trial', name: e2.name, email: e2.email });
  ok('a company name that already exists: refused, says which', dup.status === 409 && dup.orgExists && dup.org.id === 'setup-brokers', JSON.stringify(dup));
  su = await call('adminEnquirySetup', { id: e2.id, existingOrg: 'setup-brokers', name: e2.name, email: e2.email });
  ok('…or the person is added to that company instead', su.status === 200 && su.org.id === 'setup-brokers' && su.user.org === 'setup-brokers', JSON.stringify(su));
  ok('no second welcome credits for the same company', (await C.balance(st, 'setup-brokers')).balance === 3);
  ok('a company admin cannot set up accounts', (await call('adminEnquirySetup', { id: e2.id, orgName: 'Z', email: 'z@z.test' }, {}, { 'x-gl-session': t })).status === 403);
  // ---- Add a company (no enquiry): the same one step
  su = await call('adminAccountSetup', { orgName: 'Walk-in Brokers', plan: 'monthly', name: 'Walk In', email: 'walk@in.test' });
  ok('Add a company: company and its admin login together', su.status === 200 && su.org.name === 'Walk-in Brokers' && su.org.plan === 'monthly' && su.user.role === 'admin' && su.user.org === su.org.id && su.tempPassword, JSON.stringify(su));
  ok('Add a company needs a valid email', (await call('adminAccountSetup', { orgName: 'No Email Co', plan: 'trial', name: 'N', email: 'nope' })).status === 400);
  ok('and a company name', (await call('adminAccountSetup', { orgName: '', plan: 'trial', name: 'N', email: 'n@n.test' })).status === 400);
  // one click from an enquiry: everything from what they sent
  await call('enquiry', { name: 'One Click', company: 'Click Co', email: 'one@click.test', phone: '784 400 0000', kind: 'A freight forwarder', plan: 'Enterprise' }, {}, { 'x-nf-client-connection-ip': '10.0.2.1' });
  const oc = (await call('adminEnquiries', null)).rows.find(e => e.email === 'one@click.test');
  su = await call('adminAccountSetup', { id: oc.id });
  ok('one click from an enquiry: company, plan and login from what they sent', su.status === 200 && su.org.name === 'Click Co' && su.org.plan === 'enterprise' && su.user.email === 'one@click.test' && su.user.name === 'One Click', JSON.stringify(su));
  // the live store can take a moment to show a company that was just saved
  LAG = /^auth\/org\/lag-brokers$/;
  su = await call('adminAccountSetup', { orgName: 'Lag Brokers', plan: 'per-entry', name: 'Lee Lag', email: 'lee@lag.test' });
  LAG = null;
  ok('setup still works when the new company reads as missing for a moment', su.status === 200 && su.user && su.user.org === 'lag-brokers', JSON.stringify(su));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
