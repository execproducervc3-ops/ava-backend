// Green Lane batch fuzz test, shaped like a forwarder's air cargo (Swift Pac: Aguadilla to Argyle, house waybills
// BQN…, shed AIACS, IM4 4000-000 with the odd concession line). Each case is one manifest with many customers and
// a random pile of dropped invoice pages: multi-page invoices, several invoices per waybill, customers with the
// same surname, names written differently on the invoice, invoices for customers not on the manifest, waybill
// pages, unreadable photos, pages dropped in any order. Then every entry is built, moved and exported.
//
// What must always hold:
//   - a document is never put in the wrong customer's entry (the costly mistake), and never guessed for a stranger
//   - every dropped page ends up in exactly one place, and pages of two customers never mix
//   - clear evidence (the waybill number or customer code on the document) always places it
//   - moving a document to another entry and back leaves both entries exactly as they were
//   - each entry has all its invoices' lines, each invoice's charges stay on its own goods, the duty adds up,
//     and the ASYCUDA file has the shape of real exports, with per-line procedures where set
//   - through the server: the batch shows each entry's status, and the batch download gives one file per ready entry
//
// Run: node tests/fuzz-batch.js [batches] [seed]
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x'; process.env.GL_SESSION_SECRET ||= 'fuzz-batch';
const fs = require('fs'), path = require('path');
const { DOMParser } = require('@xmldom/xmldom');   // dev dependency
const mem = new Map();
const fakeStore = () => ({ get: async k => mem.has(k) ? JSON.parse(mem.get(k)) : null, setJSON: async (k, v) => mem.set(k, JSON.stringify(v)), delete: async k => mem.delete(k), list: async ({ prefix }) => ({ blobs: [...mem.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })) }) });
const bp = require.resolve('@netlify/blobs'); require.cache[bp] = { id: bp, filename: bp, loaded: true, exports: { getStore: fakeStore, connectLambda: () => {} } };
const gl = require('../netlify/functions/greenlane-core.js'); gl.authed = async e => (e.headers || {})['x-gl-pass'] === 'owner-test';
const { handler } = require('../netlify/functions/greenlane.js');
const { matchDrop } = require('../netlify/functions/greenlane-match.js');
const SHAPE = require('./fixtures/asycuda-shape.json');
const HS = require('../netlify/functions/greenlane-data/svg-tariff-hs2022.json').lines;
const call = async (action, body, q = {}) => { const r = await handler({ httpMethod: 'POST', queryStringParameters: { action, ...q }, headers: { 'x-gl-pass': 'owner-test' }, body: JSON.stringify(body || {}) }); return { status: r.statusCode, ...JSON.parse(r.body) }; };

// the page's own functions: reading pages into an entry, adding and taking out dropped documents
const page = fs.readFileSync(path.join(__dirname, '../public/greenlane/index.html'), 'utf8');
const grab = re => { const m = page.match(re); if (!m) throw new Error('not found in page: ' + re); return m[0]; };
const src = [/function toNum\(v\) \{[^\n]*\n/, /function tidyNumbers\(r\) \{[\s\S]*?\n\}\n/, /function merge\(reads\) \{[\s\S]*?\n\}\n/, /function procForRegime\(regime\) \{[\s\S]*?\n\}\n/, /function houseDraft\(h\) \{[\s\S]*?\n\}\n/, /function applyPrefill\(d, pf\) \{[\s\S]*?\n\}\n/,
  /const READ_NOISE = [^\n]*\n/, /function draftFromReads\(reads, prefill, useManifestList\) \{[\s\S]*?\n\}\n/,
  /const nkey = [^\n]*\n/, /const hasV = [^\n]*\n/, /const fillEmpty = [^\n]*\n/, /function partsOf\(I\) \{[\s\S]*?\n\}\n/, /function setParts\(I, P\) \{[\s\S]*?\n\}\n/,
  /const holdItems = [^\n]*\n/, /const NEW_ITEM = [^\n]*\n/, /const placeItems = [^\n]*\n/, /function addToDraft\(d, n, g, label\) \{[\s\S]*?\n\}\n/, /function removeGroup\(d, g\) \{[\s\S]*?\n\}\n/].map(grab).join('\n');
const LineAcks = require('../public/greenlane/line-acks.js');
const PG = B => new Function('B', 'LineAcks', src + ';return { draftFromReads, houseDraft, addToDraft, removeGroup }')(B, LineAcks);

const N = +process.argv[2] || 300; let seed = +process.argv[3] || 20261202;
const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)], chance = p => rnd() < p, int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clone = o => JSON.parse(JSON.stringify(o));

const FIRST = ['JOHN', 'MARY', 'PETER', 'KEISHA', 'ANDRE', 'SHONTELLE', 'DWAYNE', 'MARCIA', 'KEVIN', 'TAMIKA', 'ROHAN', 'NATALIE', 'CURTIS', 'JENELLE', 'OTIS', 'SADE'];
const LAST = ['SMITH', 'JAMES', 'JOHN', 'BALLANTYNE', 'COMMISSIONG', 'DA SILVA', 'GONSALVES', 'HAZELLS', 'BROWNE', 'PROVIDENCE', 'CUPID', 'WILLIAMS', 'DOUGLAS', 'MAYERS', 'FRASER', 'LEWIS', 'BACCHUS', 'QUASHIE'];
const BIZ = ['GIBSON BUILDING SUPPLIES', 'KINGSTOWN HARDWARE', 'GRENADINES MARINE', 'COREAS HAZELLS', 'BEQUIA BEACH TRADING', 'ARNOS VALE AUTO PARTS', 'UNION ISLAND PROVISIONS', 'CALLIAQUA PHARMACY', 'MESOPOTAMIA FARMS', 'LAYOU BAKERY', 'GEORGETOWN ELECTRICAL', 'CANOUAN SUPPLIES'];
const SELLERS = ['AMAZON.COM', 'HOME DEPOT', 'WALMART', 'BEST BUY', 'WEST MARINE', 'ACE WHOLESALE', 'SHEIN', 'EBAY SELLER', 'AUTOZONE', 'COSTCO', 'NAPA AUTO', 'OFFICE DEPOT'];
const CODES = Object.keys(HS).filter(c => gl.line(c) && HS[c].vat != null && !HS[c].excise && !(gl.line(c).units || []).some(u => u === 'LTR' || u === 'MTK'));
const CUR = [['USD', 2.717], ['USD', 2.717], ['USD', 2.717], ['GBP', 3.45]];
const RULES = Object.values(gl.rules()).filter(r => r.relief && Object.keys(r.relief).length && r.regime !== 'warehousing' && !/^[78]/.test(r.cpc));

// how a customer's name may be printed on an invoice
function variant(name, isBiz) {
  const w = name.split(' ');
  if (isBiz) return pick([name, name + ' LTD', name.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) + ' Ltd.', name + ' INC', 'Attn: ' + name]);
  const [f, ...l] = w;
  return pick([name, `${l.join(' ')}, ${f}`, `${f[0]}${f.slice(1).toLowerCase()} ${l.map(x => x[0] + x.slice(1).toLowerCase()).join(' ')}`, `${f} ${pick(['A', 'B', 'K', 'M'])} ${l.join(' ')}`, `Mr ${name}`, `${name} c/o Swift Pac`, `${f[0]} ${l.join(' ')}`, `${f[0]}. ${l.map(x => x[0] + x.slice(1).toLowerCase()).join(' ')}`]);
}

const fails = {}; const stat = { batches: 0, houses: 0, docs: 0, placed: 0, wrong: 0, strays: 0, pick: 0, evidence: 0, entries: 0, ready: 0, consolidated: 0, perLine: 0, moves: 0, mixedCur: 0, server: 0 };
const fail = (name, k, info) => { (fails[name] = fails[name] || { n: 0, ex: [] }).n++; if (fails[name].ex.length < 3) fails[name].ex.push(`batch ${k}: ${String(info).slice(0, process.env.LONG ? 4000 : 300)}`); };

function paths(el, pre = '') { const out = []; for (let ch = el.firstChild; ch; ch = ch.nextSibling) { if (ch.nodeType !== 1 || ch.nodeName === 'null') continue; const p = pre + '/' + ch.nodeName; out.push(p, ...paths(ch, p)); } return out; }
function itemShape(item) { const out = [], cnt = {}; let ad = 0; for (const p of paths(item)) { if (p === '/Attached_documents' && ++ad > 1) continue; if (p.startsWith('/Attached_documents/') && (cnt[p] = (cnt[p] || 0) + 1) > 1) continue; out.push(p); } return out; }
const kids = (el, name) => { const o = []; for (let ch = el.firstChild; ch; ch = ch.nextSibling) if (ch.nodeType === 1 && ch.nodeName === name) o.push(ch); return o; };

(async () => {
for (let k = 0; k < N; k++) {
  stat.batches++;
  try {
    // ---- the manifest: one flight, many customers (some with the same surname, some businesses)
    const nh = int(4, chance(0.15) ? 60 : 25), houses = [], used = new Set();
    for (let i = 0; i < nh; i++) {
      let isBiz = chance(0.3) && BIZ.some(b => !used.has(b)), name;
      do { name = isBiz ? pick(BIZ) : `${pick(FIRST)} ${pick(LAST)}`; } while (used.has(name)); used.add(name);
      const key = 'BQN' + (2500 + k * 100 + i);
      houses.push({ key, bol_reference: key, line_number: i + 2, consignee: name, isBiz, consignee_code: chance(0.7) ? 'C' + int(1000000, 9999999) : '', packages: int(1, 8), package_code: pick(['PX', 'CT', 'BX', 'PK']),
        gross_kg: r2(2 + rnd() * 400), freight: r2(15 + rnd() * 600), currency: 'USD', location_code: 'AIACS', departure: 'PRBQN', exporter: pick(SELLERS), marks: 'AS ADDR.', kind: 'awb' });
    }
    stat.houses += nh;
    // ---- the invoices: none for some customers, several for others, and a few for people not on this manifest
    const docs = [];   // { house (key or null), number, pages: [read], evidence }
    let n = 0;
    const strangers = int(0, 2);
    const owners = [...houses.flatMap(h => Array(chance(0.25) ? 0 : chance(0.25) ? int(2, 3) : 1).fill(h)), ...Array(strangers).fill(null)];
    for (const h of owners) {
      const isBiz = h ? h.isBiz : chance(0.3), who = h ? h.consignee : `${pick(FIRST)} STRANGER${int(1, 99)}`;
      const [cur, rate] = pick(CUR), nl = int(1, 6), lines = [];
      for (let i = 0; i < nl; i++) { const q = int(1, 30), pr = r2(1 + rnd() * 120); lines.push({ description: 'Goods ' + (++n), quantity: q, unit: 'EA', unit_price: pr, amount: r2(q * pr), origin: 'US' }); }
      const number = pick(['', '#', 'INV-', 'SP-', 'ORD ']) + int(100000, 999999);
      const ev = h && chance(0.3) ? 'waybill' : h && h.consignee_code && chance(0.25) ? 'code' : 'name';
      const refs = ev === 'waybill' ? [pick([h.key, h.key.replace('BQN', 'BQN '), 'HAWB ' + h.key])] : ev === 'code' ? [h.consignee_code] : [];
      const charges = chance(0.4) ? { internal_freight: r2(rnd() * 40), other: chance(0.3) ? r2(rnd() * 15) : null, discount: chance(0.2) ? r2(rnd() * 20) : null } : {};
      // split into pages: header on page 1; later pages carry the number most of the time, the name rarely
      const np = Math.min(nl, chance(0.25) ? int(2, 3) : 1), per = Math.ceil(nl / np), pages = [];
      for (let p = 0; p < np; p++) {
        const first = p === 0, last = p === np - 1, carry = first || chance(0.7);
        pages.push({ documents: [{ type: 'invoice', title: 'Invoice' }], invoice: { number: carry ? number : '', date: '2026-11-20', currency: cur, incoterm: 'FOB',
          seller: first ? { name: pick(SELLERS), country: 'US' } : {}, buyer: first || chance(0.1) ? { name: variant(who, isBiz) } : {}, references: first ? refs : [],
          lines: lines.slice(p * per, (p + 1) * per), charges: last ? charges : {}, total: last ? r2(lines.reduce((s, l) => s + l.amount, 0)) : null }, uncertain: [] });
      }
      docs.push({ house: h ? h.key : null, number, pages, evidence: h ? ev : 'stranger', lines, charges, currency: cur, rate });
    }
    if (!docs.length) continue;
    // ---- the drop: whole invoices in any order; most invoices' pages together, a few spread through the pile
    const order = shuffle(docs.map((d, i) => i)), reads = [], truth = [];
    for (const i of order) { const d = docs[i]; d.pages.forEach(p => { reads.push(clone(p)); truth.push(i); }); }
    for (let s = 0; s < int(0, 2); s++) { const i = int(0, reads.length - 1), j = int(0, reads.length - 1);
      if ((reads[i].invoice.number || reads[i].invoice.buyer.name) && (reads[j].invoice.number || reads[j].invoice.buyer.name)) { [reads[i], reads[j]] = [reads[j], reads[i]]; [truth[i], truth[j]] = [truth[j], truth[i]]; } }
    const extra = [];
    if (chance(0.3)) { reads.push(null); truth.push(-1); extra.push('unread'); }
    if (chance(0.3)) { reads.push({ documents: [{ type: 'asycuda_waybill' }], manifest: { bol_reference: 'BQN9' + k, consignee: 'NEW CUSTOMER' } }); truth.push(-2); extra.push('waybill'); }

    const m = matchDrop(reads, houses.map(h => ({ key: h.key, bol_reference: h.bol_reference, consignee: h.consignee, consignee_code: h.consignee_code, exporter: h.exporter, gross_kg: h.gross_kg })));
    // every page in exactly one group
    const seen = m.groups.flatMap(g => g.pages).sort((a, b) => a - b);
    if (seen.join() !== reads.map((_, i) => i).join()) fail('a page went missing or was used twice', k, seen.join());
    const placedTo = {};   // doc index -> house it went to
    for (const g of m.groups) {
      const owners2 = [...new Set(g.pages.map(p => truth[p]))];
      if (g.kind === 'unread') { if (owners2.join() !== '-1') fail('an unreadable page grouped with others', k, owners2.join()); continue; }
      if (g.kind === 'waybill') { if (owners2.join() !== '-2') fail('an invoice page taken for a waybill', k, owners2.join()); continue; }
      const hs = [...new Set(owners2.map(i => docs[i] ? docs[i].house : 'x'))];
      if (hs.length > 1) fail('pages of two customers grouped as one document', k, `${g.label}: ${hs.join(' + ')} ` + JSON.stringify(g.pages.map(p => [p, truth[p], reads[p].invoice.number, (reads[p].invoice.buyer||{}).name||'', reads[p].invoice.total, reads[p].invoice.lines.map(l => l.amount)])));
      stat.docs++;
      const d = docs[owners2[0]];
      if (g.house) {
        stat.placed++;
        if (hs.length > 1 || g.house !== d.house) { stat.wrong++; fail(d.house ? 'document put in the WRONG customer\'s entry' : 'a stranger\'s invoice was put in someone\'s entry', k, `${g.label} → ${g.house} (belongs to ${d.house || 'nobody on this manifest'}; ${g.how}; evidence ${d.evidence})`); }
        else owners2.forEach(i => { placedTo[i] = g.house; });
      } else {
        stat.pick++;
        if (!d.house) stat.strays++;
        if (hs.length === 1 && d.house && (d.evidence === 'waybill' || d.evidence === 'code') && g.pages.includes(reads.findIndex((r, i) => truth[i] === owners2[0] && r && r.invoice && (r.invoice.references || []).length)))
          fail('waybill number or customer code on the invoice, but not placed', k, `${g.label} (${d.evidence}) candidates ${g.candidates.map(c => c.key + ':' + c.score).join(' ')}`);
        if (d.house && hs.length === 1 && g.candidates.length && !g.candidates.some(c => c.key === d.house) && d.evidence !== 'name') fail('right waybill not among the ones offered', k, g.label);
      }
      if (d.evidence === 'waybill' || d.evidence === 'code') stat.evidence++;
    }

    if (process.env.DBG2) for (const g of m.groups) { const hs = g.pages.map(p => truth[p] >= 0 ? docs[truth[p]].house : truth[p]); if (hs.includes(process.env.DBG2)) console.log('G', g.kind, g.house, g.label, JSON.stringify(g.pages.map(p => [p, reads[p] && reads[p].invoice.number, reads[p] && reads[p].invoice.total, reads[p] && reads[p].invoice.lines.length, reads[p] && reads[p].invoice.charges])), hs.join()); }
    // ---- build each entry from what was placed (and pick the rest by hand, as the operator would)
    const B = { manifestRef: '2026 ' + int(1, 90), flight: 'FX' + int(100, 999) }, P = PG(B);
    const entries = {};   // house key -> { d, docs: [doc index] }
    const byGroup = m.groups.filter(g => g.kind === 'invoice' || g.kind === 'other');
    for (const g of byGroup) {
      const owner = truth[g.pages[0]], d = docs[owner]; if (!d || !d.house) continue;
      const key = g.house || d.house;   // placed by Green Lane, or picked by the operator
      if (g.house && g.house !== d.house) continue;
      const h = houses.find(x => x.key === key);
      const e = entries[key] = entries[key] || { d: P.draftFromReads([], P.houseDraft(h)).draft, docs: [], gid: [] };
      const gid = 'g' + k + '_' + g.pages.join('_');
      const nd = P.draftFromReads(g.pages.map(p => clone(reads[p]))).draft;
      P.addToDraft(e.d, nd, gid, g.label); e.docs.push(...new Set(g.pages.map(p => truth[p]))); e.gid.push(gid);
    }
    for (const [key, e] of Object.entries(entries)) {
      stat.entries++;
      const mine = [...new Set(e.docs)].map(i => docs[i]);
      const want = mine.reduce((s, x) => s + x.lines.length, 0);
      if (e.d.invoice.lines.length !== want) { fail('entry is missing lines from its invoices', k, `${key}: ${e.d.invoice.lines.length} vs ${want}`); continue; }
      const nInv = new Set(mine.map(x => x.number.replace(/[^A-Za-z0-9]/g, '').toUpperCase())).size;
      const looseParts = (e.d.invoice.parts || []).filter(pp => !String(pp.number || '').trim() && !(pp.seller || {}).name).length; if (looseParts) stat.looseParts = (stat.looseParts || 0) + 1;
      if (nInv > 1) { stat.consolidated++; if ((e.d.invoice.parts || []).length - looseParts !== nInv) fail('several invoices, but not kept as separate invoices', k, `${key}: ${(e.d.invoice.parts || []).length} parts vs ${nInv} ` + JSON.stringify((e.d.invoice.parts || []).map((pp, i) => [pp.number, pp.total, e.d.invoice.lines.filter(l => l.part === i).map(l => l.amount)])) + ' docs ' + JSON.stringify(mine.map(x => [x.number, x.pages.map(pg => [pg.invoice.number, pg.invoice.total, pg.invoice.lines.map(l => l.amount)])])) + ' gids ' + e.gid.join(',')); }
      if (e.d.invoice.buyer.name !== houses.find(x => x.key === key).consignee) fail('consignee name not the manifest\'s', k, `${key}: ${e.d.invoice.buyer.name}`);
      if (e.d.manifest.bol_reference !== key || e.d.manifest.location_code !== 'AIACS') fail('manifest details lost from the entry', k, JSON.stringify(e.d.manifest));

      // the broker's work: a tariff line per line, the odd concession line, the consignee code
      e.d.items = e.d.invoice.lines.map(() => ({ code: pick(CODES), source: 'broker', confidence: 1 }));
      if (!e.d.consigneeCode) e.d.consigneeCode = 'C' + int(1000000, 9999999);
      e.d.acks = {}; e.d.exchangeRate = mine[0].rate;
      let pl = -1, rule = null;
      if (chance(0.2) && e.d.items.length > 1) { pl = int(0, e.d.items.length - 1); rule = pick(RULES); Object.assign(e.d.items[pl], { cpc: rule.cpc, nationalProcedure: rule.add, ref: 'APP-' + k }); e.d.approvals = [{ reference: 'APP-' + k }]; }

      // ---- move round trip: one document out to another customer's entry and back again
      if (e.gid.length && chance(0.3)) {
        const g0 = e.gid[0], before = clone(e.d), other = houses.find(x => x.key !== key);
        const od = P.draftFromReads([], P.houseDraft(other)).draft, od0 = clone(od);
        const taken = clone(e.d); const lines0 = taken.invoice.lines.filter(l => l._g === g0).map(({ _g, part, ...l }) => l);
        P.removeGroup(e.d, g0);
        const nd = { invoice: { ...(before.invoice.parts ? (before.invoice.parts.find(p => p._g === g0) || before.invoice.parts[0]) : before.invoice), lines: lines0, parts: undefined } };
        P.addToDraft(od, nd, g0, 'moved'); P.removeGroup(od, g0);
        P.addToDraft(e.d, nd, g0, 'moved back');
        stat.moves++;
        const tidy = i => JSON.stringify(Object.fromEntries(Object.entries(i).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length))));
        if (tidy(od.invoice) !== tidy(od0.invoice)) fail('moving a document away left something behind', k, `${tidy(od.invoice).slice(0, 160)} vs ${tidy(od0.invoice).slice(0, 80)}`);
        const ls = d => JSON.stringify(d.invoice.lines.map(l => [l.description, l.amount]).sort());
        const kept = d => JSON.stringify(d.invoice.lines.map((l, i) => l._g === g0 ? null : [l.description, (d.items[i] || {}).code, (d.items[i] || {}).cpc || '']).filter(Boolean).sort());
        if (ls(e.d) !== ls(before)) fail('moving a document back did not restore its lines', k, `${key}: ${e.d.invoice.lines.length} vs ${before.invoice.lines.length}`);
        if (kept(e.d) !== kept(before)) fail('moving one document disturbed the tariff lines of the others', k, key);
        e.d.invoice.lines.forEach((l, i) => { if (!e.d.items[i] || !e.d.items[i].code) e.d.items[i] = { code: pick(CODES), source: 'broker', confidence: 1 }; });   // the broker classifies the returned lines again
        if (pl >= 0) { const at = e.d.items.findIndex(it => it.cpc); pl = at; }
      }

      // ---- prepare and check the entry (the broker fills Box 21's nationality, which no manifest gives)
      e.d.transport = { ...e.d.transport, nationality: 'US' };
      let p = gl.prepare(e.d); for (const c of p.checks) if (c.level === 'check' && c.ack) e.d.acks[c.id] = true; p = gl.prepare(e.d);
      const curs = new Set(mine.map(x => x.currency));
      if (curs.size > 1) { stat.mixedCur++; if (!p.checks.some(c => c.level === 'stop' && /currenc/i.test(c.msg))) fail('invoices in different currencies on one entry, not stopped', k, key); continue; }
      for (const c of p.checks) if (c.level !== 'ok' && !c.fix && !c.go && !c.ack) fail('check with no way to resolve it', k, c.msg);
      if (looseParts && (e.d.invoice.parts || []).length > 1 && !gl.prepare({ ...e.d, acks: {} }).checks.some(c => /no invoice number or supplier/.test(c.msg))) fail('a loose page in an entry was not flagged', k, key);
      if (!p.ready || p.stops) { if (!p.checks.some(c => c.level === 'stop')) fail('entry not ready, no stop says why', k, key); continue; }
      stat.ready++;
      // each invoice's own charges stay on its own goods
      const folded = gl.foldParts(e.d).invoice.lines, goods = mine.reduce((s, x) => s + x.lines.reduce((a, l) => a + l.amount, 0), 0);
      if (nInv > 1 && !looseParts) { const extras = mine.reduce((s, x) => s + (x.charges.internal_freight || 0) + (x.charges.other || 0) - Math.abs(x.charges.discount || 0), 0);
        const sum = r2(folded.reduce((s, l) => s + l.amount, 0)); if (Math.abs(sum - r2(goods + extras)) > 0.02 * mine.length) fail('invoice charges lost or doubled across invoices', k, `${key}: ${sum} vs ${r2(goods + extras)} ` + JSON.stringify((e.d.invoice.parts || []).map(pp => [pp.number, pp.charges])) + ' docs ' + JSON.stringify(mine.map(x => [x.number, x.charges, x.pages.map(pg => [pg.invoice.number, pg.invoice.charges])])));
        for (const x of mine) { const kx = x.number.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), pi = e.d.invoice.parts.findIndex(pp => String(pp.number).replace(/[^A-Za-z0-9]/g, '').toUpperCase() === kx);
          const got = r2(folded.filter(l => l.part === pi).reduce((s, l) => s + l.amount, 0)), exp = r2(x.lines.reduce((a, l) => a + l.amount, 0) + (x.charges.internal_freight || 0) + (x.charges.other || 0) - Math.abs(x.charges.discount || 0));
          if (Math.abs(got - exp) > 0.02) fail('an invoice\'s charges landed on another invoice\'s goods', k, `${key} ${x.number}: ${got} vs ${exp}`); } }
      const a = p.assessment, due = r2(a.items.reduce((s, it) => s + it.assessment.total, 0));
      if (Math.abs(due - a.totalDue) > 0.02) fail('items do not add to total due', k, `${due} vs ${a.totalDue}`);
      if (a.items.some(it => it.assessment.total < 0)) fail('negative duty on an item', k, key);
      // the ASYCUDA file
      const errs = [], doc = new DOMParser({ onError: (lv, msg) => { if (lv !== 'warning') errs.push(msg); } }).parseFromString(p.xml, 'text/xml');
      if (errs.length) { fail('XML not well-formed', k, errs[0]); continue; }
      const root = doc.documentElement, gen = paths(root).filter(x => !x.startsWith('/Item'));
      if (gen.join() !== SHAPE.general.join()) fail('general segment shape differs from real exports', k, key);
      const xi = kids(root, 'Item');
      if (xi.length !== e.d.invoice.lines.length) fail('item count differs from the lines', k, `${xi.length} vs ${e.d.invoice.lines.length}`);
      xi.forEach((el, i) => { const want2 = i === 0 ? SHAPE.item : SHAPE.item.filter(x => !x.startsWith('/Attached_documents')); if (itemShape(el).join() !== want2.join()) fail('item shape differs from real exports', k, `${key} item ${i + 1}`); });
      if (/undefined|NaN|\[object/.test(p.xml)) fail('XML contains undefined/NaN', k, key);
      if (!p.xml.includes(`<Code>${key}</Code>`) && !p.xml.includes(`>${key}<`)) fail('waybill number missing from the XML', k, key);
      if (process.env.DBG === key) console.log('DBG', JSON.stringify({ docs: mine.map(x => [x.number, x.lines.length, x.pages.map(pg => [pg.invoice.number, pg.invoice.lines.length, (pg.invoice.seller||{}).name||''])]), parts: e.d.invoice.parts, num: e.d.invoice.number, gids: e.gid }));
      const ivs = (p.xml.match(/<Attached_document_code>IV05</g) || []).length; if (!looseParts && ivs !== Math.max(1, nInv)) fail('one IV05 per invoice expected', k, `${key}: ${ivs} vs ${nInv}`);
      if (pl >= 0 && rule) { stat.perLine++; const xj = p.xml.split('<Item>')[pl + 1] || ''; if (!xj.includes(`<Extended_customs_procedure>${rule.cpc}<`)) fail('per-line procedure missing from its item', k, `${key} line ${pl + 1} ${rule.code}`);
        p.xml.split('<Item>').slice(1).forEach((x, i) => { if (i !== pl && !x.includes('<Extended_customs_procedure>4000<')) fail('another line lost the entry\'s 4000 procedure', k, `${key} line ${i + 1}`); }); }
      e.p = p;
    }

    // ---- through the server, every tenth batch: batch statuses and the batch download
    if (k % 10 === 0 && Object.keys(entries).length) {
      stat.server++;
      const b = await call('batchSave', { batch: { name: 'Fuzz ' + k, manifestRef: B.manifestRef, houses: houses.map(h => ({ ...h, status: 'waiting' })) } });
      const saved = {};
      for (const [key, e] of Object.entries(entries)) {
        const bs = e.p ? 'ready' : 'invoice';
        const r = await call('save', { entry: { draft: e.d, totalDue: e.p ? e.p.assessment.totalDue : null, status: 'draft', batch: { id: b.id, key }, batchStatus: bs } });
        if (!r.id) { fail('server would not save an entry', k, JSON.stringify(r).slice(0, 120)); continue; } saved[key] = { id: r.id, bs };
      }
      const got = await call('batchGet', null, { id: b.id });
      for (const h of got.houses) {
        const s = saved[h.key];
        if (s && (h.entryId !== s.id || h.status !== s.bs)) fail('batch row does not show its entry', k, `${h.key}: ${h.status}/${h.entryId} vs ${s.bs}/${s.id}`);
        if (!s && h.entryId) fail('a waybill with no invoice got an entry', k, h.key);
      }
      const x = await call('batchXml', { id: b.id });
      const readyKeys = Object.entries(entries).filter(([, e]) => e.p).map(([key]) => key).sort();
      const files = (x.files || []).filter(f => f.ready && !f.stops).map(f => f.key).sort();
      if (files.join() !== readyKeys.join()) fail('batch download: ready files differ from ready entries', k, `${files.length} vs ${readyKeys.length}`);
      for (const f of x.files || []) { const h = houses.find(y => y.key === f.key); if (f.consignee !== h.consignee || !f.bol || !f.consigneeCode || !f.invoice) fail('batch download file not labelled with its customer', k, JSON.stringify({ ...f, xml: undefined })); }
      for (const f of x.files || []) if (f.ready && !f.stops && entries[f.key].p && Math.abs(f.totalDue - entries[f.key].p.assessment.totalDue) > 0.01) fail('batch download total differs from the entry', k, f.key);
      const one = Object.keys(saved)[0];
      if (one) { await call('deleteEntry', { id: saved[one].id }); const g2 = await call('batchGet', null, { id: b.id }); const h = g2.houses.find(y => y.key === one); if (h.entryId || h.status !== 'waiting') fail('deleting an entry did not free its waybill', k, `${one}: ${h.status}/${h.entryId}`); }
    }
  } catch (e) { fail('crash: ' + e.message.slice(0, 100), k, e.stack.split('\n').slice(1, 3).join(' ')); }
}
const names = Object.keys(fails).sort((a, b) => fails[b].n - fails[a].n);
const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '-';
console.log(`${stat.batches} batches, ${stat.houses} waybills, ${stat.docs} dropped documents`);
console.log(`  placed by Green Lane ${stat.placed} (${pct(stat.placed, stat.docs)}), wrong ${stat.wrong}; left for the operator ${stat.pick} (of them strangers ${stat.strays}); with waybill no. or customer code ${stat.evidence}`);
console.log(`  entries ${stat.entries} (consolidated ${stat.consolidated}, mixed currency ${stat.mixedCur}), complete ${stat.ready}, per-line procedures ${stat.perLine}, moves out and back ${stat.moves}, server round trips ${stat.server}, entries with a loose page flagged ${stat.looseParts || 0}`);
if (!names.length) console.log('ALL INVARIANTS HELD');
for (const nm of names) { console.log(`\nFAIL ×${fails[nm].n}  ${nm}`); for (const e of fails[nm].ex) console.log('   ' + e); }
process.exitCode = names.length ? 1 : 0;
})();
