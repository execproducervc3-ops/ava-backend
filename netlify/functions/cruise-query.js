// Answers questions about cruise ship calls from the port schedule AVA keeps (see port-core.js / port_cruise_visits).
// Works from a month, a date range or a ship name; returns counts first, then a short list.
const { statusLabel } = require('./port-core.js');
const TZ = 'America/St_Vincent';
const LIST_CAP = 25;
const PIER = /cruise pier/i;                       // the Kingstown cruise piers (North and South); everything else is an anchorage

const when = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });   // YYYY-MM-DD in Saint Vincent time

function rangeOf({ month, from_date, to_date }, nowMs) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) {
    const [y, m] = month.split('-').map(Number), ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
    return { start: `${month}-01T00:00:00-04:00`, end: `${ny}-${String(nm).padStart(2, '0')}-01T00:00:00-04:00`, label: month };
  }
  if (ok(from_date)) {
    const to = ok(to_date) ? to_date : from_date;
    const e = new Date(`${to}T00:00:00-04:00`); e.setUTCDate(e.getUTCDate() + 1);
    return { start: `${from_date}T00:00:00-04:00`, end: e.toISOString(), label: from_date === to ? from_date : `${from_date} to ${to}` };
  }
  return { start: new Date(nowMs).toISOString(), end: new Date(nowMs + 30 * 86400000).toISOString(), label: 'the next 30 days' };
}

async function queryCruiseSchedule(supabase, opts = {}, nowMs = Date.now()) {
  const r = rangeOf(opts, nowMs);
  let q = supabase.from('port_cruise_visits').select('vessel, arrival, departure, berth, expected_guests, status')
    .is('removed_at', null).gte('arrival', r.start).lt('arrival', r.end).order('arrival', { ascending: true }).limit(1000);
  if (opts.vessel) q = q.ilike('vessel', `%${String(opts.vessel).replace(/[%,]/g, ' ').trim()}%`);
  const { data, error } = await q;
  if (error) {
    const missing = /port_cruise_visits|does not exist|schema cache/i.test(error.message || '');
    return { results: [], note: missing ? "AVA's cruise schedule isn't loaded yet." : "Couldn't read the cruise schedule just now." };
  }
  let rows = data || [];
  if (opts.kingstown_only) rows = rows.filter((v) => PIER.test(v.berth || ''));
  if (!rows.length) return { results: [], period: r.label, note: `No cruise ship calls are listed for ${r.label}${opts.vessel ? ' for that ship' : ''}${opts.kingstown_only ? ' at the Kingstown piers' : ''} in the Port Authority's public schedule.` };
  const byStatus = {}; rows.forEach((v) => { const l = statusLabel(v.status); byStatus[l] = (byStatus[l] || 0) + 1; });
  const pier = rows.filter((v) => PIER.test(v.berth || '')).length;
  const perDay = {}; rows.forEach((v) => { const d = dayOf(v.arrival); perDay[d] = (perDay[d] || 0) + 1; });
  const busiest = Object.entries(perDay).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  const big = rows.filter((v) => v.expected_guests != null).sort((a, b) => b.expected_guests - a.expected_guests)[0];
  return {
    period: r.label,
    summary: {
      total_calls: rows.length, at_kingstown_piers: pier, at_other_anchorages: rows.length - pier, by_status: byStatus,
      busiest_day: busiest && busiest[1] > 1 ? { date: busiest[0], calls: busiest[1] } : null,
      largest_ship: big ? { vessel: big.vessel, guests: big.expected_guests } : null,
    },
    results: rows.slice(0, LIST_CAP).map((v) => ({ vessel: v.vessel, arrives: when(v.arrival), departs: v.departure ? when(v.departure) : null, berth: v.berth || null, guests: v.expected_guests, status: statusLabel(v.status) })),
    more: Math.max(0, rows.length - LIST_CAP),
    note: 'From the Port Authority\'s public cruise schedule. Guest numbers are the ship\'s capacity, not a count of passengers coming ashore. Calls marked Requested are not yet confirmed and Conflicted means the schedule shows a clash, so any call can change.',
  };
}

const asText = (d) => {
  if (!d.summary) return d.note;
  const s = d.summary;
  const st = Object.entries(s.by_status).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ');
  return `Cruise calls for ${d.period}: ${s.total_calls} in all (${st}); ${s.at_kingstown_piers} at the Kingstown cruise piers and ${s.at_other_anchorages} at other anchorages (Bequia, Mayreau, Canouan, Tobago Cays and so on).`
    + (s.busiest_day ? ` Busiest day: ${s.busiest_day.date} with ${s.busiest_day.calls} calls.` : '')
    + (s.largest_ship ? ` Largest ship: ${s.largest_ship.vessel} (capacity ${s.largest_ship.guests}).` : '')
    + (d.results.length ? ' Calls: ' + d.results.map((v) => `${v.vessel}, ${v.arrives}${v.berth ? ' at ' + v.berth : ''}${v.guests ? ', up to ' + v.guests + ' guests' : ''}, ${v.status}`).join('; ') + (d.more ? `; and ${d.more} more.` : '.') : '')
    + ' ' + d.note;
};

module.exports = { queryCruiseSchedule, asText, rangeOf, PIER };
