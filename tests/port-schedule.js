// The daily pull of the Port Authority's public schedule: reading it, logging what changed, and the admin API.
// Fixtures follow the real PortCall answers (field names, the "Deparature" spelling, "-04" and "-04:00" offsets, null guests and last ports).
// Run: node tests/port-schedule.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
let pass = 0, fail = 0;
const ok = (n, c, info = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' - ' + String(info).slice(0, 220) : ''}`); };

// ---- in-memory database that understands the calls the code makes
const tables = {};
const T = (n) => tables[n] || (tables[n] = []);
let missing = false;
function builder(name) {
  const rows = () => T(name);
  const f = []; let lim = 1e9, ord = null, mode = 'select', patch = null, range = null;
  const match = (r) => f.every(([op, c, v]) => op === 'eq' ? r[c] === v : op === 'gte' ? r[c] >= v : op === 'lte' ? r[c] <= v : op === 'lt' ? r[c] < v : op === 'is' ? (r[c] == null) === (v === null) : op === 'in' ? v.includes(r[c]) : op === 'like' ? new RegExp('^' + v.replace(/%/g, '.*') + '$').test(r[c]) : true);
  const run = () => {
    if (missing && /^port_/.test(name)) return { data: null, error: { message: 'relation "' + name + '" does not exist' } };
    if (mode === 'update') { rows().filter(match).forEach((r) => Object.assign(r, patch)); return { data: null, error: null }; }
    if (mode === 'delete') { tables[name] = rows().filter((r) => !match(r)); return { data: null, error: null }; }
    let d = rows().filter(match);
    if (ord) d = d.slice().sort((a, b) => (a[ord.c] > b[ord.c] ? 1 : a[ord.c] < b[ord.c] ? -1 : 0) * (ord.asc ? 1 : -1));
    if (range) d = d.slice(range[0], range[1] + 1);
    return { data: d.slice(0, lim), error: null };
  };
  const q = {
    select() { return q; }, order(c, o) { ord = { c, asc: !o || o.ascending !== false }; return q; }, limit(n) { lim = n; return q; }, range(a, b) { range = [a, b]; return q; },
    eq: (c, v) => (f.push(['eq', c, v]), q), gte: (c, v) => (f.push(['gte', c, v]), q), lte: (c, v) => (f.push(['lte', c, v]), q), lt: (c, v) => (f.push(['lt', c, v]), q),
    is: (c, v) => (f.push(['is', c, v]), q), in: (c, v) => (f.push(['in', c, v]), q), like: (c, v) => (f.push(['like', c, v]), q),
    update(p) { mode = 'update'; patch = p; return q; }, delete() { mode = 'delete'; return q; },
    maybeSingle: async () => { const r = run(); return { data: (r.data || [])[0] || null, error: r.error }; },
    upsert(r, o = {}) { if (missing && /^port_/.test(name)) return Promise.resolve({ error: { message: 'relation "' + name + '" does not exist' } }); const key = o.onConflict;
      [].concat(r).forEach((x) => { const i = key ? rows().findIndex((y) => y[key] === x[key]) : -1; if (i >= 0) Object.assign(rows()[i], x); else rows().push(Object.assign({}, x)); }); return Promise.resolve({ error: null }); },
    insert(r) { if (missing && /^port_/.test(name)) return Promise.resolve({ error: { message: 'relation "' + name + '" does not exist' } }); [].concat(r).forEach((x) => rows().push(Object.assign({ id: rows().length + 1 }, x))); return Promise.resolve({ error: null }); },
    then: (res, rej) => Promise.resolve(run()).then(res, rej),
  };
  return q;
}
const db = { from: builder };
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => db } };

const P = require('../netlify/functions/port-core.js');
const NOW = Date.parse('2026-12-26T18:00:00Z');   // 14:00 in Saint Vincent

// ---- fixtures
const visit = (n, o = {}) => Object.assign({
  ReservationId: 1000 + n, PortCallId: 500 + n, VesselName: 'SHIP ' + n,
  Arrival: new Date(NOW + (n + 1) * 86400000).toISOString().replace(/\.\d+Z$/, '-04:00'),
  Deparature: new Date(NOW + (n + 1) * 86400000 + 10 * 3600000).toISOString().replace(/\.\d+Z$/, '-04:00'),
  BerthName: n % 3 ? 'Cruise Pier North' : 'Bequia Cruise 1', LastPortOfCall: n % 2 ? 'Barbados' : null,
  Length: { Num: 200 + n, UOM: 'm' }, ExpectedPassengerCount: 1000 + n, ReservationStatus: 1,
}, o);
const cruise = (list) => [{ PortId: 1, PortName: 'Kingstown/Bequia', CruiseVisits: list }];
const base = () => Array.from({ length: 70 }, (_, i) => visit(i));
const movementDay = { Date: '2026-12-26T00:00:00-04', Ports: [{ PortId: 1, PortName: 'Kingstown/Bequia', Movements: [
  { FromPointId: 1, FromPoint: { LocationId: 1, Departure: { Estimated: '2026-12-26T07:00:00-04', Effective: '2026-12-26T07:00:00-04' }, Arrival: { Effective: null } }, ToPointId: 2, ToPoint: { LocationId: 3, Arrival: { Effective: '2026-12-26T07:30:00-04' } }, PortCallId: 565, Type: 'in', VesselName: 'AIDABELLA' },
  { PortCallId: 565, Type: 'out', VesselName: 'AIDABELLA', FromPoint: { LocationId: 3, Departure: { Effective: '2026-12-26T18:00:00-04' } }, ToPoint: null }] }] };
const inport = [{ PortName: 'Kingstown/Bequia', InPortVessels: [{ PortCallId: 565, VesselName: 'AIDABELLA', BerthName: 'Cruise Pier North', DepartureDate: '2026-12-26T18:00:00-04:00' }, { PortCallId: 961, VesselName: 'MARIA M', BerthName: 'Port Kingstown North', DepartureDate: '2025-02-19T14:00:00-04:00' }] }];
let feed = { cruise: cruise(base()), fail: new Set() };
const calls = [];
const fetchFn = async (url, opts) => {
  calls.push({ url, opts });
  const path = url.replace(P.BASE, '').split('?')[0];
  const hit = [...feed.fail].find((p) => url.includes(p));
  if (hit) return { ok: false, status: 500, text: async () => '' };
  const body = path.startsWith('/home/cruise') ? feed.cruise : path.startsWith('/home/inport') ? inport : path.startsWith('/home/movements') ? movementDay : null;
  return { ok: !!body, status: body ? 200 : 404, text: async () => JSON.stringify(body) };
};
const store = P.supabaseStore(db);
const run = (now = NOW) => P.runPort({ store, fetchFn, now });
const visits = () => T('port_cruise_visits'), changes = () => T('port_changes');

(async () => {
  // --- reading
  const v = P.normalizeVisit({ ReservationId: 7, PortCallId: 1, VesselName: '  ROYAL  CLIPPER ', Arrival: '2026-12-27T12:00:00-04', Deparature: '2026-12-27T17:00:00-04:00', BerthName: 'Union Island', LastPortOfCall: null, Length: { Num: 133.74, UOM: 'm' }, ExpectedPassengerCount: null, ReservationStatus: 3 });
  ok('the page\'s "Deparature" spelling and the short -04 offset are read', v.departure === '2026-12-27T21:00:00.000Z' && v.arrival === '2026-12-27T16:00:00.000Z', JSON.stringify(v));
  ok('names are tidied, missing guests and last port stay empty', v.vessel === 'ROYAL CLIPPER' && v.expected_guests === null && v.last_port === null && v.length_m === 133.74);
  ok('status codes use the page\'s words', P.statusLabel(0) === 'Requested' && P.statusLabel(1) === 'Booked' && P.statusLabel(3) === 'Conflicted' && P.statusLabel(2) === 'Status 2');
  ok('a row with no id, name or date is skipped', P.parseCruise(cruise([{ VesselName: 'X', Arrival: '2026-12-27T12:00:00-04:00' }, { ReservationId: 1, VesselName: 'Y' }, visit(1)])).length === 1);
  ok('the same booking listed twice is kept once', P.parseCruise(cruise([visit(1), visit(1)])).length === 1);

  // --- first pull
  let s = await run();
  ok('first pull stores every call as the starting point, with no change log', s.baseline && visits().length === 70 && changes().length === 0, JSON.stringify(s));
  ok('the in-port list and 7 days of movements are kept', T('port_snapshots').some((r) => r.key === 'inport' && r.data.length === 2) && T('port_snapshots').filter((r) => /^movements:/.test(r.key)).length === 7 && s.movement_days === 7, JSON.stringify(s));
  ok('movement keys are Saint Vincent dates', T('port_snapshots').some((r) => r.key === 'movements:2026-12-26') && T('port_snapshots').some((r) => r.key === 'movements:2027-01-01'));
  const mv = T('port_snapshots').find((r) => r.key === 'movements:2026-12-26').data;
  ok('movements are kept in a compact form', mv.length === 2 && mv[0].vessel === 'AIDABELLA' && mv[0].type === 'in' && mv[0].to_arrival === '2026-12-26T11:30:00.000Z' && mv[1].to_location === null, JSON.stringify(mv[0]));
  ok('requests identify AVA and ask for JSON', calls.every((c) => /AVA/.test(c.opts.headers['user-agent']) && c.opts.headers.accept === 'application/json') && calls.length === 9, calls.length);

  // --- nothing changed
  const before = changes().length;
  s = await run(NOW + 86400000);
  ok('a second pull with nothing new logs nothing', changes().length === before && Object.keys(s.changes).length === 0 && !s.baseline, JSON.stringify(s));

  // --- real changes
  const list = base();
  list[3] = visit(3, { ReservationStatus: 3 });                                           // booked -> conflicted
  list[5] = visit(5, { Arrival: new Date(NOW + 6 * 86400000 + 3600000).toISOString().replace(/\.\d+Z$/, '-04:00') });   // an hour later
  list[7] = visit(7, { BerthName: 'Cruise Pier South' });
  list[9] = visit(9, { ExpectedPassengerCount: 2500 });
  list[11] = visit(11, { VesselName: 'SHIP ELEVEN B' });
  list.splice(20, 1);                                                                     // call 20 disappears (in the future)
  list.push(visit(900, { ReservationStatus: 0 }));                                        // a new call
  feed.cruise = cruise(list);
  s = await run(NOW + 2 * 86400000);
  const kinds = Object.keys(s.changes).sort().join(',');
  ok('each kind of change is logged once per booking', kinds === 'berth,guests,new,removed,status,time,vessel' && Object.values(s.changes).every((n) => n === 1), JSON.stringify(s.changes));
  const stc = changes().find((c) => c.kind === 'status');
  ok('a status change says from what to what', stc.reservation_id === 1003 && stc.note === 'Booked to Conflicted' && stc.vessel === 'SHIP 3', JSON.stringify(stc));
  ok('a new call and its status are logged', changes().some((c) => c.kind === 'new' && c.reservation_id === 1900 && c.after.status === 'Requested'));
  ok('a dropped call is marked removed and kept for history', changes().some((c) => c.kind === 'removed' && c.reservation_id === 1020) && visits().find((r) => r.reservation_id === 1020).removed_at);
  ok('the changed booking keeps its id and takes the new values', visits().find((r) => r.reservation_id === 1007).berth === 'Cruise Pier South' && visits().find((r) => r.reservation_id === 1003).status === 3);

  // --- a dropped call that comes back
  feed.cruise = cruise(list.concat([visit(20)]));
  s = await run(NOW + 3 * 86400000);
  ok('a call that returns is logged as back on the schedule and its removal is cleared', s.changes.new === 1 && changes().some((c) => c.note === 'back on the schedule' && c.reservation_id === 1020) && !visits().find((r) => r.reservation_id === 1020).removed_at, JSON.stringify(s.changes));

  // --- calls whose date has passed just roll off: not "dropped"
  const later = NOW + 20 * 86400000;
  const kept = list.concat([visit(20)]).filter((x) => new Date(x.Arrival).getTime() > later);
  feed.cruise = cruise(kept.concat(Array.from({ length: 60 }, (_, i) => visit(300 + i, { Arrival: new Date(later + (i + 1) * 86400000).toISOString().replace(/\.\d+Z$/, '-04:00') }))));
  const n0 = changes().filter((c) => c.kind === 'removed').length;
  s = await run(later);
  ok('past calls rolling off the 18-month window are not reported as dropped', changes().filter((c) => c.kind === 'removed').length === n0, JSON.stringify(s.changes));

  // --- safety nets
  feed.cruise = cruise(list.slice(0, 10));
  const snap = JSON.stringify(visits().map((r) => [r.reservation_id, r.removed_at, r.status])), cn = changes().length;
  let threw = null; try { await run(NOW + 21 * 86400000); } catch (e) { threw = e; }
  ok('a broken or tiny answer changes nothing and is reported', threw && /only 10 calls/.test(threw.message) && changes().length === cn && JSON.stringify(visits().map((r) => [r.reservation_id, r.removed_at, r.status])) === snap, threw && threw.message);

  tables.port_cruise_visits = []; tables.port_changes = []; tables.port_snapshots = [];
  feed.cruise = cruise(base()); await run(NOW);
  feed.cruise = cruise(base().slice(0, 52));                                              // 18 of 70 vanish at once
  s = await run(NOW + 3600000);
  ok('a mass disappearance is held back, not applied', s.held_back === 18 && !visits().some((r) => r.removed_at) && s.errors.some((e) => /vanished at once/.test(e)) && !changes().some((c) => c.kind === 'removed'), JSON.stringify(s));

  feed.cruise = cruise(base()); feed.fail = new Set(['/home/inport', 'date=2026-12-28']);
  s = await run(NOW + 7200000);
  ok('the smaller lists failing is reported without undoing the rest', s.errors.length === 2 && s.visits === 70 && s.movement_days === 6, JSON.stringify(s));
  feed.fail = new Set(['/home/cruise']);
  threw = null; try { await run(NOW + 8000000); } catch (e) { threw = e; }
  ok('if the cruise list itself fails, the run fails loudly', threw && /answered 500/.test(threw.message));
  feed.fail = new Set();

  // --- tidying old movement days
  T('port_snapshots').push({ key: 'movements:2026-01-01', data: [], fetched_at: 'x' });
  await run(NOW + 9000000);
  ok('movement days older than two weeks are tidied away', !T('port_snapshots').some((r) => r.key === 'movements:2026-01-01') && T('port_snapshots').some((r) => r.key === 'last_run'));

  // --- admin API
  global.fetch = fetchFn;
  const bcrypt = require('bcryptjs');
  T('admin_auth').push({ id: 1, password_hash: await bcrypt.hash('pw', 4) });
  const A = require('../netlify/functions/admin-port.js');
  const call = (method, action, qs = {}, pw = 'pw') => A.handler({ httpMethod: method, headers: { 'x-admin-secret': pw }, queryStringParameters: Object.assign({ action }, qs), body: '{}' });
  ok('no password, no access', (await call('GET', 'list', {}, 'nope')).statusCode === 401);
  tables.port_changes = []; tables.port_cruise_visits = []; tables.port_snapshots = [];
  feed.cruise = cruise(base());
  let r = await call('POST', 'run'); let body = JSON.parse(r.body);
  ok('"Pull it now" runs the pull', r.statusCode === 200 && body.summary.baseline && body.summary.visits === 70, r.body.slice(0, 200));
  feed.cruise = cruise(base().map((x, i) => i === 2 ? visit(2, { ReservationStatus: 3 }) : x));
  await call('POST', 'run');
  r = await call('GET', 'list', { days: '7' }); body = JSON.parse(r.body);
  ok('the list shows the week\'s changes, what is coming up with status words, and the last run', body.changes.length === 1 && body.changes[0].kind === 'status' && body.upcoming.length > 0 && body.upcoming.every((u) => u.status_label) && body.last_run && body.last_run.data.visits === 70, r.body.slice(0, 200));
  ok('removed calls are left out of "coming up"', !body.upcoming.some((u) => u.removed_at));
  missing = true;
  r = await call('GET', 'list'); body = JSON.parse(r.body);
  ok('before the tables exist it says what to run', r.statusCode === 409 && /port-schedule\.sql/.test(body.error), r.body);
  missing = false;

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
