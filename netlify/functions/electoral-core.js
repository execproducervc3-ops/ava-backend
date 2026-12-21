// Electoral Office voter/ID registration schedule (the quarterly PDF on electoral.gov.vc).
// The PDF is read by parseSchedule() into netlify/functions/electoral-data/schedule.json, which Rohan approves in a pull
// request before AVA uses it. Lines with a problem (wrong weekday, missing month, odd venue) are kept but marked unclear
// and never given as a firm date. This covers WHERE AND WHEN TO REGISTER only; nobody publishes ID card collection dates.
const fs = require('fs');
const path = require('path');

const OFFICE_PHONE = '784-457-1762';
const OFFICE_EMAIL = 'electoraloffice@gov.vc';
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const HEADING = /^\s*([A-Z][A-Za-z .'&-]+?)\s+REGISTRATION SCHEDULE\s*$/;
const MONTH_HEAD = /^\s*(JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER)\s+(\d{4})\s*$/i;
const DATE_LINE = /^\s*(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(\d{1,2})\s*(?:st|nd|rd|th)?\s*,?\s*([A-Za-z]+)?\.?\s*,?\s*(\d{4})?\s*(.*)$/i;
const HOURS_LINE = /registration takes place between\s+(\d{1,2}):\s*(\d{2})\s*p\.?m\.?\s+and\s+(\d{1,2}):\s*(\d{2})\s*p\.?m/i;
const GRENADINE_ISLANDS = /^(BEQUIA|UNION ISLAND|CANOUAN|MAYREAU|MUSTIQUE)$/;

const titleCase = (s) => s.toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase());

// text: the output of `pdftotext -layout` on the Electoral Office schedule.
function parseSchedule(text) {
  const entries = [], warnings = [];
  let cons = null, headMonth = null, headYear = null, hours = '', pendingGrenadines = false, prev = null;
  const lines = String(text || '').split(/\r?\n/);
  const flag = (e, why) => { e.unclear = true; e.problem = e.problem ? e.problem + '; ' + why : why; };
  lines.forEach((raw, n) => {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) return;
    let m = HEADING.exec(line);
    if (m) {
      cons = titleCase(m[1].trim()); prev = null; pendingGrenadines = /grenadines$/i.test(cons); return;
    }
    if (pendingGrenadines && GRENADINE_ISLANDS.test(line)) { cons += ' - ' + titleCase(line); pendingGrenadines = false; return; }
    m = HOURS_LINE.exec(line);
    if (m) { hours = `${m[1]}:${m[2]} to ${m[3]}:${m[4]} p.m.`; return; }
    m = MONTH_HEAD.exec(line);
    if (m) { headMonth = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()); headYear = Number(m[2]); return; }
    m = DATE_LINE.exec(line);
    if (!m || !cons) {
      // a time that wraps onto the next line, e.g. "3:30 am to 5:30pm"
      const tail = /^(am|pm)\s*to\s*\d{1,2}:\d{2}\s*(am|pm)/i.exec(line);
      const whole = /\d:\d\d\s*am\s*to\s*\d:\d\d\s*pm/i.exec(line);
      if (prev && (whole || (tail && prev[0]._from))) {
        const txt = whole ? whole[0] : prev[0]._from + ' ' + line.replace(/\s+/g, ' ');
        if (/\d:\d\d\s*am\s*to\s*\d:\d\d\s*pm/i.test(txt)) prev.forEach((e) => { e.note = 'the printed time reads "' + txt + '", which looks like a typo'; });
      }
      return;
    }
    const weekday = m[1].toLowerCase(), day = Number(m[2]);
    const mon = m[3] ? MONTHS.indexOf(m[3].slice(0, 3).toLowerCase()) : -1;
    const year = m[4] ? Number(m[4]) : headYear;
    let rest = (m[5] || '').trim();
    const e = { constituency: cons, line: n + 1, as_printed: line, kind: 'venue', venue: '', date: null, weekday, hours: hours || '3:30 to 5:30 p.m.', defaultHours: hours || '3:30 to 5:30 p.m.', unclear: false, problem: '', note: '' };
    if (/shut-?in/i.test(rest)) e.kind = 'shut-in';
    else if (/public holiday/i.test(rest)) e.kind = 'holiday';
    else {
      const t = /\bfrom\b\s*(.*)$/i.exec(rest);
      if (t) { rest = rest.slice(0, t.index).trim(); const f = t[1].trim(); if (/\d:\d\d\s*am\s*to\s*\d:\d\d\s*pm/i.test(f)) e.note = 'the printed time reads "' + f + '", which looks like a typo'; else if (/^\d{1,2}:\d{2}$/.test(f)) e._from = f; else if (/\bto\b/i.test(f)) e.hours = f; }
      if (/^\d{1,2}:\d{2}\s*[ap]m/i.test(rest)) { e.hours = rest; rest = ''; }
      e.venue = rest.replace(/\s*[-\u2013]\s*$/, '').trim();
    }
    if (mon < 0 || !year) flag(e, 'month or year missing');
    else {
      const d = new Date(Date.UTC(year, mon, day));
      if (d.getUTCMonth() !== mon) flag(e, 'not a real date');
      else {
        e.date = d.toISOString().slice(0, 10);
        if (DAYS[d.getUTCDay()] !== weekday) flag(e, `printed ${weekday} but that date is a ${DAYS[d.getUTCDay()]}`);
        if (headMonth !== null && mon !== headMonth && e.kind === 'venue') flag(e, 'date is in a different month from its heading');
      }
    }
    entries.push(e); prev = [e];
  });
  // a venue printed once for a Monday/Wednesday pair (Union Island): the other day of the pair uses it
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.kind !== 'venue' || e.venue) continue;
    const near = [entries[i + 1], entries[i - 1]].find((x) => x && x.constituency === e.constituency && x.kind === 'venue' && x.venue);
    if (near) { e.venue = near.venue; if (!e.note) e.note = near.note; } else flag(e, 'no venue printed');
  }
  // a time printed as "3:30 am to 5:30pm" is a typo for the afternoon: keep the constituency's own hours and say so;
  // the Monday and Wednesday of a pair share one printed note
  entries.forEach((e) => {
    if (/\d:\d\d\s*am\s*to\s*\d:\d\d\s*pm/i.test(e.hours)) { e.note = e.note || 'the printed time reads "' + e.hours + '", which looks like a typo'; e.hours = e.defaultHours; }
  });
  entries.forEach((e, i) => { const nx = entries[i + 1]; if (nx && nx.constituency === e.constituency && nx.venue === e.venue && (e.note || nx.note)) e.note = nx.note = e.note || nx.note; });
  // the same date twice in one constituency is a typo somewhere
  const seen = {};
  entries.forEach((e) => { if (e.date && e.kind === 'venue') (seen[e.constituency + e.date] = seen[e.constituency + e.date] || []).push(e); });
  Object.values(seen).filter((g) => g.length > 1).forEach((g) => g.forEach((e) => flag(e, 'the same date is listed twice')));
  entries.forEach((e) => { delete e._from; delete e.defaultHours; if (e.problem) warnings.push(`${e.constituency}, line ${e.line}: ${e.problem} ("${e.as_printed}")`); });
  return { entries, warnings };
}

let cache = null;
function loadSchedule() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(path.join(__dirname, 'electoral-data', 'schedule.json'), 'utf8')); }
  catch (e) { cache = { source: null, entries: [] }; }
  return cache;
}
const resetCache = () => { cache = null; };
const svgToday = () => new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);

const STOP = new Set(['where', 'when', 'can', 'i', 'do', 'to', 'register', 'registration', 'id', 'card', 'cards', 'identity', 'national',
  'in', 'at', 'for', 'the', 'a', 'my', 'is', 'there', 'near', 'voter', 'vote', 'renew', 'get', 'new', 'schedule', 'next', 'government', 'school']);
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Upcoming (today or later), firm entries that match the place asked for. No place: the next few across the island.
function lookup(query, data = loadSchedule(), today = svgToday()) {
  const toks = norm(query).split(' ').filter((t) => t && !STOP.has(t));
  const all = data.entries || [];
  const hit = (e) => !toks.length || toks.every((t) => norm(e.constituency + ' ' + e.venue).includes(t));
  const matching = all.filter(hit);
  const upcoming = matching.filter((e) => e.date && e.date >= today && e.kind === 'venue' && !e.unclear).sort((a, b) => a.date.localeCompare(b.date));
  const shutIn = matching.filter((e) => e.date && e.date >= today && e.kind === 'shut-in' && !e.unclear).length;
  const unclear = matching.filter((e) => e.unclear && (!e.date || e.date >= today)).length;
  return { upcoming: upcoming.slice(0, 6), total: upcoming.length, shutIn, unclear, covered: all.length > 0, lastDate: all.map((e) => e.date).filter(Boolean).sort().pop() || null, source: data.source || null, loaded_at: data.loaded_at || null, matched: matching.length };
}

function describeForModel(r) {
  const call = `Electoral Office: ${OFFICE_PHONE} (also 485-6844 or 451-2287), ${OFFICE_EMAIL}.`;
  const tail = '\n\nRules: this is where and when to REGISTER (apply) for the voter and national ID card. Nobody publishes dates for collecting a finished card, so do not guess any; for the status or collection of a card say to call the Electoral Office. Say the dates come from the Electoral Office\'s published schedule and are worth confirming by phone. Never invent a date or venue. Give practical information only.';
  if (!r.covered) return `AVA has no registration schedule loaded yet. ${call}` + tail;
  if (!r.upcoming.length) {
    return `No upcoming registration date found${r.matched ? '' : ' for that place'} in the schedule AVA holds (it runs to ${r.lastDate || 'an unknown date'}).${r.unclear ? ` ${r.unclear} line(s) were unreadable in the printed schedule.` : ''} ${call} Tell the person the next schedule may not be posted yet and to call.` + tail;
  }
  const lines = r.upcoming.map((e) => `${e.constituency}: ${e.weekday[0].toUpperCase() + e.weekday.slice(1)} ${e.date}, ${e.venue}, ${e.hours}${e.note ? ' (note: ' + e.note + '; confirm by phone)' : ''}`);
  return `Upcoming registration sessions${r.total > r.upcoming.length ? ` (next ${r.upcoming.length} of ${r.total})` : ''}:\n${lines.join('\n')}` +
    (r.shutIn ? `\nThere are also ${r.shutIn} shut-in registration day(s): the office registers elderly or incapacitated people at home, tell the Registering Officer.` : '') +
    `\nBring: birth certificate, plus marriage or citizenship certificate if any, with photocopies, and the NIS card.\n${call}` + tail;
}

module.exports = { parseSchedule, loadSchedule, lookup, describeForModel, resetCache, OFFICE_PHONE };
