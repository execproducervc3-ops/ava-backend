// Phone numbers for public bodies and essential services (police stations, clinics, ministries, Customs, utilities),
// from the Government's published public service directory. They live in the public_services table (edited in the
// admin "Phone numbers" tab); the same numbers are bundled with the code and used until that table is set up,
// or if it cannot be reached. Never residential numbers, and no reverse lookup (number -> name).
const DATA = require('./public-services-data/public-services.json');

const STOP = new Set(['what', 'whats', 'is', 'the', 'a', 'an', 'for', 'of', 'number', 'numbers', 'phone', 'telephone', 'tel',
  'contact', 'call', 'can', 'i', 'get', 'me', 'give', 'have', 'you', 'do', 'how', 'to', 'at', 'in', 'my', 'office', 'department',
  'dept', 'svg', 'st', 'vincent', 'and', 'please', 'ava', 'where', 'who', 'reach', 'hotline', 'line']);

const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = (q) => norm(q).split(' ').filter((t) => t && !STOP.has(t));

const indexCache = new WeakMap();
function buildIndex(entries) {
  if (indexCache.has(entries)) return indexCache.get(entries);
  const idx = entries.map((e) => {
    const nameN = norm(e.name);
    const aliasN = norm((e.aliases || []).join(' '));
    return { e, nameN, nameWords: nameN.split(' '), aliasN, aliasWords: aliasN.split(' '),
      hay: (nameN + ' ' + norm([e.location, e.category].join(' ')) + ' ' + aliasN).trim() };
  });
  indexCache.set(entries, idx);
  return idx;
}

// A token matches if a word in the text starts with it, or (for longer tokens) the text contains it.
function hit(text, words, tok) {
  if (words.some((w) => w.startsWith(tok))) return true;
  return tok.length >= 4 && text.includes(tok);
}

// Pure search over a list of entries. Returns the best matches (at most 8) and how many matched in all.
function searchPublicServices(query, island, entries = DATA.entries) {
  const toks = tokens(query);
  if (!toks.length) return { results: [], total: 0, note: 'Say which office or service you want the number for.' };
  const isl = island ? String(island).toLowerCase().trim() : '';
  const phrase = toks.join(' ');
  const scored = [];
  for (const it of buildIndex(entries)) {
    if (isl && String(it.e.island || '').toLowerCase().indexOf(isl) < 0) continue;
    const words = it.hay.split(' ');
    let matched = 0, inName = 0, inAlias = 0;
    for (const t of toks) {
      if (hit(it.hay, words, t)) matched++;
      if (hit(it.nameN, it.nameWords, t)) inName++;
      if (hit(it.aliasN, it.aliasWords, t)) inAlias++;
    }
    if (!matched) continue;
    scored.push({ it, matched, score: matched * 10 + inName * 3 + inAlias * 4 + (it.hay.includes(phrase) ? 6 : 0) - it.nameWords.length * 0.05 });
  }
  if (!scored.length) return { results: [], total: 0, note: "No match in AVA's list of public-service numbers." };
  const best = Math.max(...scored.map((s) => s.matched));
  const need = best === toks.length ? toks.length : Math.max(1, Math.ceil(toks.length / 2));
  const kept = scored.filter((s) => s.matched >= need).sort((a, b) => b.score - a.score);
  return { results: kept.slice(0, 8).map((s) => s.it.e), total: kept.length };
}

// The live list: the table when it has rows, else the bundled numbers. Hidden and "wrong" rows are never used.
let cache = { at: 0, entries: null };
const TTL_MS = 60 * 1000;
async function loadEntries(client) {
  if (cache.entries && Date.now() - cache.at < TTL_MS) return cache.entries;
  let entries = DATA.entries;
  try {
    const { data, error } = await client.from('public_services').select('id, name, location, island, phone, category, note, aliases, status, checked').limit(2000);
    if (!error && data && data.length) entries = data.filter((r) => r.status !== 'hidden' && r.checked !== 'wrong');
  } catch (e) { /* table missing or unreachable: keep the bundled numbers */ }
  cache = { at: Date.now(), entries };
  return entries;
}
let defaultClient = null;
function getClient() {
  if (!defaultClient) defaultClient = require('@supabase/supabase-js').createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return defaultClient;
}
async function lookup(query, island, client) {
  const entries = await loadEntries(client || getClient());
  return searchPublicServices(query, island, entries);
}
const resetCache = () => { cache = { at: 0, entries: null }; };

// What the model is told. Plain text; the rules at the end are for the model, not the person.
function describeForModel(res) {
  if (!res.results.length) return (res.note || "No match in AVA's list of public-service numbers.") + ' Do not guess a number. Say AVA does not have it, and suggest the Government switchboard (784-456-1111) or the ministry concerned.';
  const lines = res.results.map((r) => `${r.name}${r.location ? ' (' + r.location + ')' : ''}: ${r.phone}${r.note ? ' [' + r.note + ']' : ''}`);
  return `Found ${res.total}${res.total > res.results.length ? ', showing the first ' + res.results.length : ''}:\n` + lines.join('\n') +
    '\n\nRules: these numbers come from the Government\'s published public service directory, which has no date on it, so give the number and say it is from the Government\'s directory and worth a quick check if the call does not connect. ' +
    'Where a number says "ext." it is an extension on that switchboard: say to ask the operator for the extension. Never invent, guess or "fix" a number. ' +
    'For a medical, police or fire emergency, give 999 or 911 first and tell them to call straight away. Do not offer to place or connect the call yourself. ' +
    'These are public offices only; AVA has no private or residential numbers and cannot look up who owns a number.';
}

// Starter numbers (from the bundle) whose id is not yet in the admin table, so the admin can offer to add exactly those.
// Compares ids, not counts: numbers added by hand in the admin must not hide a missing starter number.
function missingStarters(rows) {
  const have = new Set((rows || []).map((r) => r && r.id));
  return DATA.entries.filter((e) => !have.has(e.id));
}

module.exports = { missingStarters, searchPublicServices, lookup, describeForModel, loadEntries, resetCache, tokens, DATA };
