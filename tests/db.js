// Green Lane entries database: the real handler, a stand-in for Netlify Blobs, and a real Postgres (PGlite) with the
// production schema. Every mode must give the same answers; switching modes, copying across and rolling back must
// never lose or roll back a save; companies never see each other's rows. Run: node tests/db.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'db-test';
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; if (!c) out.push(`FAIL ${n}${info ? ' — ' + String(info).slice(0, 400) : ''}`); };

const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k),
  list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).sort().map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js'), DB = require('../netlify/functions/greenlane-db.js');
const { handler } = require('../netlify/functions/greenlane.js');
const OWNER = { 'x-gl-pass': 'owner-test' };
const call = async (action, body, q = {}, h = OWNER) => { const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...q }, headers: h, body: body ? JSON.stringify(body) : null }); return { status: r.statusCode, ...JSON.parse(r.body) }; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Blobs keeps list fields cut to 40 characters (they live in key names); Postgres keeps them whole
const cut = r => ({ ...r, importer: String(r.importer).slice(0, 40), supplier: String(r.supplier).slice(0, 40), invoice: String(r.invoice).slice(0, 40), waybill: String(r.waybill).slice(0, 40), batch: String(r.batch).slice(0, 40) });
const sameList = (a, b) => JSON.stringify({ ...a, entries: a.entries.map(cut) }) === JSON.stringify({ ...b, entries: b.entries.map(cut) });

(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const pg = new PGlite({ extensions: { pg_trgm } });
  await pg.exec('create role anon; create role authenticated;');
  await pg.exec(fs.readFileSync(path.join(__dirname, '../tools/greenlane-db/schema.sql'), 'utf8'));
  let queries = 0;
  // DB_WIRE=1: the same checks through the real postgres driver over TCP, exactly as on Netlify
  const WIRE = !!process.env.DB_WIRE;
  if (WIRE) {
    const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
    const server = new PGLiteSocketServer({ db: pg, port: 0, host: '127.0.0.1', maxConnections: 4 }); await server.start();
    const port = server.server ? server.server.address().port : server.port;
    process.env.GL_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
    console.log('wire: real postgres driver on port', port);
  } else DB._test.setSql(async (text, params) => { queries++; return (await pg.query(text, params)).rows; });
  const mode = m => DB._test.setMode(m);

  // two companies with a user each, plus Green Lane's own owner (main)
  const st = gl.store(fakeStore);
  await A.createOrg(st, { role: 'owner' }, { name: 'West Co', plan: 'enterprise' });
  await A.createOrg(st, { role: 'owner' }, { name: 'East Co', plan: 'enterprise' });
  const mk = async (org, email) => { const u = await A.createUser(st, { role: 'owner' }, { org, email, name: email, role: 'admin' }); const s = await A.signIn(st, email, u.tempPassword);
    const tok = s.token; await call('password', { old: u.tempPassword, new: 'Correct-horse-9' }, {}, { 'x-gl-session': tok }); const s2 = await A.signIn(st, email, 'Correct-horse-9'); return { 'x-gl-session': s2.token }; };
  const WEST = await mk('west-co', 'a@west.test'), EAST = await mk('east-co', 'b@east.test');

  const entry = (i, extra = {}) => ({ created: extra.created, totalDue: i % 7 === 0 ? null : 100 + i * 13.37, lane: ['green', 'yellow', 'red', ''][i % 4] || undefined, status: i % 5 === 0 ? 'lodged' : 'draft',
    draft: { invoice: { number: i % 9 === 0 ? `INV-${i} / PO-${i}` : `INV-${i}`, buyer: { name: i % 3 ? `Importer ${i % 4} Kingstown Trading Company Limited Number ${i}` : '100% Pure_Juice Ltd' }, seller: { name: `Supplier ${i % 5}` } },
      transport: { number: `AWB${1000 + i}` }, items: Array.from({ length: i % 4 + 1 }, () => ({ code: '19059090000' })) }, ...extra });
  const months = ['2026-09-14T10:00:00.000Z', '2026-10-03T12:00:00.000Z', '2026-11-20T08:30:00.000Z', undefined];

  // ---- 1. Blobs mode: exactly as before, Postgres never touched
  mode('blobs');
  const ids = [];
  for (let i = 1; i <= 24; i++) { const r = await call('save', { entry: entry(i, { created: months[i % 4] }) }); ids.push(r.id); await sleep(2); }
  for (let i = 1; i <= 6; i++) { await call('save', { entry: entry(100 + i) }, {}, WEST); await sleep(2); }
  for (let i = 1; i <= 4; i++) { await call('save', { entry: entry(200 + i) }, {}, EAST); await sleep(2); }
  const bS = await call('batchSave', { batch: { name: 'Flight 7', manifestRef: 'M7', houses: [{ key: 'h1', bol_reference: 'AWB1001', consignee: 'X' }] } });
  ok('blobs mode: saves work and Postgres is never queried', ids.every(Boolean) && bS.ok && (WIRE || queries === 0), `queries ${queries}`);

  // ---- 2. dual: writes go to both; what was saved before is not in Postgres until copied
  mode('dual');
  for (let i = 25; i <= 30; i++) { const r = await call('save', { entry: entry(i) }); ids.push(r.id); await sleep(2); }
  const n1 = (await pg.query(`select count(*)::int n from gl_entry where company='main'`)).rows[0].n;
  ok('dual mode: new saves land in Postgres too', n1 === 6, n1);
  const listDual = await call('list', null, { q: '', page: '0', size: '50' });
  ok('dual mode: the list still comes from Blobs (all 30)', listDual.all === 30, listDual.all);

  // ---- 3. copy everything across (in small slices, as the Monitor does), then check
  let cur = {}, rounds = 0, copied = 0;
  for (;;) { const r = await DB.backfill(A, st, cur, 7); copied += r.copied; rounds++; if (r.done) break; cur = r.cursor; if (rounds > 200) break; }
  ok('backfill: runs in slices and finishes', rounds > 3 && rounds < 200, rounds);
  const par = await DB.parity(A, st);
  ok('parity: clean after the copy (every company, entries and batches)', par.clean, JSON.stringify(par.companies.map(c => [c.company, c.entries, c.batches])));
  ok('parity: counts per company', par.companies.find(c => c.company === 'main').entries.pg === 30 && par.companies.find(c => c.company === 'west-co').entries.pg === 6 && par.companies.find(c => c.company === 'east-co').entries.pg === 4);
  const again = await DB.backfill(A, st, {}, 1000);
  ok('backfill: running it again changes nothing', again.done && (await DB.parity(A, st)).clean);

  // ---- 4. Postgres reads give the same answers as Blobs
  const queriesToTry = [{}, { q: 'kingstown' }, { q: 'importer 2' }, { q: 'inv-9' }, { q: 'lodged' }, { month: '2026-10' }, { month: '2026-09', q: 'supplier' }, { status: 'lodged' }, { status: 'draft', size: '10', page: '1' },
    { size: '10', page: '2' }, { q: '100%' }, { q: 'pure_juice' }, { q: '%' }, { q: '_' }, { q: 'nothing-like-this' }, { month: '1999-01' }, { q: '113.37' }, { q: new Date().toISOString().slice(0, 10) }];
  for (const qq of queriesToTry) {
    const q = { q: '', page: '0', size: '50', ...qq };
    mode('dual'); const a = await call('list', null, q); mode('pg'); const b = await call('list', null, q);
    ok(`list ${JSON.stringify(qq)}: Postgres = Blobs`, sameList(a, b), JSON.stringify({ blobs: { total: a.total, ids: a.entries.map(x => x.id) }, pg: { total: b.total, ids: b.entries.map(x => x.id) } }));
  }
  for (const h of [OWNER, WEST, EAST]) {
    mode('dual'); const a = await call('list', null, { q: '', page: '0', size: '50' }, h); mode('pg'); const b = await call('list', null, { q: '', page: '0', size: '50' }, h);
    ok('each company: Postgres list = Blobs list', sameList(a, b));
  }
  mode('dual'); const s1 = await call('stats'); mode('pg'); const s2 = await call('stats');
  const canon = o => JSON.stringify(o, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v);
  ok('stats: Postgres = Blobs', canon(s1) === canon(s2), JSON.stringify([s1, s2]));
  mode('dual'); const g1 = await call('get', null, { id: ids[5] }); mode('pg'); const g2 = await call('get', null, { id: ids[5] });
  ok('get: byte-for-byte the same entry from both (key order kept)', JSON.stringify(g1) === JSON.stringify(g2) && g2.id === ids[5], JSON.stringify(g1).slice(0, 200) + ' | ' + JSON.stringify(g2).slice(0, 200));
  mode('dual'); const bl1 = await call('batchList'); mode('pg'); const bl2 = await call('batchList');
  ok('batch list: same from both', JSON.stringify(bl1) === JSON.stringify(bl2) && bl2.batches.length === 1, JSON.stringify([bl1, bl2]));
  // duplicate invoices: an entry whose invoice is already on another entry
  const dupDraft = { invoice: { number: 'PO-9', buyer: { name: 'Someone' } }, items: [] };
  mode('dual'); const d1 = await call('prepare', { draft: dupDraft, entryId: 'nope' }).catch(e => ({ e })); mode('pg'); const d2 = await call('prepare', { draft: dupDraft, entryId: 'nope' }).catch(e => ({ e }));
  ok('duplicate-invoice check: same answer from both', JSON.stringify(d1.dupes || d1.duplicates || null) === JSON.stringify(d2.dupes || d2.duplicates || null));

  // ---- 5. companies never see each other's rows in Postgres
  mode('pg');
  const westList = await call('list', null, { q: '', page: '0', size: '200' }, WEST), eastGet = await call('get', null, { id: westList.entries[0].id }, EAST);
  ok('isolation: one company lists only its own', westList.all === 6 && westList.entries.every(e => /Importer|Pure/.test(e.importer)));
  ok('isolation: one company cannot open another\'s entry by id', !eastGet.id, JSON.stringify(eastGet).slice(0, 120));
  ok('isolation: one company\'s search never finds another\'s', (await call('list', null, { q: 'importer', page: '0', size: '200' }, EAST)).all === 4);

  // ---- 6. working in pg mode: saves, Customs query, delete, batches — Blobs kept current all along
  const sv = await call('save', { entry: entry(31) }); await sleep(2);
  const q1 = await call('customsQuery', { id: sv.id, reason: 'Value looks low' });
  const qlist = await call('list', null, { q: '', status: 'query', page: '0', size: '50' });
  ok('pg mode: a Customs query shows under the query filter', qlist.entries.some(e => e.id === sv.id), JSON.stringify(q1).slice(0, 100));
  await call('deleteEntry', { id: ids[0] });
  ok('pg mode: delete removes it from Postgres and Blobs', !(await pg.query(`select 1 from gl_entry where id=$1`, [ids[0]])).rows.length && !mem.has('entries/' + ids[0]));
  const b2 = await call('batchSave', { batch: { name: 'Vessel 9', manifestRef: 'V9', houses: [] } });
  ok('pg mode: a new batch is in both', !!(await pg.query(`select 1 from gl_batch where id=$1`, [b2.id])).rows.length && mem.has('batches/' + b2.id));
  await call('batchDelete', { id: b2.id });
  ok('pg mode: batch delete removes it from both', !(await pg.query(`select 1 from gl_batch where id=$1`, [b2.id])).rows.length && !mem.has('batches/' + b2.id));

  // ---- 7. an entry only in Blobs (missed by a copy) still opens in pg mode, and is copied over on the spot
  const lost = { id: 'lostone1', created: '2026-11-01T00:00:00.000Z', updated: '2026-11-01T00:00:00.000Z', status: 'draft', draft: { invoice: { number: 'LOST-1' } } };
  mem.set('entries/lostone1', JSON.stringify(lost));
  const gl1 = await call('get', null, { id: 'lostone1' });
  ok('fallback: an entry only in Blobs still opens, and is then in Postgres', gl1.id === 'lostone1' && (await pg.query(`select 1 from gl_entry where id='lostone1'`)).rows.length === 1);
  mem.delete('entries/lostone1'); await pg.query(`delete from gl_entry where id='lostone1'`);

  // ---- 8. the copy never rolls back a newer save
  const fresh = await call('save', { entry: { ...entry(40), id: 'raceentry1' } }); await sleep(5);
  const older = JSON.parse(mem.get('entries/raceentry1')); older.updated = '2020-01-01T00:00:00.000Z'; older.draft.invoice.number = 'STALE';
  const sqlRun = async (t, p) => (await pg.query(t, p)).rows;
  // simulate the backfill reading an old copy after the live save
  const DBm = require('../netlify/functions/greenlane-db.js');
  mem.set('entries/raceentry1', JSON.stringify(older));
  await DBm.backfill(A, st, {}, 1000);
  const after = (await sqlRun(`select invoice from gl_entry where id='raceentry1'`))[0];
  ok('race: an older copy never overwrites a newer save in Postgres', after && after.invoice === 'INV-40', JSON.stringify(after));
  await call('save', { entry: { ...JSON.parse(mem.get('entries/raceentry1')), draft: entry(40).draft } });   // a real save puts both sides right
  ok('race: the next real save brings both sides back together', (await DB.parity(A, st)).clean, JSON.stringify((await DB.parity(A, st)).companies.map(c => c.entries)));

  // ---- 8b. an entry deleted while on Blobs only must not come back as a ghost after the next copy
  mode('blobs'); const gid = ids[3]; await call('deleteEntry', { id: gid });
  ok('ghost: deleted in Blobs only mode, still in Postgres (expected until the copy)', (await pg.query(`select 1 from gl_entry where id=$1`, [gid])).rows.length === 1);
  const midCopy = await call('save', { entry: entry(77) }); mode('dual');   // saved before the copy, in Blobs only (not yet in Postgres)
  let gc = { s: new Date(Date.now() + 1000).toISOString() }, gr; for (;;) { gr = await DB.backfill(A, st, gc, 1000); if (gr.done) break; gc = gr.cursor; }
  ok('ghost: the copy removes it from Postgres', !(await pg.query(`select 1 from gl_entry where id=$1`, [gid])).rows.length && gr.removed >= 1, JSON.stringify(gr));
  ok('ghost: and copies what was saved on Blobs only', (await pg.query(`select 1 from gl_entry where id=$1`, [midCopy.id])).rows.length === 1);
  const fresh2 = await call('save', { entry: entry(78) });   // saved while writing both, after the copy started: must never be removed
  let gc2 = { s: '2000-01-01T00:00:00.000Z' }; for (;;) { const r = await DB.backfill(A, st, gc2, 1000); if (r.done) break; gc2 = r.cursor; }
  ok('ghost: a copy never removes an entry saved after it started', (await pg.query(`select 1 from gl_entry where id=$1`, [fresh2.id])).rows.length === 1);
  ok('ghost: both sides agree afterwards', (await DB.parity(A, st)).clean, JSON.stringify((await DB.parity(A, st)).companies.map(c => [c.company, c.entries.nMissing, c.entries.nExtra])));

  // ---- 9. rolling back to Blobs loses nothing saved in pg mode
  mode('pg'); const late = await call('save', { entry: entry(50) }); await sleep(2);
  const pgList = await call('list', null, { q: '', page: '0', size: '200' });
  mode('blobs'); const blobList = await call('list', null, { q: '', page: '0', size: '200' });
  ok('rollback: everything saved while reading Postgres is in Blobs', blobList.entries.some(e => e.id === late.id) && sameList(pgList, blobList));

  // ---- 10. the owner controls
  mode(null);   // back to the real switch (stored in the store); no GL_DATABASE_URL in tests, so setMode refuses
  const wm = await call('adminDbMode', { mode: 'pg' }, {}, WEST);
  ok('owner only: a company admin cannot change the database mode', wm.status === 403);
  const bad = await call('adminDbMode', { mode: 'sideways' });
  ok('unknown mode refused', bad.status === 400);
  const stt = await call('adminDb');
  ok('status reports the connection and mode', stt.connected === true && ['blobs', 'dual', 'pg'].includes(stt.mode), JSON.stringify(stt));

  // ---- 11. the switch to Postgres is only allowed when Postgres holds everything (real store-backed switch)
  const realStore = gl.store(fakeStore), own = { email: 'owner', role: 'owner' };
  const rr = async m => DB.setMode(realStore, own, m);
  mem.delete('db/mode'); mem.delete('db/copy'); for (const k of [...mem.keys()]) if (k.startsWith('db/lag/')) mem.delete(k);
  ok('guard: straight from Blobs only to Postgres is refused', !!(await rr('pg')).error);
  ok('guard: Write both is allowed', (await rr('dual')).ok);
  ok('guard: Postgres refused before any copy', !!(await rr('pg')).error);
  let cc = {}; for (;;) { const r = await DB.backfill(A, realStore, cc, 1000); if (r.done) break; cc = r.cursor; }
  ok('guard: allowed after a full copy started while writing both', (await rr('pg')).ok, JSON.stringify(mem.get('db/copy')));
  ok('guard: back to Write both is always allowed (the safe rollback)', (await rr('dual')).ok);
  ok('guard: and returning to Postgres from there needs no new copy', (await rr('pg')).ok);
  ok('guard: Blobs only is allowed', (await rr('blobs')).ok);
  await rr('dual');
  ok('guard: after Blobs only, Postgres needs a fresh copy', !!(await rr('pg')).error);
  cc = {}; for (;;) { const r = await DB.backfill(A, realStore, cc, 1000); if (r.done) break; cc = r.cursor; }
  ok('guard: fresh copy done, Postgres allowed again', (await rr('pg')).ok);
  await rr('dual'); mem.set(`db/lag/main/${Date.now()}`, JSON.stringify({ error: 'x' }));
  ok('guard: a failed Postgres write blocks reading Postgres', /failed/.test((await rr('pg')).error || ''));
  cc = {}; for (;;) { const r = await DB.backfill(A, realStore, cc, 1000); if (r.done) break; cc = r.cursor; }
  ok('guard: a copy started after the failure clears it', (await rr('pg')).ok);
  const lateLag = `db/lag/main/${Date.now() + 60000}`; mem.set(lateLag, JSON.stringify({ error: 'after' }));   // a miss after the copy began
  await DB.backfill(A, realStore, { s: new Date().toISOString() }, 1000);
  ok("guard: a miss that happens after a copy starts is kept, not cleared", mem.has(lateLag));
  mem.delete(lateLag);

  console.log(out.join('\n')); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log(out.join('\n')); console.log('CRASH', e.stack); process.exit(1); });
