// Rudimentary legal INFORMATION lookup for AVA. Not legal advice.
// Reads legal-data/entries.json. 'act' and 'office' entries are sourced facts;
// 'guide' and 'procedure' entries are only ever returned when reviewed === true and source_url is set.
const fs = require('fs');
const path = require('path');

let _cache = null;
function load() {
  if (_cache) return _cache;
  try { _cache = JSON.parse(fs.readFileSync(path.join(__dirname, 'legal-data', 'entries.json'), 'utf8')); }
  catch (e) { _cache = { entries: [] }; }
  return _cache;
}
function resetCache() { _cache = null; }

// Review decisions made in the admin Legal tab (table legal_review) sit on top of the file: entry id -> 'approved' | 'held' | 'suspended'.
let _ov = {};
let _ovAt = 0;
function setOverrides(m) { _ov = m || {}; _ovAt = Date.now(); }
// 'live' (shown by AVA), 'draft' (not yet reviewed), 'held' (sent for lawyer review) or 'suspended' (taken offline).
function reviewState(e) {
  const o = _ov[e.id];
  if (o === 'approved') return 'live';
  if (o === 'held' || o === 'suspended') return o;
  return e.reviewed === true ? 'live' : 'draft';
}
// Reads the decisions at most once a minute. If the table is missing or unreachable, the last known decisions stay (or the file's own flags).
async function refreshOverrides(supabase, maxAgeMs) {
  if (!supabase || Date.now() - _ovAt < (maxAgeMs == null ? 60000 : maxAgeMs)) return;
  try {
    const { data, error } = await supabase.from('legal_review').select('entry_id, status');
    if (error) { _ovAt = Date.now(); return; }
    const m = {}; for (const r of (data || [])) m[r.entry_id] = r.status;
    setOverrides(m);
  } catch (e) { _ovAt = Date.now(); }
}

function visible(e) {
  if (e.kind === 'guide' || e.kind === 'procedure') return reviewState(e) === 'live' && !!e.source_url;
  return !!e.source_url;
}
const STOP = new Set(['the','a','an','of','to','for','in','on','and','or','is','are','do','does','i','my','me','how','what','can','act','law','laws','about','where','who','when','get','need','want','have']);
function tokens(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 1 && !STOP.has(w)); }

function lookup(query, data) {
  const d = data || load();
  const q = String(query || '').toLowerCase();
  const qt = tokens(q);
  if (!qt.length) return { query: q, hits: [] };
  const scored = [];
  for (const e of (d.entries || [])) {
    if (!visible(e)) continue;
    let score = 0;
    for (const k of (e.keywords || [])) { if (q.includes(String(k).toLowerCase())) score += 3 + String(k).split(' ').length; }
    const title = tokens(e.title);
    for (const t of qt) { if (title.includes(t)) score += 2; }
    const body = tokens(e.summary);
    for (const t of qt) { if (body.includes(t)) score += 0.5; }
    if (e.cap && new RegExp('\\b(cap|chapter)\\.? ?' + e.cap + '\\b').test(q)) score += 6;
    if (score >= 2) scored.push({ e, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return { query: q, hits: scored.slice(0, 4).map(s => s.e) };
}

function asOf() {
  try { const u = (load() || {}).updated; if (!u) return ''; const d = new Date(u + 'T12:00:00Z'); return isNaN(d) ? '' : d.getUTCDate() + ' ' + ['January','February','March','April','May','June','July','August','September','October','November','December'][d.getUTCMonth()] + ' ' + d.getUTCFullYear(); } catch (e) { return ''; }
}

function describeForModel(r) {
  const rules =
    'Rules: this is general legal INFORMATION only, never legal advice. Say so in one short line. Give only what is listed here and never add what a law says, a penalty, a time limit, a fee or an outcome from your own knowledge. ' +
    'Never tell someone whether they will win, are guilty, or what to do in their own case: for that, suggest a lawyer of their choice, or the court registry for procedure. The Attorney General\'s Chambers does not advise the public. ' +
    'Give the chapter number and the source link exactly as written. Say plainly that AVA does not hold the full text of the law.' +
    (asOf() ? ' This information was last updated on ' + asOf() + '; laws change, so say it is as of that date when it matters.' : '');
  if (!r.hits.length) {
    return 'AVA holds no legal entry for this. Say so honestly and do not answer the law from your own knowledge. Suggest a lawyer, or the House of Assembly for what Acts were passed, or the Government Gazette for notices. ' + rules;
  }
  const lines = r.hits.map(e => {
    const cap = e.cap ? ' (Chapter ' + e.cap + ')' : '';
    return '- [' + e.kind + '] ' + e.title + cap + ': ' + e.summary + ' Source: ' + e.source_label + ' ' + e.source_url;
  });
  return lines.join('\n') + '\n' + rules;
}

module.exports = { lookup, describeForModel, load, resetCache, visible, setOverrides, refreshOverrides, reviewState };
