// Green Lane ASYCUDA fuzz test: random entries built on the lines learned from real ASYCUDA entries
// (beer and spirits excise per litre, bottle deposit levy, square metres), CARICOM goods with and
// without a certificate, insurance worked out or paid — and every XML checked against the tag
// structure of real SVG ASYCUDA exports.
// Run: node tests/fuzz-asycuda.js [cases] [seed]
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
let DOMParser; try { ({ DOMParser } = require('@xmldom/xmldom')); } catch (e) { ({ DOMParser } = require('/tmp/xd/node_modules/@xmldom/xmldom')); }
const SHAPE = require('./fixtures/asycuda-shape.json');
const AW = require('../netlify/functions/greenlane-data/svg-tariff-asycuda.json');
const HS = require('../netlify/functions/greenlane-data/svg-tariff-hs2022.json').lines;

const N = +process.argv[2] || 3000; let seed = +process.argv[3] || 20261202;
const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)], chance = p => rnd() < p, int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;

const learned = Object.keys(AW.lines || AW).filter(c => gl.line(c));
const ordinary = Object.keys(HS).filter(c => gl.line(c) && HS[c].vat != null && !HS[c].excise);
const litreLines = learned.filter(c => (gl.line(c).units || []).includes('LTR'));
const dblLines = learned.filter(c => gl.line(c).dbl);
const mtkLines = learned.filter(c => (gl.line(c).units || []).includes('MTK'));
const CARICOM = ['TT', 'BB', 'JM', 'GY', 'LC', 'GD', 'DM', 'AG'];
const OTHER = ['US', 'CN', 'GB', 'CA', 'FR', 'DE'];
const CUR = [['USD', 2.717], ['TTD', 0.4313], ['BBD', 1.3568], ['XCD', 1], ['GBP', 3.45]];
const FROM = [['Miami', 'US', 'USMIA'], ['MIA', 'US', 'USMIA'], ['Miami International Airport', 'US', 'USMIA'], ['Port of Spain', 'TT', 'TTPOS'], ['POS', 'TT', 'TTPOS'], ['TTPOS', 'TT', 'TTPOS'], ['JFK', 'US', 'USJFK'], ['Toronto', 'CA', null], ['', 'US', null]];
const SIZES = [[330, 'ml'], [355, 'ml'], [500, 'ml'], [750, 'ml'], [1, 'L'], [1.75, 'L'], [275, 'ml']];

// element paths in document order, the way the fixture was made: <null/> skipped, repeated attached-document groups collapsed
function paths(el, pre = '') { const out = []; for (let ch = el.firstChild; ch; ch = ch.nextSibling) { if (ch.nodeType !== 1 || ch.nodeName === 'null') continue; const p = pre + '/' + ch.nodeName; out.push(p, ...paths(ch, p)); } return out; }
function itemShape(item) { const out = [], cnt = {}; let ad = 0; for (const p of paths(item)) { if (p === '/Attached_documents' && ++ad > 1) continue; if (p.startsWith('/Attached_documents/') && (cnt[p] = (cnt[p] || 0) + 1) > 1) continue; out.push(p); } return out; }
const firstDiff = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return `at ${i}: real ${a[i]} / ours ${b[i]}`; return ''; };
const kids = (el, name) => { const o = []; for (let ch = el.firstChild; ch; ch = ch.nextSibling) if (ch.nodeType === 1 && ch.nodeName === name) o.push(ch); return o; };
const txt = (el, name) => { const e = el.getElementsByTagName(name)[0]; return e ? String(e.textContent).trim() : null; };

const fails = {}; let cases = 0, ready = 0, stat = { litres: 0, dbl: 0, mtk: 0, caricomClaimed: 0, caricomFull: 0, insPaid: 0 };
const fail = (name, k, info) => { (fails[name] = fails[name] || { n: 0, ex: [] }).n++; if (fails[name].ex.length < 3) fails[name].ex.push(`case ${k}: ${String(info).slice(0, 260)}`); };

for (let k = 0; k < N; k++) {
  cases++;
  try {
    const [cur, rate] = pick(CUR), nl = int(1, chance(0.1) ? 12 : 5);
    const lines = [], items = [], meta = [];
    for (let i = 0; i < nl; i++) {
      const r = rnd();
      const code = r < 0.25 && litreLines.length ? pick(litreLines) : r < 0.35 && dblLines.length ? pick(dblLines) : r < 0.42 && mtkLines.length ? pick(mtkLines) : r < 0.65 ? pick(learned) : pick(ordinary);
      const T = gl.line(code), q = int(1, 120), price = r2(0.5 + rnd() * 60);
      const origin = chance(0.4) ? pick(CARICOM) : pick(OTHER);
      const l = { description: 'Goods ' + i, quantity: q, unit: 'EA', unit_price: price, amount: r2(q * price), origin };
      const m = { code, T, origin, caricom: CARICOM.includes(origin) };
      if ((T.units || []).includes('LTR') || T.exciseKind === 'per' || T.dbl) {
        const [sz, u] = pick(SIZES); const per = int(6, 24);
        if (chance(0.5)) l.description = `Drinks ${per} x ${sz}${u}`, l.quantity = q, l.unit = 'case';
        else { if (chance(0.85)) l.litres = r2(q * per * (u === 'ml' ? sz / 1000 : sz)); if (chance(0.85)) l.containers = q * per; }
      }
      if ((T.units || []).includes('MTK') && chance(0.6)) l.sqm = r2(0.3 + rnd() * 4) * q;
      lines.push(l); items.push({ code, source: 'broker', confidence: 1 }); meta.push(m);
    }
    const [from, fromCtry, fromCode] = pick(FROM), hasTin = chance(0.9);
    const freight = r2(20 + rnd() * 900), insPaid = chance(0.2) ? r2(rnd() * 30) : null;
    const d = {
      invoice: { number: 'FZ-' + k, date: '2026-11-20', currency: cur, incoterm: 'FOB', seller: { name: 'TEST SUPPLIER', country: fromCtry }, buyer: { name: 'TEST BUYER' }, charges: { external_freight: freight }, lines },
      consigneeCode: hasTin ? 'T' + int(1000000, 9999999) : '',
      transport: { from, kind: chance(0.6) ? 'awb' : 'bl', number: '000-' + int(10000000, 99999999), pieces: int(1, 20), gross_kg: r2(5 + rnd() * 900), carrier: 'AMERIJET', flight_or_vessel: 'ADMIRAL BAY 3', nationality: pick(['US', 'VC', 'TT']) },
      manifest: { manifest_ref: '2026 ' + int(1, 90), location_code: pick(['AIACS', 'TSHED', 'UISAP']), packages: null, bol_nature: '23' },
      exchangeRate: rate, acks: {}, overrides: insPaid !== null ? { insurance: insPaid } : {}, items, documents: [],
    };
    d.manifest.bol_reference = d.transport.number; d.manifest.packages = d.transport.pieces; d.manifest.gross_kg = d.transport.gross_kg;
    // CARICOM: about half the time a certificate is supplied and the preference claimed
    const claim = meta.map(m => m.caricom && chance(0.5));
    claim.forEach((c, i) => { if (c) d.acks['pref' + i] = true; });
    if (claim.some(Boolean)) d.documents.push({ type: 'certificate', title: 'CARICOM certificate of origin' });
    // tick every other check the way a broker would, except the ones we test
    let p = gl.prepare(d);
    for (const c of p.checks) if (c.level === 'check' && c.ack && !/^pref|^mdc/.test(c.id || '') && !/square metres/.test(c.msg)) d.acks[c.id] = true;
    p = gl.prepare(d);

    // --- checks that must appear
    meta.forEach((m, i) => {
      const l = lines[i], pk = gl.packInfo(l);
      if (m.T.exciseKind === 'per' && m.T.exciseUnit === 'LTR' && pk.litres === null && !p.checks.some(c => c.level === 'stop' && new RegExp(`^Line ${i + 1}: excise`).test(c.msg))) fail('per-litre excise without litres not stopped', k, m.code);
      if (m.T.dbl && pk.containers === null && !p.checks.some(c => c.level === 'stop' && new RegExp(`^Line ${i + 1}: bottle deposit`).test(c.msg))) fail('bottle levy without a count not stopped', k, m.code);
      if ((m.T.units || []).includes('MTK') && !l.sqm && !p.checks.some(c => new RegExp(`^Line ${i + 1}: .*square metres`).test(c.msg) && c.fix)) fail('square metres not asked for', k, m.code);
      if ((m.T.units || []).includes('MTK') && l.sqm && p.checks.some(c => new RegExp(`^Line ${i + 1}: .*square metres`).test(c.msg) && c.level !== 'ok')) fail('square metres asked for though given', k, m.code);
      if (m.caricom && !claim[i] && m.T.duty > 0 && !p.checks.some(c => (c.id === 'pref' + i || c.id === 'mdc' + i))) fail('CARICOM line without a preference prompt', k, `${m.code} ${m.origin}`);
    });
    const lpStop = p.checks.some(c => c.level === 'stop' && /Place of loading/.test(c.msg)), tinStop = p.checks.some(c => c.level === 'stop' && /Consignee code/.test(c.msg));
    if (!hasTin && !tinStop) fail('missing consignee code not stopped', k, '');
    if (hasTin && tinStop) fail('consignee code given but stopped', k, '');
    if (fromCode && lpStop) fail('known departure place not found', k, from);
    if (!from && !lpStop) fail('no departure place but no stop', k, '');
    if (fromCode && !p.checks.some(c => c.level === 'ok' && c.msg.startsWith('Place of loading ' + fromCode))) fail('departure place mapped to the wrong code', k, `${from}: ${(p.checks.find(c => /Place of loading/.test(c.msg)) || {}).msg}`);
    if (lpStop && chance(0.5)) { d.manifest.departure_code = 'USMIA'; p = gl.prepare(d); }   // broker types the code
    if (p.checks.some(c => c.level !== 'ok' && /insurance/i.test(c.msg))) fail('insurance asked about', k, p.checks.find(c => /insurance/i.test(c.msg)).msg);
    for (const c of p.checks) if (c.level !== 'ok' && !c.fix && !c.go && !c.ack) fail('check with no way to resolve it', k, c.msg);
    if (!p.ready && !p.checks.some(c => c.level === 'stop')) fail('not ready, no stop says why', k, p.checks.filter(c => c.level !== 'ok').map(c => c.msg).join(' | '));
    if (!p.ready || p.stops) continue;   // the page holds the download behind 'Download anyway?' while a stop shows
    ready++;

    // --- duty
    const a = p.assessment;
    a.items.forEach((it, i) => {
      const m = meta[i], tx = Object.fromEntries(it.assessment.taxes.map(t => [t.type, t])), l = lines[i], pk = gl.packInfo(l);
      const icd = tx.ICD ? tx.ICD.amount : 0;
      if (m.caricom && claim[i]) { stat.caricomClaimed++; const want = gl.caricomRate(m.T, m.origin); if (want === 0 ? icd !== 0 : !(icd > 0)) fail(want === 0 ? 'CARICOM claimed with certificate but duty charged' : 'CARICOM group rate not charged', k, `${m.code} ${m.origin} ICD ${icd} (CARICOM rate ${want}%)`); if ((m.T.csc ?? 6) > 0 && !(tx.CSC && tx.CSC.amount > 0)) fail('CARICOM claimed: CSC dropped', k, m.code); if ((m.T.vat ?? 16) > 0 && !(tx.VAT && tx.VAT.amount > 0)) fail('CARICOM claimed: VAT dropped', k, m.code); }
      if (m.caricom && !claim[i]) { stat.caricomFull++; if (m.T.duty > 0 && !(icd > 0)) fail('CARICOM without certificate got duty-free', k, `${m.code} ${m.origin}`); }
      if (m.T.exciseKind === 'per' && m.T.exciseUnit === 'LTR') { stat.litres++; const want = r2(pk.litres * m.T.excise); if (!tx.EXT || Math.abs(tx.EXT.amount - want) > 0.01) fail('per-litre excise wrong', k, `${m.code} ${tx.EXT && tx.EXT.amount} vs ${want}`); }
      if (m.T.dbl) { stat.dbl++; const want = r2(pk.containers * m.T.dbl); if (!tx.DBL || Math.abs(tx.DBL.amount - want) > 0.01) fail('bottle levy wrong', k, `${m.code} ${tx.DBL && tx.DBL.amount} vs ${want}`); }
      const sum = r2(it.assessment.taxes.reduce((s, t) => s + t.amount, 0)); if (Math.abs(sum - it.assessment.total) > 0.011) fail('item taxes do not add to its total', k, `${sum} vs ${it.assessment.total}`);
      if (tx.VAT && tx.DBL) { const base = r2((it.assessment.cif ?? tx.VAT.base) || 0); if (Math.abs(tx.VAT.base - r2(it.assessment.cif + (tx.ICD ? tx.ICD.amount : 0) + (tx.CSC ? tx.CSC.amount : 0) + (tx.EXT ? tx.EXT.amount : 0))) > 0.02) fail('bottle levy leaked into the VAT base', k, `${tx.VAT.base} vs ${base}`); }
    });
    const due = r2(a.items.reduce((s, it) => s + it.assessment.total, 0)); if (Math.abs(due - a.totalDue) > 0.02) fail('items do not add to total due', k, `${due} vs ${a.totalDue}`);
    const ins = r2(a.items.reduce((s, it) => s + it.assessment.costsXCD.insurance, 0));
    if (insPaid) { stat.insPaid++; if (Math.abs(ins - r2(insPaid * rate)) > 0.01 * a.items.length + 0.01) fail('insurance paid not used', k, `${ins} vs ${r2(insPaid * rate)}`); }
    else { const want = Math.floor(r2(r2(lines.reduce((s, l) => s + l.amount, 0) + freight) * rate) + 1e-9) / 100; if (Math.abs(ins - want) > 0.01 * a.items.length + 0.01) /* ASYCUDA records it in EC$ */ fail('insurance not 1% of the C&F value in EC$ cut to the cent', k, `${ins} vs ${want}`); }

    // --- per-line procedures: relief only on that line, only on the taxes its code relieves; payable + relieved = full
    if (chance(0.35)) {
      const RULES = Object.values(gl.rules()).filter(r => r.relief && Object.keys(r.relief).length && r.regime !== 'warehousing' && !/^[78]/.test(r.cpc));
      const j = int(0, lines.length - 1), r = pick(RULES), dl = JSON.parse(JSON.stringify(d));
      Object.assign(dl.items[j], { cpc: r.cpc, nationalProcedure: r.add, ref: 'LREF-' + k }); dl.approvals = [{ reference: 'LREF-' + k }];
      let q = gl.prepare(dl); for (const c of q.checks) if (c.level === 'check' && c.ack && !/^pref|^mdc/.test(c.id || '')) dl.acks[c.id] = true; q = gl.prepare(dl);
      if (q.ready && !q.stops) {
        q.assessment.items.forEach((it, i) => {
          if (i !== j && Math.abs(it.assessment.total - a.items[i].assessment.total) > 0.011) fail('per-line procedure changed another line', k, `${r.code} on line ${j + 1}, line ${i + 1} ${it.assessment.total} vs ${a.items[i].assessment.total}`);
          for (const t of it.assessment.taxes) {
            if (t.relieved !== undefined && Math.abs(t.amount + t.relieved - t.full) > 0.011) fail('per-line relief: payable + relieved ≠ full', k, `${r.code} ${t.type}`);
            if (i === j && t.relieved && !r.relief[t.type] && !(t.type === 'EXT' && r.relief.EXC)) fail('per-line relief on a tax the code does not relieve', k, `${r.code} ${t.type}`);
          }
        });
        const xj = q.xml.split('<Item>')[j + 1] || ''; if (!xj.includes(`<Extended_customs_procedure>${r.cpc}<`) || !xj.includes(`<National_customs_procedure>${r.add}<`)) fail('per-line procedure missing from that item in the XML', k, r.code);
        stat.perLine = (stat.perLine || 0) + 1;
      } else if (!q.checks.some(c => c.level === 'stop')) fail('per-line entry not ready, no stop says why', k, r.code);
    }

    // --- XML against real ASYCUDA exports
    const errs = []; const doc = new DOMParser({ onError: (lv, m) => { if (lv !== 'warning') errs.push(m); } }).parseFromString(p.xml, 'text/xml');
    if (errs.length) { fail('XML not well-formed', k, errs[0]); continue; }
    const root = doc.documentElement;
    if (root.nodeName !== SHAPE.root) fail('XML root differs from ASYCUDA', k, root.nodeName);
    const gen = paths(root).filter(x => !x.startsWith('/Item'));
    if (gen.join() !== SHAPE.general.join()) fail('general segment shape differs from real exports', k, firstDiff(SHAPE.general, gen));
    const xi = kids(root, 'Item');
    if (xi.length !== lines.length) fail('item count differs', k, `${xi.length} vs ${lines.length}`);
    xi.forEach((el, i) => {
      const want = i === 0 ? SHAPE.item : SHAPE.item.filter(x => !x.startsWith('/Attached_documents'));   // real exports attach documents to item 1 only
      const sh = itemShape(el); if (sh.join() !== want.join()) fail('item shape differs from real exports', k, `item ${i + 1} ` + firstDiff(want, sh));
      if (txt(el, 'Commodity_code') !== meta[i].code.slice(0, 8) || txt(el, 'Precision_1') !== meta[i].code.slice(8)) fail('tariff code split wrong', k, `${txt(el, 'Commodity_code')}/${txt(el, 'Precision_1')} for ${meta[i].code}`);
      if (txt(el, 'Country_of_origin_code') !== meta[i].origin) fail('origin wrong in XML', k, `${txt(el, 'Country_of_origin_code')} vs ${meta[i].origin}`);
      const su = kids(el, 'Tarification')[0] ? kids(kids(el, 'Tarification')[0], 'Supplementary_unit') : [];
      const units = meta[i].T.units || ['NMB'];
      units.forEach((u, j) => {
        const s = su[j]; if (!s) { fail('supplementary unit missing', k, `${meta[i].code} ${u}`); return; }
        if (txt(s, 'Suppplementary_unit_code') !== u) fail('supplementary unit code wrong', k, `${meta[i].code}: ${txt(s, 'Suppplementary_unit_code')} vs ${u}`);
        const qv = txt(s, 'Suppplementary_unit_quantity'), pk = gl.packInfo(lines[i]);
        if (u === 'LTR' && pk.litres !== null && Math.abs(Number(qv) - pk.litres) > 0.005) fail('litres in XML wrong', k, `${qv} vs ${pk.litres}`);
        if (u === 'MTK' && lines[i].sqm && Math.abs(Number(qv) - lines[i].sqm) > 0.005) fail('square metres in XML wrong', k, `${qv} vs ${lines[i].sqm}`);
        if (u === 'MTK') stat.mtk++;
      });
    });
    if (/undefined|NaN|\[object/.test(p.xml)) fail('XML contains undefined/NaN', k, (p.xml.match(/.{40}(undefined|NaN|\[object).{20}/) || [''])[0]);
    const lpc = d.manifest.departure_code || fromCode; if (lpc && txt(root.getElementsByTagName('Place_of_loading')[0], 'Code') !== lpc) fail('place of loading wrong in XML', k, txt(root.getElementsByTagName('Place_of_loading')[0], 'Code'));
    if (txt(root.getElementsByTagName('Consignee')[0], 'Consignee_code') !== d.consigneeCode) fail('consignee code wrong in XML', k, '');
    xi.forEach((el, i) => { if (!txt(el, 'Marks1_of_packages')) fail('item without marks (ASYCUDA refuses it)', k, 'item ' + (i + 1)); if (!txt(el, 'Kind_of_packages_name')) fail('item without a package name', k, 'item ' + (i + 1)); });
    if (txt(root, 'Location_of_goods') !== d.manifest.location_code) fail('location of goods wrong', k, txt(root, 'Location_of_goods'));
  } catch (e) { fail('crash: ' + e.message.slice(0, 80), k, e.stack.split('\n')[1]); }
}
const names = Object.keys(fails).sort((a, b) => fails[b].n - fails[a].n);
console.log(`${cases} random ASYCUDA entries (${ready} complete, no stops) — per-litre excise ${stat.litres}, bottle levy ${stat.dbl}, square-metre units ${stat.mtk}, CARICOM claimed ${stat.caricomClaimed} / full rate ${stat.caricomFull}, insurance paid ${stat.insPaid}, per-line procedures ${stat.perLine || 0}`);
if (!names.length) console.log('ALL INVARIANTS HELD');
for (const n of names) { console.log(`\nFAIL ×${fails[n].n}  ${n}`); for (const e of fails[n].ex) console.log('   ' + e); }
process.exitCode = names.length ? 1 : 0;
