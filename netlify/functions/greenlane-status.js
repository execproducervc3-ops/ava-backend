// Green Lane Entry API: Waybill Status v1 — each house waybill's stage, and the numbered feed of its changes.
//
// Stages (the contract's words): needs-invoice, started, ready, query, lodged, bos-waiting, bos-paid, collected, unclaimed,
// handed-over, reopened. They are read from the batch exactly as the Outstanding list reads them (greenlane-outstanding.js).
//
// The feed: every batch write goes through the company store (greenlane-db.js wrap.set), which calls record() with the batch
// before and after. A change of stage becomes a message with the next number (seq) for that company. Only companies with a
// connection key keep a feed, so nobody else pays for it. A feed hiccup never stops a broker's save.
//   apiseq/<org>                          { next }                       compare-and-set counter
//   apistatus/<org>/<bucket>/<seq 12>     { messages: [...] }            one write per batch save; bucket = floor(seq / 1000)
//   apiwb/<org>/<2 chars>                 { map: { WAYBILLKEY: batchId } } which batch holds a house waybill (compare-and-set)
const OUT = require('./greenlane-outstanding');

const FINISHED = new Set(['lodged', 'collected', 'unclaimed', 'handed-over']);
const BUCKET = 1000;
const pad = (n) => String(n).padStart(12, '0');

// One house waybill's stage, and a note where one helps.
function stageOf(h) {
  const s = OUT.stage(h || {});
  switch (s.key) {
    case 'unclaimed': return { stage: 'unclaimed', note: s.reason || '' };
    case 'handed': return { stage: 'handed-over', note: s.reason || '' };
    case 'collected': return { stage: 'collected', note: '' };
    case 'ne-waiting': return { stage: 'bos-waiting', note: '' };
    case 'ne-paid': return { stage: 'bos-paid', note: '' };
    case 'ne-owed': return { stage: 'collected', note: 'Collected; the Bill of Sight charges are still owed' };
    case 'ne-done': return { stage: 'collected', note: '' };
    case 'lodged': return { stage: 'lodged', note: h.status === 'relodged' ? 'Re-lodged after a Customs query' : '' };
    case 'query': return { stage: 'query', note: '' };
    case 'amended': return { stage: 'query', note: 'Amended, not yet re-lodged' };
    case 'ready': return { stage: 'ready', note: '' };
    case 'stops': case 'started': return { stage: 'started', note: '' };
    default: return { stage: 'needs-invoice', note: '' };
  }
}

// What the counter needs to know about money. Duty on an entry is what Green Lane worked out (EC$); whether it has been
// paid is settled in ASYCUDA, which Green Lane can't see yet, so paid is null there. A Bill of Sight is paid at Green Lane.
function money(h) {
  if (h.lane === 'noentry') {
    const ne = h.ne || {}, c = ne.customs || {};
    return { owed: c.assessed != null ? { amount: c.assessed, currency: 'XCD', for: 'bill-of-sight' } : null,
      paid: ne.paid ? { amount: ne.paid.amount, currency: 'XCD', at: ne.paid.at, method: ne.paid.method || '' } : null };
  }
  return { owed: h.totalDue != null && h.entryId ? { amount: h.totalDue, currency: 'XCD', for: 'duty' } : null, paid: null };
}

function waybillView(org, b, h) {
  const s = stageOf(h), m = money(h);
  const col = h.closed && h.closed.how === 'collected' ? { name: h.closed.note || '', at: h.closed.at } : (h.ne && h.ne.collected) ? { name: h.ne.collected.name || '', at: h.ne.collected.at } : null;
  return { format: 'waybill', version: 1, company: org, manifestId: (b.source && b.source.manifestId) || null, batchId: b.id, master: h.master_bol || '', waybill: h.bol_reference,
    consignee: h.consignee || '', suite: h.account || '', pieces: h.packages ?? null, kg: h.gross_kg ?? null, goods: h.description || '',
    stage: s.stage, finished: FINISHED.has(s.stage), note: s.note, billOfSight: h.lane === 'noentry', owed: m.owed, paid: m.paid, collected: col, updated: b.updated || null };
}

// ---------- does this company keep a feed (has it any connection key)? cached for a minute
const ACTIVE = new Map();
async function active(st, org) {
  const c = ACTIVE.get(org); if (c && Date.now() - c.at < 60e3) return c.on;
  let on = false; try { const idx = await st.get('apikeys/' + org); on = !!(idx && idx.rows && idx.rows.length); } catch (e) { on = false; }
  ACTIVE.set(org, { at: Date.now(), on }); return on;
}
const forget = (org) => ACTIVE.delete(org);

async function cas(st, k, fn, empty) {
  for (let i = 0; i < 10; i++) {
    const { data, etag } = await st.getMeta(k);
    const next = fn(data || empty);
    const r = await st.setIf(k, next, etag ? { etag } : {});
    if (r && r.modified) return next;
  }
  throw new Error('busy');
}

// The changes between two copies of a batch, as messages without numbers yet.
function changes(org, old, b, at) {
  const was = new Map(((old && old.houses) || []).map((h) => [h.key, stageOf(h)]));
  const msgs = [];
  for (const h of (b && b.houses) || []) {
    const now = stageOf(h), prev = was.get(h.key);
    if (prev && prev.stage === now.stage) continue;
    const base = { format: 'waybill-status', version: 1, at, company: org, manifestId: (b.source && b.source.manifestId) || null, batchId: b.id, master: h.master_bol || '', waybill: h.bol_reference };
    if (prev && FINISHED.has(prev.stage) && !FINISHED.has(now.stage)) msgs.push({ ...base, stage: 'reopened', note: `Was ${prev.stage}` });
    msgs.push({ ...base, stage: now.stage, note: now.note || ((h.closed && h.closed.note) || '') });
  }
  return msgs;
}

// Called by the company store after a batch is written (old = the copy before, or null).
async function record(st, org, old, b) {
  org = org || 'main';
  if (!b || !(await active(st, org))) return 0;
  const at = new Date().toISOString();
  // which batch holds each new house waybill, for looking one up by number
  const fresh = ((b.houses) || []).filter((h) => !((old && old.houses) || []).some((o) => o.key === h.key));
  const groups = {}; for (const h of fresh) { const g = String(h.key).slice(-2).padStart(2, '0'); (groups[g] || (groups[g] = [])).push(h.key); }
  for (const [g, keys] of Object.entries(groups)) await cas(st, `apiwb/${org}/${g}`, (d) => { const map = { ...(d.map || {}) }; for (const k of keys) map[k] = b.id; return { map }; }, { map: {} });
  const msgs = changes(org, old, b, at);
  if (!msgs.length) return 0;
  let first = 0;
  await cas(st, 'apiseq/' + org, (d) => { first = d.next || 1; return { next: first + msgs.length }; }, { next: 1 });
  msgs.forEach((m, i) => { m.seq = first + i; });
  await st.set(`apistatus/${org}/${Math.floor(first / BUCKET)}/${pad(first)}`, { messages: msgs });
  return msgs.length;
}

// Every message after seq, oldest first, up to limit. next = the seq to ask from next time.
async function feed(st, org, since, limit = 500) {
  since = Math.max(0, Math.floor(Number(since) || 0)); limit = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 500)));
  const top = ((await st.get('apiseq/' + org)) || {}).next || 1;   // the next number to be given out
  const msgs = [], last = Math.floor((top - 1) / BUCKET); let cut = false;
  for (let bk = Math.max(0, Math.floor((since + 1) / BUCKET) - 1); bk <= last; bk++) {   // a write can run past its bucket's end: start one back
    const keys = (await st.list(`apistatus/${org}/${bk}/`)).sort();
    for (const k of keys) {
      const c = await st.get(k); if (!c || !c.messages) continue;
      for (const m of c.messages) if (m.seq > since) msgs.push(m);
    }
    if (msgs.length >= limit && bk < last) { cut = true; break; }
  }
  msgs.sort((a, b) => a.seq - b.seq);
  const page = msgs.slice(0, limit);
  return { format: 'waybill-status-list', version: 1, messages: page, next: page.length ? page[page.length - 1].seq : since, more: msgs.length > limit || cut };
}

// Which batch holds a house waybill: the index, else a look through the latest batches.
async function findBatch(st, os, org, waybill) {
  const key = String(waybill || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); if (!key) return null;
  const g = key.slice(-2).padStart(2, '0');
  const idx = await st.get(`apiwb/${org}/${g}`).catch(() => null), bid = idx && idx.map && idx.map[key];
  if (bid) { const b = await os.get('batches/' + bid); const h = b && (b.houses || []).find((x) => x.key === key); if (h) return { b, h }; }
  const all = await os.batchesAll();
  for (let i = all.length - 1; i >= 0; i--) { const h = (all[i].houses || []).find((x) => x.key === key); if (h) return { b: all[i], h }; }
  return null;
}

module.exports = { stageOf, money, waybillView, record, feed, findBatch, changes, active, forget, FINISHED };
