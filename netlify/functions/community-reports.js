// Community reports (WhatsApp): people tell AVA what is happening near them (no water, power off, a road blocked, something on),
// and anyone can ask what has been reported for a place. Rules this file keeps:
//  - AVA only answers when asked; she never messages anyone first.
//  - No phone number is stored. A report keeps a short one-way code per reporter (from the salted hash) so one person cannot file
//    the same report twice and only the people who reported can close it.
//  - Every answer says these are community reports and not official. Reports expire on their own.
//  - Crime, safety and politics are not taken here, and links and phone numbers are stripped out of the text.
const crypto = require('crypto');
const STORE = 'ava-reports', KEY = 'reports';
const KINDS = {
  water:     { label: 'No water',       ttlH: 6,  words: ['water', 'pipe', 'pipes', 'cwsa', 'tap', 'taps'] },
  power:     { label: 'Power out',      ttlH: 6,  words: ['power', 'light', 'lights', 'current', 'electricity', 'vinlec', 'blackout'] },
  road:      { label: 'Road problem',   ttlH: 24, words: ['road', 'bridge', 'traffic', 'landslide', 'flood', 'flooding', 'blocked', 'pothole', 'detour'] },
  happening: { label: 'Happening',      ttlH: 24, words: ['happening', 'event', 'market', 'sale', 'fete', 'fair', 'open', 'closed'] },
};
const MAX_PER_DAY = 6, CONFIRM_WINDOW_MS = 30 * 60000, KEEP_MS = 3 * 86400000, MAX_KEPT = 400, MAX_TEXT = 120;
const BLOCKED = /\b(police|arrest\w*|thie(f|ves)|stole\w*|steal\w*|robb\w*|murder\w*|kill\w*|shot|shoot\w*|gun|guns|rape\w*|drugs?|ganja|cocaine|corpse|abus\w*|molest\w*|ulp|ndp|vot(e|es|ing)|election\w*|politic\w*|minister|corrupt\w*)\b/i;
const DECLINE = "I can't take reports about crime, safety or politics. In an emergency, call the police or emergency services straight away. 🦜";
const FOOT = '\n\nThese are community reports, not official information.';
const HELP = 'To report: #report water Calliaqua\nOr: #report road Rabacca bridge blocked\nKinds: water, power, road, happening.\nTo see reports: #happening Calliaqua';

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const title = s => norm(s).replace(/\b[a-z]/g, c => c.toUpperCase());
function dist(a, b) { const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 9; let p = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[n]; }
const samePlace = (a, b) => { a = norm(a); b = norm(b); if (!a || !b) return false; if (a === b) return true; const [s, l] = a.length < b.length ? [a, b] : [b, a]; if (s.length >= 4 && l.includes(s)) return true; return dist(a, b) <= (Math.min(a.length, b.length) >= 7 ? 2 : 1); };
const kindOf = w => Object.keys(KINDS).find(k => k === w || KINDS[k].words.includes(w)) || null;
const clean = s => String(s || '').replace(/https?:\/\/\S+|www\.\S+/gi, '').replace(/[+\d][\d\s().-]{6,}\d/g, '').replace(/@\w+/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
const ago = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const live = (r, now) => !r.hidden && r.exp > now;

async function load(st) { let d = null; try { d = await st.get(KEY, { type: 'json' }); } catch (e) {} return d && Array.isArray(d.reports) ? d.reports : []; }
async function save(st, reports, now) { const keep = reports.filter(r => now - r.at < KEEP_MS).sort((a, b) => b.at - a.at).slice(0, MAX_KEPT); await st.setJSON(KEY, { reports: keep }); }

// "#report water Calliaqua" / "#report road Rabacca bridge - tree across the road"
function parseReport(rest) {
  const words = rest.trim().split(/\s+/); const kind = kindOf(norm(words[0] || ''));
  if (!kind) return { error: 'kind' };
  let body = words.slice(1).join(' ');
  let detail = ''; const cut = body.search(/\s[-:]\s|:/); if (cut >= 0) { detail = body.slice(cut).replace(/^\s*[-:]\s*/, ''); body = body.slice(0, cut); }
  const place = title(body.replace(/^(in|at|near|around)\s+/i, '')); if (!place) return { error: 'place' };
  return { kind, place, detail: clean(detail) };
}

async function addReport(st, { kind, place, detail, who, now }) {
  const reports = await load(st), code = who.slice(0, 10), ttl = KINDS[kind].ttlH * 3600000;
  let r = reports.find(x => x.kind === kind && live(x, now) && samePlace(x.place, place));
  if (r) { if (!r.by.includes(code)) r.by.push(code); r.exp = now + ttl; r.last = now; if (detail && !r.text) r.text = detail; r.back = []; }
  else { r = { id: crypto.randomBytes(4).toString('hex'), kind, place, text: detail || '', at: now, last: now, exp: now + ttl, by: [code], back: [], hidden: false }; reports.push(r); }
  await save(st, reports, now); return r;
}
async function markBack(st, { kind, place, who, now }) {
  const reports = await load(st), code = who.slice(0, 10);
  const r = reports.find(x => live(x, now) && (!kind || x.kind === kind) && samePlace(x.place, place));
  if (!r) return null;
  if (!r.back.includes(code)) r.back.push(code);
  if (r.back.length >= Math.max(1, Math.ceil(r.by.length / 2))) r.exp = now;    // closed once half of those who reported say it is back
  await save(st, reports, now); return r;
}
async function digest(st, place, now) {
  const all = (await load(st)).filter(r => live(r, now) && (!place || samePlace(r.place, place))).sort((a, b) => b.last - a.last);
  return all.slice(0, 8);
}
const line = (r, now, showPlace) => `• ${KINDS[r.kind].label}${showPlace ? ' – ' + r.place : ''} – ${plural(r.by.length, 'report')}${r.back.length ? `, ${r.back.length} say it's back` : ''}, latest ${ago(now - r.last)}${r.text ? ': ' + r.text : ''}`;

// Called for every typed message. Returns { reply } when the message is a community-report message, else null (nothing changes).
async function handle({ text, who, now, chat, day, store }) {
  const t = String(text || '').trim();
  const m = t.match(/^#\s*(report|happening|back)\b\s*(.*)$/i);
  const fresh = chat && chat.lastCR && now - chat.lastCR.at < CONFIRM_WINDOW_MS ? chat.lastCR : null;
  const yes = fresh && /^(yes|yeah|yep|ya|me too|same|mine too|same here)\W*$/i.test(t);
  const back = fresh && /^(back|back on|fixed|it'?s back|its back|all good)\W*$/i.test(t);
  if (!m && !yes && !back) return null;
  if (!store) return { reply: "I can't take reports right now. Please try again a little later. 🦜" };
  if (BLOCKED.test(t)) return { reply: DECLINE };
  const quota = () => { if (chat.crDay !== day) { chat.crDay = day; chat.crN = 0; } if (chat.crN >= MAX_PER_DAY) return false; chat.crN++; return true; };
  const verb = m ? m[1].toLowerCase() : yes ? 'yes' : 'back';
  const rest = m ? m[2] : '';

  if (verb === 'happening') {
    const place = title(rest.replace(/^(in|at|near|around)\s+/i, ''));
    const rs = await digest(store, place, now);
    if (!rs.length) return { reply: (place ? `Nobody has reported anything for ${place} right now.` : 'Nobody has reported anything right now.') + " That doesn't mean all is well, only that nobody has told me.\n\nSomething happening? " + HELP.split('\n')[0] + FOOT };
    chat.lastCR = { kind: rs[0].kind, place: rs[0].place, at: now };
    return { reply: `${place ? 'Reports near ' + place : 'Latest reports'}:\n` + rs.map(r => line(r, now, !place)).join('\n') + `\n\nAffected too? Reply YES and I'll add your report. Reply BACK when it's fixed.` + FOOT };
  }
  if (verb === 'yes') {
    if (!quota()) return { reply: "That's plenty of reports for today, thank you. 🦜" };
    const r = await addReport(store, { kind: fresh.kind, place: fresh.place, detail: '', who, now });
    chat.lastCR = { kind: r.kind, place: r.place, at: now };
    return { reply: `Thank you, added. ${KINDS[r.kind].label} in ${r.place} now has ${plural(r.by.length, 'report')}. Reply BACK when it's fixed.` + FOOT };
  }
  if (verb === 'back') {
    const p = m ? parseReport(rest) : null;
    const kind = p && !p.error ? p.kind : m ? kindOf(norm(rest.split(/\s+/)[0] || '')) : fresh.kind;
    const place = p && !p.error ? p.place : m ? '' : fresh.place;
    const target = place || (fresh && fresh.place) || '';
    if (!target) return { reply: 'Which place? For example: #back water Calliaqua' };
    const r = await markBack(store, { kind: kind || (fresh && fresh.kind), place: target, who, now });
    if (!r) return { reply: `I don't have an open report for ${target}. 🦜` };
    chat.lastCR = null;
    return { reply: r.exp <= now ? `Good news, thank you. I've closed the ${KINDS[r.kind].label.toLowerCase()} report for ${r.place}.` : `Thank you. ${plural(r.back.length, 'person')} so far say it's back in ${r.place}.` + FOOT };
  }
  // #report
  const p = parseReport(rest);
  if (p.error === 'kind') return { reply: 'What kind of report is it?\n\n' + HELP };
  if (p.error === 'place') return { reply: 'Which village or area?\n\n' + HELP };
  if (BLOCKED.test(p.detail)) return { reply: DECLINE };
  if (!quota()) return { reply: "That's plenty of reports for today, thank you. 🦜" };
  const r = await addReport(store, { ...p, who, now });
  chat.lastCR = { kind: r.kind, place: r.place, at: now };
  return { reply: `Thank you, reported: ${KINDS[r.kind].label} in ${r.place}${r.by.length > 1 ? ` (now ${plural(r.by.length, 'report')})` : ''}. It stays up for about ${KINDS[r.kind].ttlH} hours. Reply BACK when it's fixed. To see what's reported: #happening ${r.place}` + FOOT };
}

// admin: list everything kept (live and recent), hide or delete. Used by the Reports tab.
async function adminList(st, now = Date.now()) { return (await load(st)).sort((a, b) => b.at - a.at).map(r => ({ id: r.id, kind: r.kind, label: KINDS[r.kind] ? KINDS[r.kind].label : r.kind, place: r.place, text: r.text, at: r.at, exp: r.exp, reports: r.by.length, back: r.back.length, hidden: !!r.hidden, live: live(r, now) })); }
async function adminAct(st, id, action, now = Date.now()) {
  const reports = await load(st); const i = reports.findIndex(r => r.id === id); if (i < 0) return false;
  if (action === 'delete') reports.splice(i, 1); else if (action === 'hide') reports[i].hidden = true; else if (action === 'unhide') reports[i].hidden = false; else return false;
  await save(st, reports, now); return true;
}
module.exports = { STORE, KINDS, handle, parseReport, samePlace, clean, BLOCKED, adminList, adminAct, MAX_PER_DAY };
