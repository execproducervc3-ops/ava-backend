// Green Lane actions that need nothing outside the engine itself: the tariff, duty and checks, the XML,
// procedure codes and places. The server answers them with this module, and so does the browser when the
// internet is down (offline mode), so the two can never give different answers.
const gl = require('./greenlane-core');
const M = require('./greenlane-match');

function localAction(action, body, q) {
  body = body || {}; q = q || {};
  if (action === 'prepare') return gl.prepare(body.draft || {});
  if (action === 'note') return { text: gl.note(body.draft || {}, Number(body.i) || 0) };
  if (action === 'codes') { const c = gl.codes(); return { packages: c.packages, cpc: gl.cpcList().codes, models: gl.cpcList().models }; }
  if (action === 'place') {
    const P = gl.codes().places || {}, s = String(q.q || '').toLowerCase();
    const hits = Object.entries(P).filter(([k, v]) => k.toLowerCase().startsWith(s) || v.toLowerCase().includes(s)).slice(0, 20);
    return { places: hits.map(([code, name]) => ({ code, name })) };
  }
  if (action === 'tariff') return { lines: tariffSearch(q.q), headings: [] };
  if (action === 'procList') {
    const words = gl.searchWords(q.q);
    const scored = Object.values(gl.rules()).map(r => ({ r, t: gl.searchText(r) })).filter(x => !words.length || words.every(w => gl.matches(x.t, w)));
    // direct entries before warehouse routes, then by code
    scored.sort((a, b) => (a.r.route === 'direct' ? 0 : 1) - (b.r.route === 'direct' ? 0 : 1) || a.r.code.localeCompare(b.r.code));
    return { rows: scored.slice(0, 40).map(x => x.r).map(r => ({ code: r.code, cpc: r.cpc, add: r.add, description: r.description, relief_text: r.relief_text, confidence: r.confidence, regime: r.regime, route: r.route })) };
  }
  if (action === 'procSuggest') return { suggestions: gl.suggestProcedure(body.draft || {}, body.remembered || []) };
  if (action === 'batchMatch') return M.matchDrop(body.reads, body.houses);
  if (action === 'savings') return gl.savings(body.draft || {});
  return undefined;
}

// Every word must appear (simple plural handling) in the line's own text; or the code's first digits.
function tariffSearch(text) {
  const s = String(text || '').toLowerCase().trim(), T = gl.tariff(), res = [];
  const digits = s.replace(/[^0-9]/g, '');
  const words = s.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !/^\d+$/.test(w)).map(w => w.replace(/(ies|es|s)$/, ''));
  for (const code of Object.keys(T)) {
    const h = gl.hsDesc(code); const d = `${T[code].desc || ''} ${h.subheading} ${h.heading}`.toLowerCase();
    if ((digits.length >= 4 && !words.length && code.startsWith(digits)) || (words.length && words.every(w => d.includes(w)))) { const L = gl.line(code); if (!L.subLines) res.push(L); }   // general lines with sub-lines under them aren't declarable
    if (res.length >= 60) break;
  }
  return res;
}

const LOCAL_ACTIONS = ['prepare', 'note', 'codes', 'place', 'tariff', 'procList', 'procSuggest', 'batchMatch', 'savings'];
module.exports = { localAction, tariffSearch, LOCAL_ACTIONS };
