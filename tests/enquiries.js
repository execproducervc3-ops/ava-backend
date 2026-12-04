// The demo page's enquiries: saved, listed for the owner only, marked handled, removed.
// Run: node tests/enquiries.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'enq-test'; delete process.env.WATCH_BOT_TOKEN;
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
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
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
