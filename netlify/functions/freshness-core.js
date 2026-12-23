// Which of AVA's knowledge areas are out of date, and who refreshes each. Data that carries its own date is read from the data;
// the rest have an "as of" recorded here when they were last checked, so update the date when you refresh them.
// check(now) is pure apart from reading the bundled data files, so it is tested and the weekly watch can call it.
const fs = require('fs'), path = require('path');
const read = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, rel), 'utf8')); } catch (e) { return null; } };
const DAY = 864e5;
const days = (a, b) => Math.floor((b - a) / DAY);
const D = (s) => Date.parse(s + 'T00:00:00Z');

// Recorded by hand: date it was last checked against its source, how long it stays good, who refreshes it and how.
const MANUAL = [
  { id: 'tariff', label: 'Customs tariff rates (landed-cost tool)', asOf: '2026-12-02', maxDays: 120, how: "Re-read Customs' online tariff and tariff orders after the Budget or any new tariff order" },
  { id: 'vehicle-surcharge', label: 'Vehicle surcharge and age tables', asOf: '2026-12-02', maxDays: 180, how: "Re-check against Customs' vehicle calculator when the Customs Duties Act schedule changes" },
  { id: 'fx', label: 'EC$/US$ rate used in landed-cost estimates (2.7)', asOf: '2026-12-02', maxDays: 730, how: 'The EC$ is pegged; only revisit if the peg changes' },
];

function check(now = Date.now()) {
  const out = [];
  const add = (o) => out.push(o);

  // Electoral registration schedule: stale when it ends within a week.
  const es = read('electoral-data/schedule.json');
  if (es && Array.isArray(es.entries)) {
    const last = es.entries.map(e => e.date).filter(Boolean).sort().pop();
    const left = last ? days(now, D(last)) : -1;
    add({ id: 'electoral', label: 'Electoral registration schedule', asOf: (es.loaded_at || '').slice(0, 10), through: last || null,
      stale: left < 7, reason: left < 0 ? `schedule ended ${last}` : left < 7 ? `schedule ends ${last} (${left} day${left === 1 ? '' : 's'} left)` : `runs to ${last}`,
      how: 'Load the next PDF: node tools/electoral/load.js file.pdf <link>' });
  } else add({ id: 'electoral', label: 'Electoral registration schedule', stale: true, reason: 'no schedule data found in this build', how: 'Check electoral-data/ is in netlify.toml included_files' });

  // Legal information: draft guides waiting for review, and an overall age.
  const le = read('legal-data/entries.json');
  if (le && Array.isArray(le.entries)) {
    const legalCore = require('./legal-core.js');
    const pending = le.entries.filter(e => (e.kind === 'guide' || e.kind === 'procedure') && legalCore.reviewState(e) === 'draft').length;
    const age = le.updated ? days(D(le.updated), now) : null;
    add({ id: 'legal', label: 'Legal information', asOf: le.updated || null, stale: age != null && age > 120, reason: age != null && age > 120 ? `last updated ${le.updated}` : `updated ${le.updated}`,
      how: 'Review, then refresh from the sources in tools/legal' });
    if (pending) add({ id: 'legal-review', label: 'Legal guides awaiting review', stale: false, info: true, reason: `${pending} draft guide${pending === 1 ? '' : 's'} not yet approved (invisible to AVA until reviewed)`, how: 'Approve or send for lawyer review' });
  } else add({ id: 'legal', label: 'Legal information', stale: true, reason: 'no legal data found in this build', how: 'Check legal-data/ is in netlify.toml included_files' });

  for (const m of MANUAL) {
    const age = days(D(m.asOf), now), stale = age > m.maxDays;
    add({ id: m.id, label: m.label, asOf: m.asOf, stale, reason: stale ? `checked ${m.asOf}, over ${m.maxDays} days ago` : `checked ${m.asOf}`, how: m.how });
  }
  return out;
}

const stale = (now) => check(now).filter(a => a.stale);
module.exports = { check, stale, MANUAL };
