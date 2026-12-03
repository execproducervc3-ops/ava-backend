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
  'KINGSTOWN', 'MR', 'MRS', 'MS', 'MISS', 'DR', 'CO', 'ATTN', 'ATTENTION', 'SHIP', 'TO', 'SOLD', 'BILL', 'CUSTOMER', 'CONSIGNEE', 'VC', 'WI', 'BOX', 'PO']);
// "JOHN SMITH c/o Swift Pac": the customer is before the c/o
// initials are kept: "K JOHN" is not "S JOHN"
const words = s => norm(String(s ?? '').replace(/\b(c\s*\/\s*o|care of)\b.*$/i, '').replace(/\bp\.?\s*o\.?\s*box\b.*$/i, '')).split(' ').filter(w => w && !STOP.has(w) && !/^\d+$/.test(w));
const same = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) || (a.length === 1 && b.length > 1 && b[0] === a) || (b.length === 1 && a.length > 1 && a[0] === b);

// 0..1: how well two names agree, by their words in any order ("SMITH, JOHN A" = "John Smith")
function nameScore(a, b) {
  const A = words(a), B = words(b);
  if (!A.length || !B.length) return 0;
  // pair the words one to one (whole words first, then initials): "JOHN B JOHN" is JOHN JOHN with a middle initial, not JOHN BROWNE
  const used = new Array(B.length).fill(false), aHit = new Array(A.length).fill(false);
  const order = A.map((w, i) => i).sort((x, y) => (A[y].length > 1) - (A[x].length > 1));
  for (const i of order) { let j = B.findIndex((x, k) => !used[k] && x === A[i]); if (j < 0) j = B.findIndex((x, k) => !used[k] && same(A[i], x) && x.length > 1 === A[i].length > 1); if (j < 0) j = B.findIndex((x, k) => !used[k] && same(A[i], x));
    if (j >= 0) { used[j] = true; aHit[i] = true; } }
  const hit = aHit.filter(Boolean).length;
  if (!A.some((w, i) => w.length > 1 && aHit[i])) return 0;   // initials alone never match
  const allB = used.every(Boolean);                               // every word of the manifest's name is on the invoice
  const stray = A.some((w, i) => w.length > 1 && !aHit[i]);       // a whole word on the invoice that isn't in the manifest's name: maybe someone else
  const loneA = A.some((w, i) => w.length === 1 && !aHit[i]), loneB = B.some((x, k) => !used[k]);
  // an initial with nothing to pair while the other name has a word left over: different people ("K JOHN" / "S JOHN")
  if (loneA && loneB) return Math.min(0.5, 0.6 * hit / Math.min(A.length, B.length));
  if (!stray && allB && (hit >= 2 || B.length === 1 && A.length === 1)) return 1;
  const overlap = hit / Math.min(A.length, B.length), dice = 2 * hit / (A.length + B.length), sc = 0.6 * overlap + 0.4 * dice;
  // one shared word is never a full match ("JOHN" in "JOHN K STRANGER" is not "JOHN JOHN")
  return !stray && hit >= 2 ? Math.min(sc, 0.94) : Math.min(sc, 0.7);
}

const has = v => v !== null && v !== undefined && v !== '';
const inv = r => (r && r.invoice) || {};
const isInvoice = r => { const i = inv(r); return !!(i.number || (i.lines || []).length || (i.buyer && i.buyer.name) || has(i.total)); };
// a page that is only a waybill (ASYCUDA waybill, air waybill, bill of lading) adds a waybill to the batch instead
const isWaybillOnly = r => !!r && !isInvoice(r) && !!((r.manifest && r.manifest.bol_reference) || (r.transport && r.transport.number)) && !(r.permits || []).length && !(r.approvals || []).length;

// every number on a page that could be the waybill or the customer's code
function refsOf(r) {
  const i = inv(r), t = r.transport || {}, m = r.manifest || {};
  return [t.number, t.invoice_ref, m.bol_reference, m.master_bol, m.consignee_code, i.number, ...(i.references || []), (i.buyer || {}).account, (i.buyer || {}).address, (i.ship_to || {}).name, (i.ship_to || {}).address, i.packages]
    .filter(has).flatMap(v => [v, ...String(v).split(/[\s,;/]+/)]).map(key).filter(x => x.length >= 4);
}
// every name on a page that could be the customer's
function namesOf(r) {
  const i = inv(r), t = r.transport || {}, m = r.manifest || {};
  return [(i.buyer || {}).name, (i.buyer || {}).address, (i.ship_to || {}).name, t.consignee, m.consignee, ...(r.permits || []).map(p => p.importer), ...(r.approvals || []).map(a => a.beneficiary)].filter(has);
}

// Pages into documents: pages with the same invoice number are one invoice; a page with no number and no
// customer name follows the page before it (page 2 of 3); permits and certificates go with their importer.
function groupPages(reads) {
  const groups = []; let prev = null;
  reads.forEach((r, p) => {
    if (!r) { groups.push({ pages: [p], kind: 'unread' }); prev = null; return; }
    if (isWaybillOnly(r)) { groups.push({ pages: [p], kind: 'waybill' }); prev = null; return; }
    const n = key(inv(r).number), docs = groups.filter(g => g.kind === 'invoice' || g.kind === 'other');
    // the same invoice number from a different supplier, or for a different customer, is a different invoice
    const sel = norm((inv(r).seller || {}).name), who = namesOf(r)[0];
    const fits = x => !x.reads.some(y => { const s2 = norm((inv(y).seller || {}).name), w2 = namesOf(y)[0]; return (sel && s2 && sel !== s2) || (who && w2 && nameScore(who, w2) < 0.5); });
    let g = n ? docs.find(x => x.number === n && fits(x)) : null;
    const last = prev;   // the group of the page just before this one in the pile
    if (!g && !n && !namesOf(r).length && !refsOf(r).length && last && (last.kind === 'invoice' || last.kind === 'other')) { g = last; (g.byPlace = g.byPlace || []).push(g.pages.length); }
    if (!g && n && last && last.kind === 'invoice' && !last.number && !last.reads.some(x => namesOf(x).length)) { g = last; g.number = n; }   // the page before had no number: the start of this one
    if (!g) { g = { pages: [], reads: [], kind: isInvoice(r) ? 'invoice' : 'other', number: n }; groups.push(g); }
    if (isInvoice(r) && g.kind === 'other') g.kind = 'invoice';
    g.pages.push(p); g.reads.push(r); prev = g;
  });
  // A page joined only because it came next in the pile (no number, no name) could belong to anyone. Where the
  // invoice states its total, the lines must add up to it with that page in; if they don't, the page stands alone
  // for the operator to place, rather than putting another customer's goods in this entry.
  const out = [];
  for (const g of groups) {
    if (!g.byPlace || g.kind === 'waybill' || g.kind === 'unread') { out.push(g); continue; }
    const sum = rs => rs.reduce((s, r) => s + (inv(r).lines || []).reduce((a, l) => a + (Number(l.amount) || 0), 0), 0);
    const totals = g.reads.map(r => Number(inv(r).total)).filter(v => v > 0), total = totals.length ? totals[totals.length - 1] : null;
    // no stated total to check against: the page can't be vouched for, so it waits for the operator too
    if (total !== null && Math.abs(sum(g.reads) - total) <= Math.max(0.05, total * 0.001)) { out.push(g); continue; }
    const loose = new Set(g.byPlace), keep = { ...g, pages: [], reads: [], byPlace: null };
    g.pages.forEach((p, i) => { if (loose.has(i)) out.push({ pages: [p], reads: [g.reads[i]], kind: 'loose', number: '' }); else { keep.pages.push(p); keep.reads.push(g.reads[i]); } });
    out.push(keep);
  }
  return out.sort((a, b) => a.pages[0] - b.pages[0]);
}

function scoreHouse(g, h) {
  const why = []; let s = 0;
  const refs = new Set(g.reads.flatMap(refsOf)), names = g.reads.flatMap(namesOf), hk = key(h.bol_reference || h.key);
  if (hk && [...refs].some(x => x === hk || (hk.length >= 6 && x.length >= 6 && (x.endsWith(hk) || hk.endsWith(x))))) { s += 100; why.push('waybill number on the document'); }
  const code = key(h.consignee_code);
  if (code && code.length >= 4 && refs.has(code)) { s += 60; why.push('customer code'); }
  // the customer's account / suite number with the forwarder: whoever bought the goods, it's on the ship-to
  const acct = key(h.account), dg = acct.replace(/\D/g, '');
  if (acct.length >= 3 && (refs.has(acct) || (dg.length >= 4 && dg !== acct && refs.has(dg)))) { s += 90; why.push('account number'); }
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
    if (g.kind === 'loose') return { pages: g.pages, kind: 'other', label: 'Invoice page with no invoice number or customer name', house: null, sure: false, candidates: [] };
    const sc = houses.map(h => scoreHouse(g, h)).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
    const [a, b] = sc, gap = a ? a.score - (b ? b.score : 0) : 0;
    // sure: the waybill number or customer code points to one waybill only, or the name fits one waybill clearly better than the rest
    const strong = a && (a.why.includes('waybill number on the document') || a.why.includes('customer code') || a.why.includes('account number'));
    const sure = !!a && ((strong && gap >= 40) || (a.score >= 45 && gap >= 15 && (strong || a.why.includes('customer name'))));
    return { pages: g.pages, kind: g.kind, label: label(g), house: sure ? a.key : null, how: a ? a.why.join(', ') : '', sure,
      candidates: sc.slice(0, 4).map(x => ({ key: x.key, score: x.score, why: x.why.join(', ') })) };
  });
  return { groups };
}

module.exports = { matchDrop, nameScore, groupPages };
