// Batch drop: the operator drops a pile of invoice photos on a batch and each one goes to the entry of the
// customer it belongs to. This module groups the pages into documents and finds each document's waybill.
//
//   matchDrop(reads, houses) -> { groups: [{ pages, kind, label, house, how, sure, candidates }] }
//
// reads:  what the reader returned for each dropped file, in the order dropped (null for a failed read)
// houses: the batch's waybills ({ key, bol_reference, consignee, consignee_code, exporter, gross_kg, entryId, invoice })
//
// A document goes to a waybill on its own only when the evidence is clear: the waybill number printed on it,
// the customer's code, or a customer name that fits one waybill much better than any other. Anything less is
// left for the operator to pick, with the likeliest waybills offered first.

const key = s => String(s ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
const norm = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
// words that say nothing about who the customer is
const STOP = new Set(['LTD', 'LIMITED', 'INC', 'INCORPORATED', 'CO', 'COMPANY', 'CORP', 'CORPORATION', 'LLC', 'THE', 'AND', 'OF', 'FOR', 'SVG', 'ST', 'SAINT', 'VINCENT', 'GRENADINES',
  'KINGSTOWN', 'MR', 'MRS', 'MS', 'MISS', 'DR', 'C', 'O', 'CO', 'ATTN', 'ATTENTION', 'SHIP', 'TO', 'SOLD', 'BILL', 'CUSTOMER', 'CONSIGNEE', 'VC', 'WI', 'BOX', 'PO', 'P']);
const words = s => norm(s).split(' ').filter(w => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));
const same = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

// 0..1: how well two names agree, by their words in any order ("SMITH, JOHN A" = "John Smith")
function nameScore(a, b) {
  const A = [...new Set(words(a))], B = [...new Set(words(b))];
  if (!A.length || !B.length) return 0;
  const hit = A.filter(w => B.some(x => same(w, x))).length;
  if (!hit) return 0;
  const overlap = hit / Math.min(A.length, B.length), dice = 2 * hit / (A.length + B.length);
  return 0.6 * overlap + 0.4 * dice;
}

const has = v => v !== null && v !== undefined && v !== '';
const inv = r => (r && r.invoice) || {};
const isInvoice = r => { const i = inv(r); return !!(i.number || (i.lines || []).length || (i.buyer && i.buyer.name) || has(i.total)); };
// a page that is only a waybill (ASYCUDA waybill, air waybill, bill of lading) adds a waybill to the batch instead
const isWaybillOnly = r => !!r && !isInvoice(r) && !!((r.manifest && r.manifest.bol_reference) || (r.transport && r.transport.number)) && !(r.permits || []).length && !(r.approvals || []).length;

// every number on a page that could be the waybill or the customer's code
function refsOf(r) {
  const i = inv(r), t = r.transport || {}, m = r.manifest || {};
  return [t.number, t.invoice_ref, m.bol_reference, m.master_bol, m.consignee_code, i.number, ...(i.references || []), (i.buyer || {}).account, (i.buyer || {}).address, i.packages]
    .filter(has).flatMap(v => [v, ...String(v).split(/[\s,;/]+/)]).map(key).filter(x => x.length >= 4);
}
// every name on a page that could be the customer's
function namesOf(r) {
  const i = inv(r), t = r.transport || {}, m = r.manifest || {};
  return [(i.buyer || {}).name, (i.buyer || {}).address, t.consignee, m.consignee, ...(r.permits || []).map(p => p.importer), ...(r.approvals || []).map(a => a.beneficiary)].filter(has);
}

// Pages into documents: pages with the same invoice number are one invoice; a page with no number and no
// customer name follows the page before it (page 2 of 3); permits and certificates go with their importer.
function groupPages(reads) {
  const groups = [];
  reads.forEach((r, p) => {
    if (!r) { groups.push({ pages: [p], kind: 'unread' }); return; }
    if (isWaybillOnly(r)) { groups.push({ pages: [p], kind: 'waybill' }); return; }
    const n = key(inv(r).number), docs = groups.filter(g => g.kind === 'invoice' || g.kind === 'other');
    let g = n ? docs.find(x => x.number === n) : null;
    const last = groups[groups.length - 1];
    if (!g && !n && !namesOf(r).length && !refsOf(r).length && last && (last.kind === 'invoice' || last.kind === 'other')) g = last;
    if (!g && n && last && last.kind === 'invoice' && !last.number && !last.reads.some(x => namesOf(x).length)) { g = last; g.number = n; }   // the page before had no number: the start of this one
    if (!g) { g = { pages: [], reads: [], kind: isInvoice(r) ? 'invoice' : 'other', number: n }; groups.push(g); }
    if (isInvoice(r) && g.kind === 'other') g.kind = 'invoice';
    g.pages.push(p); g.reads.push(r);
  });
  return groups;
}

function scoreHouse(g, h) {
  const why = []; let s = 0;
  const refs = new Set(g.reads.flatMap(refsOf)), names = g.reads.flatMap(namesOf), hk = key(h.bol_reference || h.key);
  if (hk && [...refs].some(x => x === hk || (hk.length >= 6 && x.length >= 6 && (x.endsWith(hk) || hk.endsWith(x))))) { s += 100; why.push('waybill number on the document'); }
  const code = key(h.consignee_code);
  if (code && code.length >= 4 && refs.has(code)) { s += 60; why.push('customer code'); }
  const nm = Math.max(0, ...names.map(n => nameScore(n, h.consignee)));
  if (nm >= 0.5) { s += Math.round(50 * nm); why.push(nm >= 0.95 ? 'customer name' : 'customer name (close)'); }
  const sellers = g.reads.map(r => (inv(r).seller || {}).name).filter(has);
  const ex = Math.max(0, ...sellers.map(n => nameScore(n, h.exporter)));
  if (ex >= 0.6 && s > 0) { s += 8; why.push('supplier is the shipper'); }
  const kg = Math.max(0, ...g.reads.map(r => Number(inv(r).gross_kg) || 0));
  if (kg > 0 && Number(h.gross_kg) > 0 && Math.abs(kg - h.gross_kg) / h.gross_kg <= 0.1 && s > 0) { s += 5; why.push('weight'); }
  if (s > 0 && !h.invoice) s += 3;     // between two waybills of one customer, the one still waiting for its invoice
  return { key: h.key, score: s, why };
}

function label(g) {
  const r = g.reads[0] || {}, i = inv(r), who = namesOf(r)[0] || '', from = (i.seller || {}).name || '';
  const pages = g.pages.length > 1 ? ` (${g.pages.length} pages)` : '';
  if (g.kind === 'invoice') return `Invoice ${i.number || 'with no number'}${from ? ' from ' + from : ''}${who ? ' for ' + who : ''}${pages}`;
  const t = ((r.documents || [])[0] || {}).title || ((r.permits || [])[0] ? 'Permit ' + (r.permits[0].number || '') : 'Document');
  return `${t}${who ? ' for ' + who : ''}${pages}`;
}

function matchDrop(reads, houses) {
  reads = Array.isArray(reads) ? reads : []; houses = (Array.isArray(houses) ? houses : []).filter(h => h && h.key);
  const groups = groupPages(reads).map(g => {
    if (g.kind === 'unread') return { pages: g.pages, kind: 'unread', label: 'Could not be read', house: null, sure: false, candidates: [] };
    if (g.kind === 'waybill') return { pages: g.pages, kind: 'waybill', label: 'Waybill', house: null, sure: false, candidates: [] };
    const sc = houses.map(h => scoreHouse(g, h)).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
    const [a, b] = sc, gap = a ? a.score - (b ? b.score : 0) : 0;
    // sure: the waybill number or customer code points to one waybill only, or the name fits one waybill clearly better than the rest
    const strong = a && (a.why.includes('waybill number on the document') || a.why.includes('customer code'));
    const sure = !!a && ((strong && gap >= 40) || (a.score >= 45 && gap >= 15));
    return { pages: g.pages, kind: g.kind, label: label(g), house: sure ? a.key : null, how: a ? a.why.join(', ') : '', sure,
      candidates: sc.slice(0, 4).map(x => ({ key: x.key, score: x.score, why: x.why.join(', ') })) };
  });
  return { groups };
}

module.exports = { matchDrop, nameScore, groupPages };
