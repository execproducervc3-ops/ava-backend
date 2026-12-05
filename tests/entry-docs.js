// An entry's documents are kept online with it: saved once each (by content), listed in order, opened again,
// private to the company, removed one by one or by dropped group, and deleted with the entry, the batch or a reset.
// Run: node tests/entry-docs.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'docs-test';
const crypto = require('crypto');
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js');
const D = require('../netlify/functions/greenlane-docs.js');
const { handler } = require('../netlify/functions/greenlane.js');
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const draft = n => ({ invoice: { number: 'INV-' + n, lines: [{ description: 'shoes', amount: 50, quantity: 1 }] }, transport: { kind: 'awb', number: 'H' + n } });
const b64 = s => Buffer.from(s).toString('base64');
const doc = (text, extra = {}) => { const data = b64(text); return { hash: crypto.createHash('sha256').update(data).digest('hex'), name: text + '.jpg', mediaType: 'image/jpeg', data, ...extra }; };
const docKeys = id => [...mem.keys()].filter(k => k.includes(`docs/${id}/`));

(async () => {
  const e = await call('save', { entry: { draft: draft(1) } });
  const p1 = doc('invoice page 1', { order: 0 }), p2 = doc('invoice page 2', { order: 1 }), pdf = doc('%PDF waybill', { order: 2, name: 'waybill.pdf', mediaType: 'application/pdf' });
  for (const d of [p2, pdf, p1]) { const r = await call('docPut', { entry: e.id, ...d }); ok(`kept ${d.name}`, r.ok && r.doc.hash === d.hash, JSON.stringify(r)); }
  let l = await call('docList', null, { entry: e.id });
  ok('listed in the order they were on the entry', l.docs.map(d => d.name).join() === 'invoice page 1.jpg,invoice page 2.jpg,waybill.pdf', l.docs.map(d => d.name).join());
  ok('the list carries no file contents', l.docs.every(d => d.data === undefined));
  ok('sizes recorded', l.docs[0].bytes === Buffer.from('invoice page 1').length, String(l.docs[0].bytes));
  const g = await call('docGet', null, { entry: e.id, hash: pdf.hash });
  ok('a document opens again, exactly as kept', g.data === pdf.data && g.mediaType === 'application/pdf' && g.name === 'waybill.pdf');
  // saving the same document again doesn't make a second copy
  await call('docPut', { entry: e.id, ...p1 });
  ok('the same document is kept once', (await call('docList', null, { entry: e.id })).docs.length === 3);
  // removing one
  const rm = await call('docDel', { entry: e.id, hash: p2.hash });
  ok('one document removed', rm.ok && rm.removed === 1 && (await call('docList', null, { entry: e.id })).docs.length === 2);
  ok('its file is gone too', (await call('docGet', null, { entry: e.id, hash: p2.hash })).status === 404);

  // refusals
  ok('no entry, no documents', (await call('docPut', { entry: 'nosuchentry', ...doc('x') })).status === 404);
  ok('a wrong name is refused', (await call('docPut', { entry: e.id, ...doc('y'), hash: 'abc' })).status === 400);
  ok('something that is not a file is refused', (await call('docPut', { entry: e.id, ...doc('z'), data: '<script>alert(1)</script>' })).status === 400);
  ok('a file over 4 MB is refused', (await call('docPut', { entry: e.id, ...doc('big'), data: 'A'.repeat(D.MAX_DATA + 4) })).status === 400);
  ok('a bad path in the entry id goes nowhere', (await call('docGet', null, { entry: '../' + e.id, hash: pdf.hash })).data === pdf.data);   // cleaned to the same entry, never outside it

  // a dropped group from a batch comes back out with its documents
  const g1 = doc('drop A1', { group: 'dabc1' }), g2 = doc('drop A2', { group: 'dabc1' }), g3 = doc('drop B', { group: 'dxyz9' });
  for (const d of [g1, g2, g3]) await call('docPut', { entry: e.id, ...d });
  const rg = await call('docDel', { entry: e.id, group: 'dabc1' });
  ok('taking a drop back out removes just its documents', rg.removed === 2 && (await call('docList', null, { entry: e.id })).docs.some(d => d.hash === g3.hash), JSON.stringify(rg));

  // deleting the entry deletes its documents
  await call('deleteEntry', { id: e.id });
  ok('deleting an entry deletes its documents', docKeys(e.id).length === 0, docKeys(e.id).join());

  // deleting a batch deletes its entries' documents; another entry's stay
  const b = await call('batchSave', { batch: { name: 'FX1', houses: [{ key: 'H1' }] } });
  const be = await call('save', { entry: { draft: draft(2), batch: { id: b.id, key: 'H1', name: 'FX1' } } });
  const keep = await call('save', { entry: { draft: draft(3) } });
  await call('docPut', { entry: be.id, ...doc('batch invoice') }); await call('docPut', { entry: keep.id, ...doc('other invoice') });
  await call('batchSave', { batch: { ...b.batch, houses: [{ key: 'H1', entryId: be.id }] } });
  await call('batchDelete', { id: b.id });
  ok("deleting a batch deletes its entries' documents", docKeys(be.id).length === 0);
  ok("another entry's documents stay", docKeys(keep.id).length === 2);

  // private to the company: one company's store can't see or open another's documents
  const st = gl.store(fakeStore), co1 = A.scoped(st, 'co1'), co2 = A.scoped(st, 'co2');
  await co1.set('entries/abc', { id: 'abc', draft: draft(4) });
  const secret = doc('company one invoice');
  ok('company one keeps a document', (await D.put(co1, { entry: 'abc', ...secret })).ok);
  ok('company two sees nothing for that entry', (await D.list(co2, 'abc')).docs.length === 0);
  ok("company two can't open it", (await D.get(co2, 'abc', secret.hash)).status === 404);
  ok("company two can't add to it", (await D.put(co2, { entry: 'abc', ...doc('sneaky') })).status === 404);
  ok('company one still opens it', (await D.get(co1, 'abc', secret.hash)).data === secret.data);

  // the cap per entry
  await co1.set('entries/cap', { id: 'cap', draft: draft(5) });
  for (let i = 0; i < D.MAX_DOCS; i++) await D.put(co1, { entry: 'cap', ...doc('p' + i) });
  ok(`up to ${D.MAX_DOCS} documents an entry`, (await D.put(co1, { entry: 'cap', ...doc('one too many') })).status === 400);
  ok('re-saving one already kept is fine at the cap', (await D.put(co1, { entry: 'cap', ...doc('p3') })).ok);

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('FAIL crashed', e.stack); process.exit(1); });
