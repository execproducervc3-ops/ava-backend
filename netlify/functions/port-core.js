// Port schedule: pulls the public PortCall page of the Port Authority (svgpa.portcall.com) once a day and keeps
// (1) every cruise ship call with its booking id, (2) a log of what changed between pulls, and
// (3) the latest "in port" list and the next week of daily movements. Tables: see tools/sql/port-schedule.sql.
// The page itself loads these lists from a data address, so that is what is read here (a few small requests a day).
const BASE = 'https://svgpa.portcall.com/PortCallServer/portcall/app';
const PORT_ID = 1;                                   // Kingstown/Bequia
const TZ_OFFSET = '-04:00';                          // Saint Vincent, no daylight saving
const MOVEMENT_DAYS = 7;                             // today and the six days after
const UA = 'AVA-askvincy.com daily schedule check (contact: askvincy.com)';
const STATUS = { 0: 'Requested', 1: 'Booked', 3: 'Conflicted' };   // the page's own labels; anything else is shown as its number
const statusLabel = (n) => STATUS[n] || ('Status ' + n);
const MIN_VISITS = 50;                               // a list shorter than this is treated as a broken answer, not as "everything was cancelled"
const MAX_REMOVED_SHARE = 0.25;                      // more than this share vanishing at once is held back and reported instead of applied

// "2026-12-26T07:46:00-04:00" and the page's shorter "…-04" both read as a date
function iso(s) {
  if (!s || typeof s !== 'string') return null;
  const t = s.replace(/([+-]\d\d)$/, '$1:00');
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d.toISOString();
}
const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));
const text = (v) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s || null; };

function normalizeVisit(v) {
  if (!v || typeof v !== 'object') return null;
  const id = num(v.ReservationId), arrival = iso(v.Arrival), vessel = text(v.VesselName);
  if (id == null || !arrival || !vessel) return null;
  return {
    reservation_id: id, port_call_id: num(v.PortCallId), vessel, arrival,
    departure: iso(v.Deparature || v.Departure),               // the page spells it "Deparature"
    berth: text(v.BerthName), last_port: text(v.LastPortOfCall),
    length_m: v.Length && typeof v.Length === 'object' ? num(v.Length.Num) : null,
    expected_guests: num(v.ExpectedPassengerCount), status: num(v.ReservationStatus) == null ? 1 : num(v.ReservationStatus),
  };
}
// the answer is a list of ports, each with its CruiseVisits
function parseCruise(json) {
  const out = [], seen = new Set();
  for (const p of Array.isArray(json) ? json : []) {
    for (const v of (p && p.CruiseVisits) || []) {
      const r = normalizeVisit(v);
      if (r && !seen.has(r.reservation_id)) { seen.add(r.reservation_id); out.push(r); }
    }
  }
  return out;
}

// What changed for one booking, as small records the reviewer can read.
function changesFor(a, b) {
  const out = [];
  const same = (x, y) => (x == null && y == null) || x === y;
  if (a.status !== b.status) out.push({ kind: 'status', before: { status: statusLabel(a.status) }, after: { status: statusLabel(b.status) }, note: `${statusLabel(a.status)} to ${statusLabel(b.status)}` });
  if (!same(a.arrival, b.arrival) || !same(a.departure, b.departure)) out.push({ kind: 'time', before: { arrival: a.arrival, departure: a.departure }, after: { arrival: b.arrival, departure: b.departure }, note: 'arrival or departure time changed' });
  if (!same(a.berth, b.berth)) out.push({ kind: 'berth', before: { berth: a.berth }, after: { berth: b.berth }, note: `${a.berth || 'none'} to ${b.berth || 'none'}` });
  if (a.expected_guests != null && b.expected_guests != null && a.expected_guests !== b.expected_guests) out.push({ kind: 'guests', before: { guests: a.expected_guests }, after: { guests: b.expected_guests }, note: `${a.expected_guests} to ${b.expected_guests} guests` });
  if (a.vessel !== b.vessel) out.push({ kind: 'vessel', before: { vessel: a.vessel }, after: { vessel: b.vessel }, note: `${a.vessel} to ${b.vessel}` });
  return out;
}

// old: stored rows (with removed_at); fresh: the new list. Returns rows to write and changes to log.
function diffVisits(old, fresh, nowMs) {
  const oldById = new Map(old.map((r) => [Number(r.reservation_id), r]));
  const freshIds = new Set(fresh.map((r) => r.reservation_id));
  const changes = [], upserts = [];
  const nowIso = new Date(nowMs).toISOString();
  for (const f of fresh) {
    const o = oldById.get(f.reservation_id);
    if (!o) { upserts.push(Object.assign({}, f, { last_seen: nowIso, removed_at: null })); changes.push({ kind: 'new', reservation_id: f.reservation_id, vessel: f.vessel, arrival: f.arrival, berth: f.berth, before: null, after: { status: statusLabel(f.status), guests: f.expected_guests }, note: 'added to the schedule' }); continue; }
    const cs = changesFor(o, f);
    if (o.removed_at) changes.push({ kind: 'new', reservation_id: f.reservation_id, vessel: f.vessel, arrival: f.arrival, berth: f.berth, before: null, after: { status: statusLabel(f.status) }, note: 'back on the schedule' });
    cs.forEach((c) => changes.push(Object.assign({ reservation_id: f.reservation_id, vessel: f.vessel, arrival: f.arrival, berth: f.berth }, c)));
    upserts.push(Object.assign({}, f, { last_seen: nowIso, removed_at: null }));
  }
  // gone from the list before it happened (a call that has already arrived simply rolls off the list, which is not a cancellation)
  const gone = old.filter((r) => !r.removed_at && !freshIds.has(Number(r.reservation_id)) && new Date(r.arrival).getTime() > nowMs);
  const active = old.filter((r) => !r.removed_at && new Date(r.arrival).getTime() > nowMs).length;
  const heldBack = gone.length > Math.max(10, Math.floor(active * MAX_REMOVED_SHARE));
  const removed = heldBack ? [] : gone;
  removed.forEach((r) => changes.push({ kind: 'removed', reservation_id: Number(r.reservation_id), vessel: r.vessel, arrival: r.arrival, berth: r.berth, before: { status: statusLabel(r.status), guests: r.expected_guests }, after: null, note: 'no longer on the schedule' }));
  return { upserts, changes, removed: removed.map((r) => Number(r.reservation_id)), heldBack: heldBack ? gone.length : 0 };
}

const dayKey = (ms) => new Date(ms - 4 * 3600 * 1000).toISOString().slice(0, 10);    // the date in Saint Vincent

function compactMovements(json) {
  const out = [];
  for (const day of [json]) {
    for (const p of (day && day.Ports) || []) {
      for (const m of p.Movements || []) {
        const f = m.FromPoint || {}, t = m.ToPoint || {};
        out.push({ port_call_id: num(m.PortCallId), vessel: text(m.VesselName), type: text(m.Type),
          from_location: num(f.LocationId), from_departure: iso(f.Departure && f.Departure.Effective),
          to_location: num(t.LocationId), to_arrival: iso(t.Arrival && t.Arrival.Effective) });
      }
    }
  }
  return out;
}
function compactInPort(json) {
  const out = [];
  for (const p of Array.isArray(json) ? json : []) for (const v of (p && p.InPortVessels) || []) out.push({ port_call_id: num(v.PortCallId), vessel: text(v.VesselName), berth: text(v.BerthName), departure: iso(v.DepartureDate) });
  return out;
}

async function getJson(fetchFn, path) {
  const res = await fetchFn(BASE + path, { headers: { accept: 'application/json', 'user-agent': UA } });
  if (!res.ok) throw new Error('PortCall answered ' + res.status + ' for ' + path.split('?')[0]);
  return JSON.parse(await res.text());
}

// ------------------------------------------------------------- storage ---
function supabaseStore(db) {
  return {
    async loadVisits() {
      const out = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from('port_cruise_visits').select('*').order('reservation_id', { ascending: true }).range(from, from + 999);
        if (error) throw error;
        out.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      return out;
    },
    async saveVisits(rows) {
      for (let i = 0; i < rows.length; i += 200) {
        const { error } = await db.from('port_cruise_visits').upsert(rows.slice(i, i + 200), { onConflict: 'reservation_id' });
        if (error) throw error;
      }
    },
    async markRemoved(ids, nowIso) {
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await db.from('port_cruise_visits').update({ removed_at: nowIso }).in('reservation_id', ids.slice(i, i + 200));
        if (error) throw error;
      }
    },
    async addChanges(rows) {
      for (let i = 0; i < rows.length; i += 200) {
        const { error } = await db.from('port_changes').insert(rows.slice(i, i + 200));
        if (error) throw error;
      }
    },
    async saveSnapshot(key, data, nowIso) {
      const { error } = await db.from('port_snapshots').upsert({ key, data, fetched_at: nowIso }, { onConflict: 'key' });
      if (error) throw error;
    },
    async pruneMovements(beforeKey) {
      const { error } = await db.from('port_snapshots').delete().like('key', 'movements:%').lt('key', beforeKey);
      if (error) throw error;
    },
  };
}

// One run: pull everything, log what changed, keep the latest lists. Throws only if the cruise list itself can't be used;
// the smaller lists failing is reported in the summary and never undoes the rest.
async function runPort({ store, fetchFn, now }) {
  const nowMs = now == null ? Date.now() : now, nowIso = new Date(nowMs).toISOString();
  const cruise = await getJson(fetchFn, `/home/cruise/${PORT_ID}?isThisYear=false`);
  const fresh = parseCruise(cruise);
  if (fresh.length < MIN_VISITS) throw new Error(`PortCall's cruise list had only ${fresh.length} calls, so nothing was changed.`);
  const old = await store.loadVisits();
  const summary = { visits: fresh.length, baseline: false, changes: {}, held_back: 0, errors: [] };
  if (!old.length) {                                   // first run: everything is "new", so just record it without a change log
    await store.saveVisits(fresh.map((f) => Object.assign({}, f, { last_seen: nowIso, removed_at: null })));
    summary.baseline = true;
  } else {
    const d = diffVisits(old, fresh, nowMs);
    await store.saveVisits(d.upserts);
    if (d.removed.length) await store.markRemoved(d.removed, nowIso);
    if (d.changes.length) await store.addChanges(d.changes.map((c) => Object.assign({}, c, { seen_at: nowIso })));
    d.changes.forEach((c) => { summary.changes[c.kind] = (summary.changes[c.kind] || 0) + 1; });
    summary.held_back = d.heldBack;
    if (d.heldBack) summary.errors.push(`${d.heldBack} calls vanished at once; kept them, check the page`);
  }
  try { const ip = compactInPort(await getJson(fetchFn, `/home/inport/${PORT_ID}`)); await store.saveSnapshot('inport', ip, nowIso); summary.in_port = ip.length; }
  catch (e) { summary.errors.push('in port: ' + e.message); }
  summary.movement_days = 0;
  for (let i = 0; i < MOVEMENT_DAYS; i++) {
    const key = dayKey(nowMs + i * 86400000);
    try {
      const m = compactMovements(await getJson(fetchFn, `/home/movements/${PORT_ID}?date=${encodeURIComponent(key + 'T00:00:00' + TZ_OFFSET)}`));
      await store.saveSnapshot('movements:' + key, m, nowIso); summary.movement_days++;
    } catch (e) { summary.errors.push('movements ' + key + ': ' + e.message); }
  }
  try { await store.pruneMovements('movements:' + dayKey(nowMs - 14 * 86400000)); } catch (e) { summary.errors.push('tidy: ' + e.message); }
  await store.saveSnapshot('last_run', summary, nowIso);
  return summary;
}

module.exports = { runPort, supabaseStore, parseCruise, normalizeVisit, diffVisits, changesFor, compactMovements, compactInPort, iso, statusLabel, dayKey, BASE, STATUS, MIN_VISITS };
