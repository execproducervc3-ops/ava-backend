// Electoral Office registration schedule: parser, lookup and honesty about what is not known.
const c = require('../netlify/functions/electoral-core.js');
const data = require('../netlify/functions/electoral-data/schedule.json');
let bad = 0; const ok = (cond, msg) => { if (!cond) { bad++; console.log('FAIL', msg); } };

const sample = `NORTH WINDWARD REGISTRATION SCHEDULE
Registration takes place between 3:30 p.m. and 5: 30 p.m. Those persons desirous
OCTOBER 2026
Monday 5th October, 2026                Sandy Bay Government School
Wednesday 14th October, 2026            Sandy Bay Government School
Monday 12th October, 2026               Langley Park Government School
Wednesday 14th October, 2026            Langley Park Government School
Monday 19th October, 2026               Owia Government School
Wednesday 23rd June, 2026               Owia Government School
CENTRAL KINGSTOWN REGISTRATION SCHEDULE
Registration takes place between 4:00 p.m. and 5: 30 p.m.
DECEMBER 2026
Monday 07th December, 2026              Bishop's College - Kingstown
SOUTHERN GRENADINES REGISTRATION SCHEDULE
UNION ISLAND
Registration takes place between 3:30 p.m. and 5: 30 p.m.
OCTOBER 2026
Monday 05th October, 2026
Wednesday 07th October, 2026            Mary Huthinson Primary School from 3:30
                                        am to 5:30pm`;
const r = c.parseSchedule(sample);
const by = (f) => r.entries.filter(f);
ok(r.entries.length === 9, 'parsed 9 lines, got ' + r.entries.length);
ok(by((e) => e.date === '2026-10-14' && e.constituency === 'North Windward').every((e) => e.unclear), 'a date listed twice is flagged');
ok(by((e) => /Owia/.test(e.venue) && e.date === '2026-06-23')[0].unclear, 'a Wednesday that is a Tuesday and in the wrong month is flagged');
ok(by((e) => e.date === '2026-10-05' && /Sandy/.test(e.venue))[0].unclear === false, 'a clean line is firm');
ok(by((e) => /Bishop/.test(e.venue))[0].hours === '4:00 to 5:30 p.m.', 'Kingstown hours come from its own header');
const ui = by((e) => /Union/.test(e.constituency));
ok(ui.length === 2 && ui.every((e) => e.venue === 'Mary Huthinson Primary School'), 'Union Island pair shares one venue');
ok(ui.every((e) => /looks like a typo/.test(e.note) && e.hours === '3:30 to 5:30 p.m.'), 'am-to-pm typo is noted, header hours kept');
ok(ui[0].constituency === 'Southern Grenadines - Union Island', 'island added to constituency');

// the real Oct-Dec 2026 schedule as loaded
ok(data.entries.length > 300, 'real schedule loaded');
const cons = new Set(data.entries.map((e) => e.constituency));
ok(cons.size === 16, '16 constituencies, got ' + cons.size);
ok(c.lookup('Georgetown', data, '2026-10-01').upcoming.some((e) => /Georgetown Government School/.test(e.venue)), 'Georgetown found in October');
const lastDay = c.lookup('', data, '2026-12-21');
ok(!lastDay.upcoming.length && lastDay.lastDate === '2026-12-16', 'all dates have passed on 21 Dec, last is 16 Dec');
const txt = c.describeForModel(lastDay);
ok(/784-457-1762/.test(txt) && /2026-12-16/.test(txt), 'past schedule falls back to the office number and says how far it runs');
ok(/collect/i.test(txt) && /Never invent/.test(txt), 'rules say not to guess collection');
const mid = c.describeForModel(c.lookup('Bequia', data, '2026-11-02'));
ok(/Friendly Society Hall|Community Centre/.test(mid) && /Bring: birth certificate/.test(mid), 'Bequia answer has venue and what to bring');
ok(!/Monday 2026-10-29/.test(mid) && !c.lookup('Bequia', data, '2026-10-28').upcoming.some((e) => e.date === '2026-10-29'), 'a line with a wrong weekday is never offered as a firm date');
ok(/no registration schedule loaded/i.test(c.describeForModel(c.lookup('x', { entries: [] }, '2026-12-21'))), 'empty data is honest');
console.log(bad ? bad + ' failed' : 'electoral: all pass'); process.exit(bad ? 1 : 0);
