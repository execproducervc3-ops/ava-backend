// AVA answers cruise-ship questions from the port schedule. Run: node tests/cruise-schedule.js
let pass = 0, fail = 0;
const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${i && !c ? ' - ' + String(i).slice(0, 220) : ''}`); };
const fs = require('fs'), path = require('path');
const C = require('../netlify/functions/cruise-query.js');
const v = (id, vessel, arrival, berth, guests, status, extra = {}) => Object.assign({ reservation_id: id, vessel, arrival, departure: arrival.replace(/T\d\d/, 'T17'), berth, expected_guests: guests, status, removed_at: null }, extra);
const rows = [
  v(1, 'MSC World Asia', '2027-01-02T13:00:00Z', 'Kingstown North Cruise Pier', 6850, 3),
  v(2, 'Celebrity Silhouette', '2027-01-02T12:00:00Z', 'Kingstown South Cruise Pier', 2886, 1),
  v(3, 'Sea Cloud', '2027-01-05T14:00:00Z', 'Bequia - Admiralty Bay', 64, 1),
  v(4, 'Another Ship', '2027-01-31T20:00:00Z', 'Kingstown North Cruise Pier', 1500, 0),
  v(5, 'February Ship', '2027-02-01T12:00:00Z', 'Kingstown North Cruise Pier', 2000, 1),
  v(6, 'Dropped Ship', '2027-01-10T12:00:00Z', 'Kingstown North Cruise Pier', 3000, 1, { removed_at: '2026-12-20T00:00:00Z' }),
];
const mock = (data, err) => ({ from() { const f = []; let ord = false; const q = {
  select: () => q, is: (c, val) => (f.push((r) => (r[c] == null) === (val === null)), q), gte: (c, val) => (f.push((r) => new Date(r[c]) >= new Date(val)), q), lt: (c, val) => (f.push((r) => new Date(r[c]) < new Date(val)), q),
  ilike: (c, val) => { const s = val.replace(/%/g, '').toLowerCase(); f.push((r) => String(r[c]).toLowerCase().includes(s)); return q; }, order: () => { ord = true; return q; }, limit: () => q,
  then: (res) => res(err ? { data: null, error: { message: err } } : { data: data.filter((r) => f.every((fn) => fn(r))).sort((a, b) => ord ? new Date(a.arrival) - new Date(b.arrival) : 0), error: null }) }; return q; } });
(async () => {
  let r = await C.queryCruiseSchedule(mock(rows), { month: '2027-01' });
  ok('January 2027 counts the calls in that month only, not dropped ones', r.summary.total_calls === 4, JSON.stringify(r.summary));
  ok('a call on the last evening of the month counts for that month (Saint Vincent time)', r.results.some((x) => x.vessel === 'Another Ship'));
  ok('a call just after midnight local time on 1 Feb is February', !r.results.some((x) => x.vessel === 'February Ship'));
  ok('splits pier calls from anchorage calls', r.summary.at_kingstown_piers === 3 && r.summary.at_other_anchorages === 1, JSON.stringify(r.summary));
  ok('statuses are counted with the page\'s own labels', r.summary.by_status.Conflicted === 1 && r.summary.by_status.Booked === 2 && r.summary.by_status.Requested === 1, JSON.stringify(r.summary.by_status));
  ok('busiest day and largest ship', r.summary.busiest_day.calls === 2 && r.summary.largest_ship.vessel === 'MSC World Asia' && r.summary.largest_ship.guests === 6850, JSON.stringify(r.summary));
  ok('list is in arrival order with local times', r.results[0].vessel === 'Celebrity Silhouette' && /Sat,? 2 Jan 2027/.test(r.results[0].arrives), r.results[0].arrives);
  r = await C.queryCruiseSchedule(mock(rows), { month: '2027-01', kingstown_only: true });
  ok('Kingstown only drops the Bequia call', r.summary.total_calls === 3 && r.summary.at_other_anchorages === 0);
  r = await C.queryCruiseSchedule(mock(rows), { vessel: 'msc', month: '2027-01' });
  ok('a ship name matches part of the name, any case', r.summary.total_calls === 1 && r.results[0].vessel === 'MSC World Asia');
  r = await C.queryCruiseSchedule(mock(rows), { from_date: '2027-01-02' });
  ok('a single day works', r.summary.total_calls === 2);
  r = await C.queryCruiseSchedule(mock(rows), { from_date: '2027-01-02', to_date: '2027-01-05' });
  ok('a date range includes its last day', r.summary.total_calls === 3);
  r = await C.queryCruiseSchedule(mock(rows), {}, Date.parse('2027-01-01T00:00:00Z'));
  ok('with no dates it looks at the next 30 days', r.period === "the next 30 days" && r.summary.total_calls === 3, JSON.stringify(r.period));
  r = await C.queryCruiseSchedule(mock(rows), { month: '2027-03' });
  ok('an empty month says none are listed, not "I have no schedule"', r.results.length === 0 && /No cruise ship calls are listed for 2027-03/.test(r.note));
  r = await C.queryCruiseSchedule(mock([], 'relation "port_cruise_visits" does not exist'), { month: '2027-01' });
  ok('before the schedule has been loaded it says so plainly', /isn't loaded yet/.test(r.note));
  const many = Array.from({ length: 40 }, (_, i) => v(100 + i, 'Ship ' + i, `2027-01-${String(1 + (i % 28)).padStart(2, '0')}T14:00:00Z`, 'Kingstown North Cruise Pier', 1000, 1));
  r = await C.queryCruiseSchedule(mock(many), { month: '2027-01' });
  ok('a long list is capped but the count is the full number', r.summary.total_calls === 40 && r.results.length === 25 && r.more === 15);
  const t = C.asText(await C.queryCruiseSchedule(mock(rows), { month: '2027-01' }));
  ok('the text the model sees leads with the count and keeps the caveats', /^Cruise calls for 2027-01: 4 in all/.test(t) && /ship's capacity/.test(t) && /can change/.test(t), t.slice(0, 200));
  ok('December month wraps to January correctly', C.rangeOf({ month: '2026-12' }).end.startsWith('2027-01-01'));
  const chat = fs.readFileSync(path.join(__dirname, '../netlify/functions/ava-chat.js'), 'utf8');
  ok('AVA\'s chat offers the tool, runs it, and is told to use it', /name: 'query_cruise_schedule'/.test(chat) && /'query_cruise_schedule', 'generate_lucky_numbers'/.test(chat) && /toolUse\.name === 'query_cruise_schedule'/.test(chat) && /For cruise ship questions/.test(chat));
  const mcp = fs.readFileSync(path.join(__dirname, '../netlify/functions/mcp-server.js'), 'utf8');
  ok('the connector offers it too', /"query_cruise_schedule"/.test(mcp));
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
