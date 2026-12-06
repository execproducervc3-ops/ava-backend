// A month of Green Lane work by 5 companies at 8,000 entries a week each (~171,000 entries), through the real handler,
// with entries in Postgres (PGlite, the production schema) and Blobs (a stand-in). The cutover is played out mid-month:
// Blobs only -> Write both -> copy -> Read Postgres; a safe rollback (Write both) and back; an unsafe one (Blobs only),
// where the switch back must be refused until a fresh copy. Every read is checked against an independent model.
// Usage: node --max-old-space-size=6144 tests/fuzz-db-month.js [scale=1] [seed=1]
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'month-fuzz';
const fs = require('fs'), path = require('path');
const SCALE = Number(process.argv[2] || 1), SEED = Number(process.argv[3] || 1);
const COMPANIES = 5, PER_WEEK = 8000, DAYS = 30, PER_DAY = Math.max(5, Math.round(PER_WEEK / 7 * SCALE));
let seed = SEED >>> 0; const rnd = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)], chance = p => rnd() < p, int = (a, b) => a + Math.floor(rnd() * (b - a + 1));

// ---- a Blobs stand-in that lists by prefix without scanning every key
const mem = new Map(), buckets = new Map();
const bkey = k => k.split('/').slice(0, 3).join('/');
const put = (k, v) => { if (!mem.has(k)) { const b = bkey(k); if (!buckets.has(b)) buckets.set(b, new Set()); buckets.get(b).add(k); } mem.set(k, v); };
const drop = k => { if (mem.delete(k)) { const s = buckets.get(bkey(k)); if (s) s.delete(k); } };
const listKeys = prefix => { const parts = prefix.split('/'); const src = parts.length >= 4 ? (buckets.get(parts.slice(0, 3).join('/')) || []) : mem.keys(); return [...src].filter(k => k.startsWith(prefix)).sort(); };
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => put(k, JSON.stringify(v)), delete: async k => drop(k), list: async ({ prefix }) => ({ blobs: listKeys(prefix).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const A = require('../netlify/functions/greenlane-auth.js'), DB = require('../netlify/functions/greenlane-db.js');
const { handler } = require('../netlify/functions/greenlane.js');

// ---- checks and timings
let pass = 0, fail = 0; const fails = new Map();
const ok = (name, c, info = '') => { if (c) { pass++; return; } fail++; const f = fails.get(name) || { n: 0, first: info }; f.n++; fails.set(name, f); };
const T = {}; const time = (k, ms) => (T[k] = T[k] || []).push(ms);
const call = async (action, body, q, h) => {
  const t0 = performance.now(); const r = await handler({ httpMethod: body ? 'POST' : 'GET', queryStringParameters: { action, ...(q || {}) }, headers: h, body: body ? JSON.stringify(body) : null });
  time(action, performance.now() - t0); const j = JSON.parse(r.body);
  if (r.statusCode >= 500) ok(`no server errors (${action})`, false, j.error);
  return { status: r.statusCode, ...j };
};

// ---- what a company's people type
const FIRST = ['Marcus', 'Curtis', 'Andrea', 'Kelvin', 'Shonnette', 'Delroy', 'Tae', 'Sade', 'Ricardo', 'Tracie', 'Jomo', 'Keisha', 'Lennox', 'Camille', 'Desmond', 'Nadia', 'Orville', 'Pamela', 'Royston', 'Yolanda'];
const LAST = ['John', 'Matthews', 'Williams', 'Baptiste', 'Cumberbatch', 'DaSilva', 'Ollivierre', 'Browne', 'Samuel', 'Drayton', 'Gonsalves', 'Hadley', 'Ince', 'Jack', 'Providence', 'Quashie', 'Richards', 'Stapleton'];
const FIRMS = ['Kingstown Hardware', 'Bequia Imports', 'Reef Beverages', 'Layou Agro Supplies', 'Grenadine Motors', 'Harbour View Trading', 'Calliaqua Pharmacy', '100% Natural Juices', 'Bread_and_Butter Bakery', 'Mesopotamia Farms', 'Arnos Vale Electrical', 'Canouan Resorts'];
const SELLERS = ['Amazon.com Services LLC', 'Shein Distribution', 'Home Depot USA', 'Walmart Inc', 'Costco Wholesale', 'Massy Distribution', 'Tropical Shipping', 'AutoZone Parts', 'Best Buy', 'Office Depot'];
const DESC = ['Bread', 'Cheddar cheese', 'Beer 24 x 330ml', 'Rice 20kg', 'Car battery', 'LED bulbs', 'Phone case', 'Cement 42.5kg', 'Paint 1gal', 'Laptop', 'Shoes', 'Vitamins', 'Diapers', 'Tires 205/55R16'];
const CODES = ['19059090000', '04069000900', '22030010200', '10063000000', '85071000000', '85395000000', '39269090000', '25232900000', '32091000000', '84713000000'];
const BASE = Date.parse('2026-11-10T08:00:00Z');   // the month runs 10 Nov - 9 Dec, so it crosses a month end

function makeEntry(co, day, i, batch) {
  const n = int(1, 6), buyer = batch ? batch.consignee : (chance(0.35) ? pick(FIRMS) + ' Ltd' : `${pick(FIRST)} ${pick(LAST)}`);
  const inv = chance(0.02) && co.invoices.length ? pick(co.invoices) : `${pick(['SAE', 'SAS', 'INV', 'PO', 'AMZ'])}-${co.n}${String(day).padStart(2, '0')}${String(i).padStart(5, '0')}`;
  co.invoices.push(inv); if (co.invoices.length > 2000) co.invoices.shift();
  return {
    created: new Date(BASE + day * 864e5 + int(0, 10 * 3600) * 1000).toISOString(),
    totalDue: chance(0.08) ? null : Math.round(rnd() * 5e6) / 100, lane: chance(0.3) ? pick(['green', 'yellow', 'red']) : undefined,
    status: chance(0.7) ? 'draft' : chance(0.66) ? 'lodged' : 'assessed',
    draft: { invoice: { number: inv, currency: pick(['USD', 'XCD', 'GBP']), buyer: { name: buyer }, seller: { name: pick(SELLERS) },
      lines: Array.from({ length: n }, () => ({ description: pick(DESC), quantity: int(1, 40), amount: Math.round(rnd() * 90000) / 100 })) },
      transport: { kind: chance(0.5) ? 'awb' : 'bl', number: batch ? batch.bol : `${pick(['AWB', 'TOL', 'SPXT', 'MSCU'])}${int(100000, 999999)}` },
      items: Array.from({ length: n }, () => ({ code: pick(CODES) })) },
    ...(batch ? { batch: { id: batch.id, key: batch.key, name: batch.name, bol: batch.bol, consignee: batch.consignee }, batchStatus: chance(0.6) ? 'ready' : 'draft' } : {}),
  };
}
// the model's copy of one entry: what the list, search and stats should show
const recOf = (id, e, savedDate, code = '') => ({ id, created: e.created, savedDate, status: e.status || 'draft', lane: e.lane || null, total: e.totalDue ?? null,
  importer: (e.draft.invoice.buyer && e.draft.invoice.buyer.name) || (e.batch && e.batch.consignee) || '', supplier: (e.draft.invoice.seller || {}).name || '',
  invoice: e.draft.invoice.number || '', waybill: e.draft.transport.number || (e.batch && e.batch.bol) || '', batch: (e.batch && e.batch.name) || '', batchId: (e.batch && e.batch.id) || null,
  batchKey: (e.batch && e.batch.key) || null, code, lines: (e.draft.items || []).length });
const searchOf = r => [r.importer, r.supplier, r.invoice, r.waybill, r.batch, r.status, r.id, r.savedDate, r.total != null ? Number(r.total).toFixed(2) : ''].join(' ').toLowerCase();
const invKeys = inv => String(inv || '').split(' / ').map(x => x.replace(/[^A-Za-z0-9]/g, '').toUpperCase()).filter(Boolean);

(async () => {
  const t00 = Date.now();
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const pg = new PGlite({ extensions: { pg_trgm } });
  await pg.exec('create role anon; create role authenticated;');
  await pg.exec(fs.readFileSync(path.join(__dirname, '../tools/greenlane-db/schema.sql'), 'utf8'));
  DB._test.setSql(async (text, params) => (await pg.query(text, params)).rows);
  DB._test.setMode(null);   // the real, store-backed switch (with its guard)
  const st = gl.store(fakeStore), owner = { email: 'owner', role: 'owner' };
  const setMode = async m => DB.setMode(st, owner, m), copyAll = async () => { let c = {}, n = 0, removed = 0; for (;;) { const r = await DB.backfill(A, st, c, 400); n += r.copied; removed += r.removed; if (r.done) return { n, removed, failed: r.failed }; c = r.cursor; } };

  const cos = [];
  for (let n = 1; n <= COMPANIES; n++) {
    const id = `co-${n}`; await A.createOrg(st, { role: 'owner' }, { name: `Co ${n}`, plan: 'enterprise' });
    const u = await A.createUser(st, { role: 'owner' }, { org: id, email: `a${n}@co.test`, name: `Admin ${n}`, role: 'admin' }); const s = await A.signIn(st, `a${n}@co.test`, u.tempPassword);
    await call('password', { old: u.tempPassword, new: 'Correct-horse-9' }, null, { 'x-gl-session': s.token }); const s2 = await A.signIn(st, `a${n}@co.test`, 'Correct-horse-9');
    cos.push({ n, id, h: { 'x-gl-session': s2.token }, live: new Map(), batches: new Map(), invoices: [], saved: 0, deleted: 0 });
  }
  const liveIds = co => [...co.live.keys()];
  const today = () => new Date().toISOString().slice(0, 10);

  async function saveNew(co, day, i, batch) {
    const e = makeEntry(co, day, i, batch), r = await call('save', { entry: e }, null, co.h);
    if (!ok('save works', r.ok && r.id, JSON.stringify(r).slice(0, 200)) && !(r.ok && r.id)) return;
    co.live.set(r.id, recOf(r.id, e, today())); co.saved++;
    if (batch) co.batches.get(batch.id).houses.set(batch.key, r.id);
  }
  async function edit(co) {
    const id = pick(liveIds(co)); if (!id) return; const g = await call('get', null, { id }, co.h); if (!g.id) { ok('edit: entry opens', false, id); return; }
    g.totalDue = chance(0.1) ? null : Math.round(rnd() * 5e6) / 100; g.lane = chance(0.5) ? pick(['green', 'yellow', 'red']) : g.lane;
    if (!g.batch) g.status = pick(['draft', 'lodged', 'assessed']);
    const r = await call('save', { entry: g }, null, co.h); ok('edit saves', r.ok);
    const old = co.live.get(id); co.live.set(id, { ...recOf(id, g, today(), old.code), code: g.customs && g.customs.status === 'query' ? 'query' : '' });
  }
  async function customs(co) {
    const id = pick(liveIds(co)); if (!id) return; const rec = co.live.get(id);
    if (rec.code === 'query') { const r = await call('customsResolve', { id, how: pick(['amended', 'relodged']) }, null, co.h); ok('customs resolve', !r.error, r.error); rec.code = ''; }
    else { const r = await call('customsQuery', { id, reason: 'Value looks low' }, null, co.h); ok('customs query', !r.error, r.error); rec.code = 'query'; }
  }
  async function del(co) {
    const id = pick(liveIds(co)); if (!id) return; const rec = co.live.get(id);
    const r = await call('deleteEntry', { id }, null, co.h); ok('delete works', !r.error, r.error);
    co.live.delete(id); co.deleted++;
    if (rec.batchId && co.batches.has(rec.batchId)) co.batches.get(rec.batchId).houses.set(rec.batchKey, null);
  }
  async function delBatch(co) {
    const ids = [...co.batches.keys()]; if (!ids.length) return; const bid = pick(ids);
    const r = await call('batchDelete', { id: bid }, null, co.h); ok('batch delete works', r.ok, r.error);
    for (const [id, rec] of co.live) if (rec.batchId === bid) { co.live.delete(id); co.deleted++; }
    co.batches.delete(bid);
  }
  async function newBatch(co, day, size) {
    const houses = Array.from({ length: size }, (_, k) => ({ key: `h${k}`, bol_reference: `${pick(['AWB', 'SPXT'])}${int(100000, 999999)}`, consignee: chance(0.4) ? pick(FIRMS) + ' Ltd' : `${pick(FIRST)} ${pick(LAST)}` }));
    const name = `${pick(['Flight', 'Vessel'])} ${co.n}-${day}-${int(1, 99)}`;
    const r = await call('batchSave', { batch: { name, manifestRef: `M${day}${int(10, 99)}`, houses } }, null, co.h);
    if (!r.ok) { ok('batch save works', false, r.error); return null; }
    co.batches.set(r.id, { id: r.id, name, houses: new Map(houses.map(h => [h.key, null])) });
    return houses.map(h => ({ id: r.id, key: h.key, name, bol: h.bol_reference, consignee: h.consignee }));
  }

  // ---- the reads, each checked against the model
  function modelList(co, q) {
    const words = String(q.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    return [...co.live.values()].filter(r => (!q.month || r.created.slice(0, 7) === q.month) && (!q.status || r.status === q.status || r.code === q.status) && words.every(w => searchOf(r).includes(w)));
  }
  function randomQuery(co) {
    const recs = [...co.live.values()], r = recs.length ? pick(recs) : null, q = { page: String(chance(0.8) ? 0 : int(1, 3)), size: String(pick([10, 25, 50, 100, 200])) };
    const k = rnd();
    if (r && k < 0.25) q.q = pick(r.importer.split(' ')).toLowerCase();
    else if (r && k < 0.40) q.q = r.invoice.slice(0, int(4, r.invoice.length || 4));
    else if (r && k < 0.50) q.q = r.waybill;
    else if (r && k < 0.58) q.q = r.importer.split(' ').slice(0, 2).join(' ');
    else if (k < 0.62) q.q = pick(['100%', 'bread_and', '%', '_', 'natural', 'ltd']);
    if (chance(0.3)) q.month = pick(['2026-11', '2026-12']);
    if (chance(0.25)) q.status = pick(['draft', 'lodged', 'assessed', 'query']);
    return q;
  }
  async function checkList(co) {
    const q = randomQuery(co), r = await call('list', null, q, co.h), want = modelList(co, q);
    ok('list: total matches what was saved', r.total === want.length, `${JSON.stringify(q)} got ${r.total} want ${want.length}`);
    ok('list: all = every live entry', r.all === co.live.size, `${r.all} vs ${co.live.size}`);
    const size = Number(q.size), page = Number(q.page);
    ok('list: page size right', (r.entries || []).length === Math.max(0, Math.min(size, want.length - page * size)), `${(r.entries || []).length}`);
    for (let i = 0; i < (r.entries || []).length; i++) {
      const row = r.entries[i], m = co.live.get(row.id);
      if (!ok('list: only this company\'s live entries', !!m, row.id) && !m) continue;
      ok('list: newest first', i === 0 || String(r.entries[i - 1].updated) >= String(row.updated));
      ok('list: row shows the last save', row.importer === m.importer && row.invoice === m.invoice && row.waybill === m.waybill && row.status === m.status && (row.total ?? null) === (m.total ?? null) && (row.lane || null) === (m.lane || null) && row.batch === m.batch,
        JSON.stringify({ row, m }).slice(0, 300));
    }
  }
  async function checkGet(co) {
    const id = pick(liveIds(co)); if (!id) return; const m = co.live.get(id), g = await call('get', null, { id }, co.h);
    ok('get: opens the last save', g.id === id && g.draft.invoice.number === m.invoice && (g.totalDue ?? null) === (m.total ?? null) && (g.status || 'draft') === m.status && g.created === m.created && (g.lane || null) === (m.lane || null),
      JSON.stringify({ g: { id: g.id, inv: g.draft && g.draft.invoice.number, t: g.totalDue, s: g.status, l: g.lane }, m }).slice(0, 300));
    const other = pick(cos.filter(c => c !== co)), oid = pick(liveIds(other));
    if (oid) { const x = await call('get', null, { id: oid }, co.h); ok('isolation: another company\'s entry never opens', !x.id); }
  }
  async function checkStats(co) {
    const s = await call('stats', null, null, co.h), recs = [...co.live.values()], lanes = {};
    for (const r of recs) if (r.lane) lanes[r.lane] = (lanes[r.lane] || 0) + 1;
    ok('stats: counts match', s.entries === recs.length && s.lines === recs.reduce((a, r) => a + r.lines, 0) && JSON.stringify(Object.entries(s.lanes).sort()) === JSON.stringify(Object.entries(lanes).sort()), JSON.stringify({ s, want: recs.length }));
  }
  async function checkBatches(co) {
    const r = await call('batchList', null, null, co.h), want = [...co.batches.keys()].sort().reverse().slice(0, 100);
    ok('batches: the same 100 as the model', JSON.stringify((r.batches || []).map(b => b.id).sort()) === JSON.stringify([...want].sort()), `${(r.batches || []).length} vs ${want.length}`);
    for (const b of r.batches || []) { const m = co.batches.get(b.id); if (!m) continue;
      ok('batches: houses and started match', b.houses === m.houses.size && b.started === [...m.houses.values()].filter(Boolean).length, JSON.stringify({ b, houses: m.houses.size, started: [...m.houses.values()].filter(Boolean).length })); }
  }
  async function checkDupes(co) {
    const recs = [...co.live.values()]; if (!recs.length) return; const r = pick(recs), nums = invKeys(r.invoice).filter(n => n.length >= 3); if (!nums.length) return;
    const w = DB.wrap(A.scoped(st, co.id), co.id, st), got = await w.dupes(nums, 'not-an-entry');
    const want = recs.filter(x => invKeys(x.invoice).some(k => nums.includes(k)));
    ok('dupes: finds entries with the same invoice', got.length === Math.min(5, want.length) && got.every(g => want.some(x => x.id === g.id)), JSON.stringify({ got: got.length, want: want.length }));
  }

  // ---- the month
  const events = [];
  for (let day = 1; day <= DAYS; day++) {
    const td = Date.now();
    if (day === 3) { const a = await setMode('pg'); ok('cutover: Postgres refused straight from Blobs only', !!a.error); ok('cutover: Write both', (await setMode('dual')).ok);
      ok('cutover: Postgres refused before the copy', !!(await setMode('pg')).error); const c = await copyAll(); const p = await DB.parity(A, st);
      ok('cutover: parity clean after the copy', p.clean, JSON.stringify({ tallyOff: p.tallyOff, c: p.companies.map(x => [x.company, x.entries.nMissing, x.entries.nExtra, x.entries.nDiffer, x.batches.missing, x.batches.extra]) }));
      ok('cutover: Read Postgres allowed', (await setMode('pg')).ok); events.push(`day 3: cutover (copied ${c.n})`); }
    if (day === 12) { ok('safe rollback to Write both', (await setMode('dual')).ok); events.push('day 12: rolled back to Write both, read Blobs'); }
    if (day === 13) { ok('back to Postgres without a copy (writes never stopped)', (await setMode('pg')).ok); events.push('day 13: back to Read Postgres'); }
    if (day === 20) { ok('unsafe rollback to Blobs only', (await setMode('blobs')).ok); events.push('day 20: rolled back to Blobs only'); }
    if (day === 21) { ok('Write both', (await setMode('dual')).ok); ok('Postgres refused until a fresh copy (day 20 saves are missing)', !!(await setMode('pg')).error);
      const c = await copyAll(); const p = await DB.parity(A, st); ok('parity clean after the fresh copy', p.clean, JSON.stringify({ tallyOff: p.tallyOff, c: p.companies.map(x => [x.company, x.entries.nMissing, x.entries.nExtra, x.entries.nDiffer, x.batches.missing, x.batches.extra]) }));
      ok('Read Postgres allowed again', (await setMode('pg')).ok); events.push(`day 21: fresh copy (${c.n} copied, ${c.removed} deleted entries removed), back to Read Postgres`); }

    await Promise.all(cos.map(async co => {
      let made = 0;
      while (made < PER_DAY) {
        if (chance(0.4) && PER_DAY - made >= 10) { const hs = await newBatch(co, day, Math.min(int(20, 60), PER_DAY - made)); if (hs) for (const h of hs) { await saveNew(co, day, made++, h); } }
        else await saveNew(co, day, made++);
        if (chance(0.10)) await edit(co);
        if (chance(0.005)) await customs(co);
        if (chance(0.003)) await del(co);
        if (chance(0.02)) await checkList(co);
        if (chance(0.015)) await checkGet(co);
      }
      if (day % 7 === 0) await delBatch(co);
      for (let k = 0; k < 6; k++) await checkList(co);
      await checkStats(co); await checkBatches(co); await checkDupes(co); await checkGet(co);
    }));
    const mode = await DB.modeOf(st), total = cos.reduce((a, c) => a + c.live.size, 0);
    console.log(`day ${String(day).padStart(2)} · ${mode.padEnd(5)} · live entries ${String(total).padStart(6)} · ${((Date.now() - td) / 1000).toFixed(0)} s · checks ${pass} passed, ${fail} failed`);
  }

  // ---- the end of the month: both sides agree, everything is where it should be
  const p = await DB.parity(A, st);
  ok('month end: Blobs and Postgres agree for every company', p.clean, JSON.stringify(p.companies.map(x => [x.company, x.entries, x.batches])).slice(0, 600));
  for (const co of cos) {
    const n = (await pg.query(`select count(*)::int n from gl_entry where company=$1`, [co.id])).rows[0].n;
    ok('month end: Postgres holds exactly the live entries', n === co.live.size, `${co.id}: ${n} vs ${co.live.size}`);
  }
  const q = s => (T[s] || []).slice(-300).sort((a, b) => a - b), pct = (a, p) => a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1) : '-';
  console.log('\n' + events.join('\n'));
  console.log(`\nentries saved ${cos.reduce((a, c) => a + c.saved, 0)}, deleted ${cos.reduce((a, c) => a + c.deleted, 0)}, live ${cos.reduce((a, c) => a + c.live.size, 0)}, batches ${cos.reduce((a, c) => a + c.batches.size, 0)}`);
  console.log('handler time at month end (ms, last 300 calls, PGlite in-process): ' + ['list', 'get', 'save', 'stats', 'batchList'].map(k => `${k} p50 ${pct(q(k), .5)} p95 ${pct(q(k), .95)}`).join(' · '));
  for (const [name, f] of fails) console.log(`FAIL ${name} ×${f.n} — ${String(f.first).slice(0, 400)}`);
  console.log(`\n${pass} checks passed, ${fail} failed · ${((Date.now() - t00) / 60000).toFixed(1)} min`);
  console.log(fail ? 'FAILED' : 'ALL INVARIANTS HELD');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('CRASH', e.stack); process.exit(1); });
