// Green Lane entries database: entries and batches can live in Postgres (Supabase project "Green Lane") as well as,
// or instead of, Netlify Blobs. Everything else (documents, memory, rates, codes, trial and auth records) stays in Blobs.
//
// wrap(os, org, st) returns the company's store with entries/batches routed by the current mode:
//   blobs  - exactly as before: Blobs only (the default, and always when GL_DATABASE_URL is not set)
//   dual   - writes go to Blobs and Postgres; reads come from Blobs   (shadow-writing while Postgres fills up)
//   pg     - writes go to Blobs and Postgres; reads come from Postgres (Blobs kept current, so rolling back is instant)
// The mode is kept in the store (db/mode), set by Green Lane's owner from the Monitor, and picked up within seconds.
// A write only ever replaces a Postgres row with one at least as new (updated), so the backfill can never undo a live save.

const STATUS = require('./greenlane-status');
const MODES = ['blobs', 'dual', 'pg'];
const MODE_TTL = 15000;
let SQL = null, TEST_MODE = null, modeCache = { at: 0, mode: 'blobs' };

// ---------- connection
function sqlFn() {
  if (SQL) return SQL;
  const url = process.env.GL_DATABASE_URL;
  if (!url) return null;
  const m = require('postgres'), postgres = m.default || m;   // postgres v4 is an ES module
  // the Supabase pooler in transaction mode: no prepared statements, one connection per function instance
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);   // only the test server; Supabase always over TLS
  const client = postgres(url, { prepare: false, max: 1, idle_timeout: 20, connect_timeout: 10, ssl: local ? false : 'require' });
  SQL = (text, params = []) => client.unsafe(text, params);
  return SQL;
}

async function modeOf(st) {
  if (TEST_MODE) return TEST_MODE;
  if (!sqlFn()) return 'blobs';
  if (Date.now() - modeCache.at < MODE_TTL) return modeCache.mode;
  let m = 'blobs';
  try { const r = await st.get('db/mode'); if (r && MODES.includes(r.mode)) m = r.mode; } catch (e) {}
  modeCache = { at: Date.now(), mode: m };
  return m;
}
// Reading from Postgres is only allowed once Postgres is known to hold everything: writes to it have been on without a
// break since a full copy started. (Blobs only stops the Postgres writes, so coming back from it needs a fresh copy.)
async function setMode(st, who, mode) {
  if (!MODES.includes(mode)) return { error: 'Unknown mode' };
  if (mode !== 'blobs' && !sqlFn()) return { error: 'The database is not connected yet: set GL_DATABASE_URL on Netlify and redeploy.' };
  const now = new Date().toISOString(), cur = (await st.get('db/mode').catch(() => null)) || { mode: 'blobs' };
  const curOn = cur.mode === 'blobs' ? null : (cur.writesOnAt || cur.at);   // older records: writes on since the mode was set
  const writesOnAt = mode === 'blobs' ? null : (curOn || now);
  if (mode === 'pg' && cur.mode !== 'pg') {
    const copy = await st.get('db/copy').catch(() => null);
    if (!curOn) return { error: 'Switch to "Write both, read Blobs" first, then Copy everything, then read from Postgres.' };
    if ((await st.list('db/lag/').catch(() => [])).length) return { error: 'Some writes to Postgres failed since the last copy. Copy everything again, then read from Postgres.' };
    if (!copy || !copy.startedAt || copy.startedAt < curOn) return { error: 'Copy everything to Postgres first (writes have been going to both since ' + curOn.slice(0, 16).replace('T', ' ') + ' UTC, and no full copy has finished since then).' };
  }
  await st.set('db/mode', { mode, at: now, by: who.email || 'owner', writesOnAt });
  modeCache = { at: 0, mode: 'blobs' };
  return { ok: true, mode };
}

// ---------- rows: what the list shows, filters, sorts and searches (the same fields the Blobs index keys carried)
const iso = (v, fb) => { const d = new Date(v || fb || Date.now()); return isNaN(d) ? new Date().toISOString() : d.toISOString(); };
const num = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const invKeys = inv => String(inv || '').split(' / ').map(n => n.replace(/[^A-Za-z0-9]/g, '').toUpperCase()).filter(Boolean);
function rowOf(e) {
  const d = e.draft || {}, inv = d.invoice || {}, t = d.transport || {};
  const updated = iso(e.updated || e.created), created = iso(e.created || e.updated);
  const r = {
    id: e.id, created, updated, status: e.status || 'draft', code: e.customs && e.customs.status === 'query' ? 'query' : '',
    lane: e.lane || null, total: num(e.totalDue), lines: (d.items || []).length, changes: (e.customsChanges || []).length,
    importer: (inv.buyer && inv.buyer.name) || (e.batch && e.batch.consignee) || '', supplier: (inv.seller && inv.seller.name) || '',
    invoice: inv.number || '', waybill: t.number || (e.batch && e.batch.bol) || '', batch: (e.batch && e.batch.name) || '', batchId: (e.batch && e.batch.id) || null,
  };
  r.invoiceKeys = invKeys(r.invoice);
  r.search = [r.importer, r.supplier, r.invoice, r.waybill, r.batch, r.status, r.id, updated.slice(0, 10), r.total != null ? r.total.toFixed(2) : ''].join(' ').toLowerCase();
  return r;
}
// one Postgres row, as the Entries list returns it
const listRow = x => ({ id: x.id, updated: new Date(x.updated).toISOString(), status: x.status, lane: x.lane || null, total: num(x.total), changes: Number(x.changes) || 0,
  importer: x.importer, supplier: x.supplier, invoice: x.invoice, waybill: x.waybill, batch: x.batch_name });

// ---------- Postgres writes (never replace a newer row with an older one)
// JSON goes in as text and is cast in SQL: the postgres driver would otherwise JSON-encode it a second time.
async function pgPutEntry(sql, org, e) {
  const r = rowOf(e);
  await sql(`insert into gl_entry (company,id,created,updated,status,code,lane,total,lines,changes,importer,supplier,invoice,waybill,batch_name,batch_id,invoice_keys,search,data)
    values ($1,$2,$3::timestamptz,$4::timestamptz,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,array(select jsonb_array_elements_text(($17::text)::jsonb)),$18,($19::text)::json)
    on conflict (company,id) do update set created=excluded.created, updated=excluded.updated, status=excluded.status, code=excluded.code, lane=excluded.lane,
      total=excluded.total, lines=excluded.lines, changes=excluded.changes, importer=excluded.importer, supplier=excluded.supplier, invoice=excluded.invoice,
      waybill=excluded.waybill, batch_name=excluded.batch_name, batch_id=excluded.batch_id, invoice_keys=excluded.invoice_keys, search=excluded.search, data=excluded.data
    where gl_entry.updated <= excluded.updated`,
  [org, r.id, r.created, r.updated, r.status, r.code, r.lane, r.total, r.lines, r.changes, r.importer, r.supplier, r.invoice, r.waybill, r.batch, r.batchId,
    JSON.stringify(r.invoiceKeys), r.search, JSON.stringify(e)]);
}
async function pgPutBatch(sql, org, b) {
  const updated = iso(b.updated || b.created), created = iso(b.created || b.updated);
  await sql(`insert into gl_batch (company,id,created,updated,data) values ($1,$2,$3::timestamptz,$4::timestamptz,($5::text)::json)
    on conflict (company,id) do update set created=excluded.created, updated=excluded.updated, data=excluded.data where gl_batch.updated <= excluded.updated`,
  [org, b.id, created, updated, JSON.stringify(b)]);
}
const pgGet = async (sql, table, org, id) => { const r = await sql(`select data from ${table} where company=$1 and id=$2`, [org, id]); return r.length ? r[0].data : null; };
const pgDel = (sql, table, org, id) => sql(`delete from ${table} where company=$1 and id=$2`, [org, id]);

// ---------- Blobs index (unchanged from before: one small key per entry, the key itself carries the list row)
const IXF = ['id', 'updated', 'status', 'lane', 'total', 'lines', 'changes', 'importer', 'supplier', 'invoice', 'waybill', 'batch', 'code'];
const ixEnc = v => encodeURIComponent(String(v ?? '').slice(0, 40)).replace(/~/g, '%7E');
function ixRow(e) {
  const d = e.draft || {}, inv = d.invoice || {}, t = d.transport || {};
  return { id: e.id, updated: e.updated || e.created || '', status: e.status || 'draft', lane: e.lane || '', total: e.totalDue ?? '', lines: (d.items || []).length, changes: (e.customsChanges || []).length,
    importer: (inv.buyer && inv.buyer.name) || (e.batch && e.batch.consignee) || '', supplier: (inv.seller && inv.seller.name) || '', invoice: inv.number || '',
    waybill: t.number || (e.batch && e.batch.bol) || '', batch: (e.batch && e.batch.name) || '', code: e.customs && e.customs.status === 'query' ? 'query' : '' };
}
const ixKey = e => `ix/${String(e.created || e.updated || new Date().toISOString()).slice(0, 7)}/` + IXF.map(f => ixEnc(ixRow(e)[f])).join('~');
function ixParse(k) {
  const m = k.match(/^ix\/(\d{4}-\d{2})\/(.*)$/); if (!m) return null;
  const v = m[2].split('~').map(x => { try { return decodeURIComponent(x); } catch (e) { return x; } }), r = { month: m[1], key: k };
  IXF.forEach((f, i) => r[f] = v[i] ?? '');
  r.total = r.total === '' ? null : Number(r.total); r.lines = Number(r.lines) || 0; r.changes = Number(r.changes) || 0; r.lane = r.lane || null;
  return r;
}
async function blobPutEntry(os, e) {
  const k = ixKey(e);
  if (e._ix !== k) { await os.set(k, 1); if (e._ix) await os.del(e._ix).catch(() => {}); e._ix = k; }
  await os.set('entries/' + e.id, e);
}
async function blobRows(os) {
  if (!(await os.get('ix-ready'))) {
    const keys = await os.list('entries/');
    for (let i = 0; i < keys.length; i += 10) await Promise.all(keys.slice(i, i + 10).map(async k => { const e = await os.get(k); if (e && e.id) await blobPutEntry(os, e); }));
    await os.set('ix-ready', { at: new Date().toISOString(), n: keys.length });
  }
  const byId = new Map(), stale = [];
  for (const k of await os.list('ix/')) { const r = ixParse(k); if (!r) continue; const o = byId.get(r.id);
    if (!o) byId.set(r.id, r); else if (String(r.updated) > String(o.updated)) { stale.push(o.key); byId.set(r.id, r); } else stale.push(r.key); }
  for (const k of stale.slice(0, 20)) await os.del(k).catch(() => {});   // left over from two saves at the same moment
  return [...byId.values()];
}
function blobList(all, q) {
  const months = {};
  for (const r of all) months[r.month] = (months[r.month] || 0) + 1;
  const words = String(q.q || '').toLowerCase().split(/\s+/).filter(Boolean), month = String(q.month || ''), status = String(q.status || '');
  const rows = all.filter(r => (!month || r.month === month) && (!status || r.status === status || r.code === status) &&
    words.every(w => [r.importer, r.supplier, r.invoice, r.waybill, r.batch, r.status, r.id, String(r.updated).slice(0, 10), r.total != null ? Number(r.total).toFixed(2) : ''].join(' ').toLowerCase().includes(w)));
  rows.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  const size = Math.min(200, Math.max(10, Number(q.size) || 50)), page = Math.max(0, Number(q.page) || 0);
  return { entries: rows.slice(page * size, page * size + size).map(({ key, month, lines, code, ...r }) => r), total: rows.length, all: all.length, page, size,
    months: Object.entries(months).sort((a, b) => b[0].localeCompare(a[0])).map(([m, n]) => ({ month: m, n })) };
}

// ---------- Postgres reads
const likeEsc = w => '%' + w.replace(/[\\%_]/g, c => '\\' + c) + '%';
async function pgList(sql, org, q) {
  const words = String(q.q || '').toLowerCase().split(/\s+/).filter(Boolean), month = String(q.month || ''), status = String(q.status || '');
  const size = Math.min(200, Math.max(10, Number(q.size) || 50)), page = Math.max(0, Number(q.page) || 0);
  const where = ['company=$1'], p = [org];
  if (/^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number), next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    p.push(month + '-01T00:00:00Z', next + '-01T00:00:00Z'); where.push(`created >= $${p.length - 1}::timestamptz and created < $${p.length}::timestamptz`);
  } else if (month) where.push('false');
  if (status) { p.push(status); where.push(`(status=$${p.length} or code=$${p.length})`); }
  for (const w of words) { p.push(likeEsc(w)); where.push(`search like $${p.length} escape '\\'`); }
  const W = where.join(' and ');
  // the month picker and the totals come from the running tally (a few dozen rows, however many entries there are);
  // a count is only run when the search or status narrows the list
  const narrowed = words.length || status || (month && !/^\d{4}-\d{2}$/.test(month));
  const [tally, cnt, rows] = await Promise.all([
    sql(`select month m, sum(n)::int n from gl_tally where company=$1 group by month having sum(n) > 0 order by month desc`, [org]),
    narrowed ? sql(`select count(*)::int n from gl_entry where ${W}`, p) : null,
    sql(`select id,updated,status,lane,total,changes,importer,supplier,invoice,waybill,batch_name from gl_entry where ${W} order by updated desc, id desc limit ${size} offset ${page * size}`, p),
  ]);
  const all = tally.reduce((a, x) => a + x.n, 0), inMonth = month ? ((tally.find(x => x.m === month) || {}).n || 0) : all;
  return { entries: rows.map(listRow), total: narrowed ? cnt[0].n : inMonth, all, page, size, months: tally.map(x => ({ month: x.m, n: x.n })) };
}
async function pgStats(sql, org) {
  const t = await sql(`select lane, sum(n)::int n, sum(lines)::int l, sum(changes)::int c from gl_tally where company=$1 group by lane`, [org]);
  const s = { entries: 0, noEntry: 0, lanes: {}, linesChanged: 0, lines: 0 };
  for (const x of t) { if (x.lane === 'noentry') { s.noEntry += x.n; continue; } s.entries += x.n; s.lines += x.l; s.linesChanged += x.c; if (x.lane && x.n > 0) s.lanes[x.lane] = x.n; }
  return s;
}

// ---------- the wrapped store
// The duplicate-invoice check runs on every prepare: in Blobs mode its index rows are kept for 5 seconds per company.
const ROWS = new Map();
async function blobRowsCached(os, org) {
  const c = ROWS.get(org); if (c && Date.now() - c.at < 5000) return c.rows;
  const rows = await blobRows(os); ROWS.set(org, { at: Date.now(), rows }); return rows;
}
function wrap(os, org, st) {
  org = org || 'main';
  const kind = k => (k.startsWith('entries/') ? 'gl_entry' : k.startsWith('batches/') ? 'gl_batch' : null);
  const idOf = k => k.slice(k.indexOf('/') + 1);
  // a Postgres write: in dual mode a failure must not stop the broker (the backfill catches it up); in pg mode it must
  // A missed write is always recorded (the next full copy catches it up, and Postgres can't be read from until then)
  async function pgWrite(mode, fn) {
    const sql = sqlFn() || SQL; if (!sql) return;
    try { await fn(sql); } catch (e) {
      try { await st.set(`db/lag/${org}/${Date.now()}`, { error: String(e.message).slice(0, 200) }); } catch (x) {}
      if (mode === 'pg') throw e;
    }
  }
  const w = {
    raw: os,
    async get(k) {
      const t = kind(k), mode = await modeOf(st);
      if (!t || mode !== 'pg') return os.get(k);
      const sql = sqlFn() || SQL, v = await pgGet(sql, t, org, idOf(k));
      if (v) return v;
      const b = await os.get(k);   // not there yet (the backfill hasn't reached it): use Blobs, and copy it over
      if (b) { try { t === 'gl_entry' ? await pgPutEntry(sql, org, b) : await pgPutBatch(sql, org, b); } catch (e) {} }
      return b;
    },
    async set(k, v) {
      const t = kind(k);
      // the Entry API's status feed: only for companies with a connection key, and never in the way of the save
      let before; if (t === 'gl_batch') { try { before = (await STATUS.active(st, org)) ? await os.get(k) : undefined; } catch (e) { before = undefined; } }
      await os.set(k, v);
      if (t === 'gl_batch') { const mode = await modeOf(st); if (mode !== 'blobs') await pgWrite(mode, sql => pgPutBatch(sql, org, v)); }
      if (before !== undefined) { try { await STATUS.record(st, org, before, v); } catch (e) { try { await st.set(`apistatus-lag/${org}/${Date.now()}`, { batch: v && v.id, error: String(e.message).slice(0, 200) }); } catch (x) {} } }
    },
    async del(k) {
      const t = kind(k);
      if (t === 'gl_entry') { ROWS.delete(org); const e = await os.get(k); if (e && e._ix) await os.del(e._ix).catch(() => {}); }
      await os.del(k);
      if (t) { const mode = await modeOf(st); if (mode !== 'blobs') await pgWrite(mode, sql => pgDel(sql, t, org, idOf(k))); }
    },
    list: (pre) => os.list(pre),
    async putEntry(e) {
      await blobPutEntry(os, e); ROWS.delete(org);
      const mode = await modeOf(st); if (mode !== 'blobs') await pgWrite(mode, sql => pgPutEntry(sql, org, e));
    },
    // the Entries list: newest first, filtered and searched
    async listEntries(q) { return (await modeOf(st)) === 'pg' ? pgList(sqlFn() || SQL, org, q) : blobList(await blobRows(os), q); },
    async stats() {
      if ((await modeOf(st)) === 'pg') return pgStats(sqlFn() || SQL, org);
      const s = { entries: 0, noEntry: 0, lanes: {}, linesChanged: 0, lines: 0 };
      for (const r of await blobRows(os)) { if (r.lane === 'noentry') { s.noEntry++; continue; } s.entries++; if (r.lane) s.lanes[r.lane] = (s.lanes[r.lane] || 0) + 1; s.lines += r.lines; s.linesChanged += r.changes; }
      return s;
    },
    // other entries that already carry one of these invoice numbers
    async dupes(nums, entryId) {
      if ((await modeOf(st)) === 'pg') {
        // the invoice index first (materialized), then newest: a plain ORDER BY ... LIMIT would walk every entry by date
        const r = await (sqlFn() || SQL)(`with m as materialized (select id,invoice,importer,waybill,updated from gl_entry where company=$1 and invoice_keys && array(select jsonb_array_elements_text(($3::text)::jsonb)))
          select id,invoice,importer,waybill from m where id<>$2 order by updated desc limit 5`,
          [org, String(entryId || ''), JSON.stringify(nums)]);
        return r.map(x => ({ id: x.id, invoice: x.invoice, importer: x.importer, waybill: x.waybill }));
      }
      return (await blobRowsCached(os, org)).filter(r => r.id !== entryId && String(r.invoice || '').split(' / ').some(n => nums.includes(n.replace(/[^A-Za-z0-9]/g, '').toUpperCase())))
        .slice(0, 5).map(r => ({ id: r.id, invoice: r.invoice, importer: r.importer, waybill: r.waybill }));
    },
    // the latest 100 batches, whole
    async batchesAll() {
      if ((await modeOf(st)) === 'pg') return (await (sqlFn() || SQL)(`select data from gl_batch where company=$1 order by id collate "C" desc limit 100`, [org])).map(x => x.data).reverse();
      const out = []; for (const k of (await os.list('batches/')).slice(-100)) { const b = await os.get(k); if (b) out.push(b); }
      return out;
    },
  };
  return w;
}

// ---------- owner tools: copy everything across, and check the two sides agree
const scopedOf = (A, st, org) => A.scoped(st, org === 'main' ? null : org);
async function companies(A, st) { return (await A.listOrgs(st)).map(o => o.id); }

// Copies one slice of entries/batches from Blobs to Postgres. cursor = { c: company index, k: 'entries'|'batches', i: key index,
// s: when this copy started, f: failures so far }. Returns the next cursor, or done. Re-runnable: rows already newer in Postgres
// are left alone. At the end of each company's entries and batches, Postgres is made a true mirror: rows last saved before the
// copy started that are no longer in Blobs (deleted while on Blobs only) are removed, each one re-checked first.
async function backfill(A, st, cursor = {}, budget = 150) {
  const sql = sqlFn() || SQL; if (!sql) return { error: 'The database is not connected yet.' };
  const orgs = await companies(A, st); let { c = 0, k = 'entries', i = 0, s = new Date().toISOString(), f = 0 } = cursor, copied = 0, failed = 0, removed = 0;
  const listed = new Map();   // each company's keys are listed once per call, not once per slice
  while (c < orgs.length && budget > 0) {
    const org = orgs[c], os = scopedOf(A, st, org), lk = org + '|' + k;
    if (!listed.has(lk)) listed.set(lk, await os.list(k + '/'));
    const keys = listed.get(lk), slice = keys.slice(i, i + Math.min(budget, 25));
    if (!slice.length) {
      const table = k === 'entries' ? 'gl_entry' : 'gl_batch', have = new Set(keys.map(x => x.slice(k.length + 1)));
      for (const r of await sql(`select id from ${table} where company=$1 and updated < $2::timestamptz`, [org, s])) {
        if (have.has(r.id) || await os.get(k + '/' + r.id)) continue;
        await sql(`delete from ${table} where company=$1 and id=$2 and updated < $3::timestamptz`, [org, r.id, s]); removed++;
      }
      if (k === 'entries') { k = 'batches'; i = 0; } else { c++; k = 'entries'; i = 0; }
      continue;
    }
    const vals = await Promise.all(slice.map(x => os.get(x).catch(() => null)));
    for (const v of vals) {
      if (!v || !v.id) continue;
      try { k === 'entries' ? await pgPutEntry(sql, org, v) : await pgPutBatch(sql, org, v); copied++; } catch (e) { failed++; }
    }
    i += slice.length; budget -= slice.length;
  }
  const done = c >= orgs.length; f += failed;
  if (done && !f) {   // a full, clean copy: Postgres now holds everything saved before it started
    await sql(`select public.gl_tally_rebuild()`).catch(() => {});   // and the running tally is recounted from the entries
    await st.set('db/copy', { startedAt: s, at: new Date().toISOString() });
    const t0 = Date.parse(s);   // and catches up the writes missed before it started (later ones stay recorded)
    for (const x of await st.list('db/lag/').catch(() => [])) if (Number(x.split('/').pop()) <= t0) await st.del(x).catch(() => {});
  }
  return { ok: true, done, copied, removed, failed, cursor: done ? null : { c, k, i, s, f }, company: done ? null : orgs[c] };
}

// For each company: entries and batches in Blobs vs Postgres (by id and last saved).
async function parity(A, st) {
  const sql = sqlFn() || SQL; if (!sql) return { error: 'The database is not connected yet.' };
  const out = [];
  for (const org of await companies(A, st)) {
    const os = scopedOf(A, st, org);
    const blob = new Map((await blobRows(os)).map(r => [r.id, String(r.updated)]));
    const pg = new Map((await sql(`select id, updated from gl_entry where company=$1`, [org])).map(r => [r.id, new Date(r.updated).toISOString()]));
    const missing = [...blob.keys()].filter(id => !pg.has(id)), extra = [...pg.keys()].filter(id => !blob.has(id));
    const differ = [...blob.keys()].filter(id => pg.has(id) && pg.get(id) !== iso(blob.get(id)));
    const bb = new Set((await os.list('batches/')).map(x => x.slice(8))), pb = new Set((await sql(`select id from gl_batch where company=$1`, [org])).map(r => r.id));
    out.push({ company: org, entries: { blobs: blob.size, pg: pg.size, missing: missing.slice(0, 10), extra: extra.slice(0, 10), differ: differ.slice(0, 10), nMissing: missing.length, nExtra: extra.length, nDiffer: differ.length },
      batches: { blobs: bb.size, pg: pb.size, missing: [...bb].filter(x => !pb.has(x)).length, extra: [...pb].filter(x => !bb.has(x)).length } });
  }
  const tl = await sql(`select coalesce(a.company,b.company) company, a.n an, b.n bn, a.l al, b.l bl from
      (select company, count(*)::int n, coalesce(sum(lines),0)::int l from gl_entry group by company) a
      full join (select company, sum(n)::int n, sum(lines)::int l from gl_tally group by company having sum(n) <> 0 or sum(lines) <> 0) b on a.company = b.company`);
  const tallyOff = tl.filter(x => (x.an || 0) !== (x.bn || 0) || (x.al || 0) !== (x.bl || 0)).map(x => x.company);
  const clean = !tallyOff.length && out.every(o => !o.entries.nMissing && !o.entries.nExtra && !o.entries.nDiffer && !o.batches.missing && !o.batches.extra);
  return { ok: true, clean, tallyOff, companies: out };
}

async function status(st) {
  const connected = !!(sqlFn() || SQL);
  const m = (await st.get('db/mode').catch(() => null)) || null;
  const lag = connected ? (await st.list('db/lag/').catch(() => [])).length : 0;
  let rows = null;
  if (connected) { try { const r = await (sqlFn() || SQL)(`select (select count(*) from gl_entry)::int e, (select count(*) from gl_batch)::int b`); rows = { entries: r[0].e, batches: r[0].b }; } catch (e) { rows = { error: e.message }; } }
  const copy = await st.get('db/copy').catch(() => null);
  return { connected, mode: connected ? ((m && m.mode) || 'blobs') : 'blobs', setAt: m && m.at, setBy: m && m.by, writesOnAt: m && m.mode !== 'blobs' ? (m.writesOnAt || m.at) : null, lastCopy: copy, lag, rows };
}

module.exports = { sql: () => SQL || sqlFn(), wrap, setMode, modeOf, backfill, parity, status, rowOf, ixKey, MODES,
  _test: { setSql: f => { SQL = f; }, setMode: m => { TEST_MODE = m; modeCache = { at: 0, mode: 'blobs' }; } } };
