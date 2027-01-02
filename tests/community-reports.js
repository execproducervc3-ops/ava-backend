// Community reports: reporting, confirming, asking, closing, expiry, and the rules (no crime/politics, no numbers or links kept, a daily limit).
const CR = require('../netlify/functions/community-reports.js');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const mem = {}; const store = { get: async k => mem[k] ? JSON.parse(mem[k]) : null, setJSON: async (k, v) => { mem[k] = JSON.stringify(v); } };
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);
const say = (text, who, chat, now, st = store) => CR.handle({ text, who, now, chat, day: '2027-01-01', store: st });
const T0 = Date.UTC(2027, 0, 1, 15, 0);
(async () => {
  ok(await say('hello, where can I eat?', A, {}, T0) === null, 'ordinary messages are not touched');
  ok(await say('yes', A, {}, T0) === null, 'a bare yes is not touched when no report was just shown');
  ok(await say('I want to report a problem', A, {}, T0) === null, 'the word "report" inside a sentence is not a command');
  let ca = {}, cb = {}, cc = {};
  let r = await say('#report water Calliaqua', A, ca, T0);
  ok(/reported: No water in Calliaqua/.test(r.reply) && /not official/.test(r.reply), 'a report is taken and labelled: ' + r.reply);
  r = await say('#report water callaqua', B, cb, T0 + 60000);
  ok(/now 2 reports/.test(r.reply), 'a second person, misspelling the place, joins the same report: ' + r.reply);
  r = await say('#report water Calliaqua', A, ca, T0 + 120000);
  ok(!/now 3 reports/.test(r.reply) && JSON.parse(mem.reports).reports[0].by.length === 2, 'the same person twice counts once');
  r = await say('#happening Calliaqua', C, cc, T0 + 600000);
  ok(/No water – 2 reports, latest/.test(r.reply) && /Reply YES/.test(r.reply) && /not official/.test(r.reply), 'asking shows the count and says it is not official: ' + r.reply);
  r = await say('yes', C, cc, T0 + 660000);
  ok(/now has 3 reports/.test(r.reply), 'YES right after adds my report');
  r = await say('#happening Georgetown', C, cc, T0 + 700000);
  ok(/Nobody has reported anything for Georgetown/.test(r.reply) && /doesn't mean/.test(r.reply), 'an empty place says so honestly');
  r = await say('#happening', C, cc, T0 + 710000);
  ok(/Latest reports/.test(r.reply) && /Calliaqua/.test(r.reply), 'no place shows the latest reports with their places');
  r = await say('#report road Rabacca bridge - tree across the road', A, ca, T0 + 720000);
  ok(/Road problem in Rabacca Bridge/.test(r.reply), 'a detail after a dash is allowed: ' + r.reply);
  r = await say('#happening Rabacca', C, cc, T0 + 730000);
  ok(/tree across the road/.test(r.reply), 'the detail is shown');
  // closing
  r = await say('#happening Calliaqua', A, ca, T0 + 740000);
  r = await say('back', A, ca, T0 + 750000);
  ok(/1 person so far/.test(r.reply), 'one of three saying back does not close it');
  r = await say('#back water Calliaqua', B, cb, T0 + 760000);
  ok(/closed the no water report/.test(r.reply), 'half of the reporters saying back closes it: ' + r.reply);
  r = await say('#happening Calliaqua', C, cc, T0 + 770000);
  ok(/Nobody has reported anything for Calliaqua/.test(r.reply), 'a closed report is gone from the answers');
  // expiry
  await say('#report power Kingstown', A, ca, T0 + 800000);
  r = await say('#happening Kingstown', C, cc, T0 + 800000 + 7 * 3600000);
  ok(/Nobody has reported anything for Kingstown/.test(r.reply), 'a power report expires after its 6 hours');
  // safety rules
  r = await say('#report road Bequia police stopping cars', A, {}, T0); ok(/can't take reports about crime, safety or politics/.test(r.reply), 'crime is declined');
  r = await say('#report happening Kingstown ULP rally', A, {}, T0); ok(/can't take reports about crime, safety or politics/.test(r.reply), 'politics is declined');
  r = await say('#report road Mesopotamia dead end blocked', A, {}, T0); ok(/reported: Road problem/.test(r.reply), '"dead end" is a road word, not a reason to decline');
  await say('#report happening Layou market open - call me on 784 456 7890 or see http://x.co/y', A, {}, T0 + 1000);
  ok(!/784|456|x\.co|http/.test(mem.reports), 'phone numbers and links are stripped before anything is kept');
  ok(!/[a-f0-9]{64}/.test(mem.reports) && !/1784|whatsapp/.test(mem.reports), 'no full hash and no number is stored, only a short one-way code');
  r = await say('#report', A, {}, T0); ok(/What kind of report/.test(r.reply) && /#report water/.test(r.reply), 'a bare #report explains how');
  r = await say('#report water', A, {}, T0); ok(/Which village or area/.test(r.reply), 'a missing place is asked for');
  r = await say('#report fridge Kingstown', A, {}, T0); ok(/What kind of report/.test(r.reply), 'an unknown kind is asked again');
  // daily limit
  const cd = {}; let last; for (let i = 0; i < CR.MAX_PER_DAY + 1; i++) last = await say('#report road Village' + ' ' + 'abcdefghij'[i], A, cd, T0 + i);
  ok(/plenty of reports for today/.test(last.reply), 'a person is limited to a few reports a day');
  // no storage
  r = await say('#report water Calliaqua', A, {}, T0, null); ok(/can't take reports right now/.test(r.reply), 'without storage it says so instead of pretending');
  // admin
  const list = await CR.adminList(store, T0 + 1000); ok(list.length > 3 && list.every(x => x.id && x.label), 'the admin list shows the reports');
  const road = list.find(x => x.kind === 'road' && /Rabacca/.test(x.place));
  ok(await CR.adminAct(store, road.id, 'hide', T0 + 2000) === true, 'an admin can hide a report');
  r = await say('#happening Rabacca', C, cc, T0 + 3000); ok(/Nobody has reported anything for Rabacca/.test(r.reply), 'a hidden report disappears from the answers');
  ok(await CR.adminAct(store, road.id, 'delete', T0 + 4000) === true && !(await CR.adminList(store)).some(x => x.id === road.id), 'an admin can delete a report');
  ok(await CR.adminAct(store, 'nope', 'hide') === false && await CR.adminAct(store, road.id, 'explode') === false, 'unknown id or action is refused');
  console.log(`community-reports: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
