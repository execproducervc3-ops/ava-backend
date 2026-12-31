// Green Lane filing: where each house waybill stands, and the Outstanding list across every shipment.
// A house waybill is closed when its entry is lodged (entry file made, or re-lodged after a Customs query), when its
// Bill of Sight is paid and collected, or when someone marks it unclaimed or handed over. A batch (shipment) is Open
// while any of its house waybills isn't closed, and Closed when the last one closes.
const DAY = 86400000;

// stage: { key, label, closed, reason } for one house waybill
function stage(h) {
  if (h.closed && h.closed.how) {
    const L = { unclaimed: 'Unclaimed', handed: 'Handed over to Customs', collected: 'Collected' };
    return { key: h.closed.how, label: L[h.closed.how] || 'Closed', closed: true, reason: h.closed.note || '' };
  }
  if (h.lane === 'noentry') {
    const ne = h.ne || {};
    if (ne.paid && ne.collected) return { key: 'ne-done', label: 'Bill of Sight: collected', closed: true };
    if (ne.paid) return { key: 'ne-paid', label: 'Bill of Sight: paid, not collected', closed: false, reason: 'Waiting for the customer to collect' };
    if (ne.collected) return { key: 'ne-owed', label: 'Bill of Sight: collected, still owed', closed: false, reason: 'Charges not paid' };
    return { key: 'ne-waiting', label: 'Bill of Sight: waiting', closed: false, reason: 'Customer has not cleared it' };
  }
  switch (h.status) {
    case 'downloaded': return { key: 'lodged', label: 'Entry lodged', closed: true };
    case 'relodged': return { key: 'lodged', label: 'Re-lodged', closed: true };
    case 'query': return { key: 'query', label: 'Customs query', closed: false, reason: 'Customs queried the entry' };
    case 'amended': return { key: 'amended', label: 'Amended, not re-lodged', closed: false, reason: 'Re-lodge the amended entry' };
    case 'ready': return { key: 'ready', label: 'Entry ready, not lodged', closed: false, reason: 'Download and lodge the entry' };
    case 'stops': return { key: 'stops', label: 'Entry has stops', closed: false, reason: 'Fix the stops on the entry' };
    case 'draft': case 'invoice': return { key: 'started', label: 'Entry started', closed: false, reason: 'Finish the entry' };
    default: return h.entryId ? { key: 'started', label: 'Entry started', closed: false, reason: 'Finish the entry' }
      : { key: 'waiting', label: 'Needs invoice', closed: false, reason: 'No invoice from the customer' };
  }
}
// a batch's standing: open with n outstanding, or closed
function batchState(b) {
  const H = (b && b.houses) || [];
  const open = H.filter(h => !stage(h).closed).length;
  return { open, closed: H.length > 0 && open === 0 };
}
const bucket = d => d >= 60 ? '60+' : d >= 30 ? '30-59' : d >= 14 ? '14-29' : d >= 7 ? '7-13' : '0-6';

// every house waybill not yet closed, from every batch, oldest first
function outstanding(batches, now = Date.now()) {
  const rows = [], per = [], marked = [];
  for (const b of batches || []) {
    const since = Date.parse(b.arrived || b.created || b.updated) || now;
    let n = 0;
    for (const h of b.houses || []) {
      const s = stage(h);
      if (h.closed && ['unclaimed', 'handed'].includes(h.closed.how)) marked.push({ batchId: b.id, batch: b.name || b.manifestRef || '', key: h.key, bol: h.bol_reference, consignee: h.consignee || '', how: h.closed.how, label: s.label, note: h.closed.note || '', at: h.closed.at, by: h.closed.by || '', cleared: !!h.closed.cleared });
      if (s.closed) continue; n++;
      const days = Math.max(0, Math.floor((now - since) / DAY));
      rows.push({ batchId: b.id, batch: b.name || b.manifestRef || '', master: h.master_bol || '', key: h.key, bol: h.bol_reference, consignee: h.consignee || '', code: h.consignee_code || '',
        account: h.account || '', stage: s.key, label: s.label, reason: s.reason || '', days, bucket: bucket(days), entryId: h.entryId || '', lane: h.lane || '', assignee: h.assignee || '', since: new Date(since).toISOString() });
    }
    per.push({ id: b.id, name: b.name || b.manifestRef || '', houses: (b.houses || []).length, open: n });
  }
  rows.sort((a, b) => b.days - a.days || String(a.bol).localeCompare(String(b.bol)));
  const buckets = {}; for (const r of rows) buckets[r.bucket] = (buckets[r.bucket] || 0) + 1;
  marked.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { rows, buckets, total: rows.length, batches: per, marked };
}

// mark a house waybill unclaimed or handed over (closing it), or reopen it; only on the server copy of the batch
function closeHouse(b, key, how, note, by) {
  const h = (b.houses || []).find(x => String(x.key) === String(key)); if (!h) return { status: 404, error: 'No such waybill in this batch' };
  if (how === 'reopen') { delete h.closed; return { ok: true, house: h }; }
  if (!['unclaimed', 'handed'].includes(how)) return { status: 400, error: 'Mark it unclaimed or handed over' };
  if (stage(h).closed && !(h.closed && h.closed.how)) return { status: 409, error: 'This waybill is already finished' };
  const cleared = h.lane === 'noentry' ? !!(h.ne && h.ne.paid) : ['downloaded', 'relodged'].includes(h.status);
  h.closed = { how, at: new Date().toISOString(), by: by || '', note: String(note || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200), cleared };
  return { ok: true, house: h };
}

module.exports = { stage, batchState, outstanding, closeHouse, bucket };
