// Green Lane tariff and procedure rules: no clashes.
// Every SVG tariff line, every line learned from real ASYCUDA entries, every Customs procedure code and its relief, and the
// weight ranges, checked for contradictions: the same line with two rates, a line and its own sub-lines both declarable,
// EPA above the general rate, a tax both relieved and payable, codes off Customs' list, impossible ranges.
// Hard clashes fail the test; oddities that may be real (an unusual rate) are listed for a person to look at.
// Run: node tests/tariff-rules.js [--all]   (--all prints every oddity, not the first few)
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
const ONLINE_REMOVED = new Set((() => { try { return JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../netlify/functions/greenlane-data/svg-tariff-online.json'), 'utf8')).removed || []; } catch (e) { return []; } })());
const HS = require('../netlify/functions/greenlane-data/svg-tariff-hs2022.json').lines;
const AW = require('../netlify/functions/greenlane-data/svg-tariff-asycuda.json').lines;
const HSD = require('../netlify/functions/greenlane-data/hs2022-desc.json');
const CPC = require('../netlify/functions/greenlane-data/svg-cpc.json');
const CODES = require('../netlify/functions/greenlane-data/codes.json');
const W = require('../netlify/functions/greenlane-weight.js');
const ALL = process.argv.includes('--all');
const clashes = {}, odd = {};
const add = (bag, name, info) => { (bag[name] = bag[name] || []).push(info); };
const clash = (n, i) => add(clashes, n, i), oddity = (n, i) => add(odd, n, i);

// ---- tariff lines (the SVG tariff, HS 2022)
const codes = Object.keys(HS);
const isNum = v => typeof v === 'number' && Number.isFinite(v);
for (const c of codes) {
  const r = HS[c];
  if (!/^\d{11}$/.test(c)) clash('tariff line code is not 11 digits', c);
  if (!String(r.desc || '').trim()) oddity('no description in the published tariff (the HS text is used)', c);
  for (const f of ['import_duty', 'csc', 'vat']) if (r[f] !== null && r[f] !== undefined && (!isNum(r[f]) || r[f] < 0)) clash(`tariff line ${f} is not a rate`, `${c}: ${r[f]}`);
  if (isNum(r.import_duty) && r.import_duty > 100) oddity('impossible duty in the published tariff (the broker is asked for ASYCUDA\'s rate)', `${c} ${r.desc}: ${r.import_duty}%`);
  if (isNum(r.vat) && ![0, 10, 11, 15, 16].includes(r.vat)) oddity('unusual VAT rate', `${c} ${r.desc}: ${r.vat}%`);
  if (isNum(r.csc) && ![0, 3, 5, 6].includes(r.csc)) oddity('unusual CSC rate', `${c} ${r.desc}: ${r.csc}%`);
  if (isNum(r.epa) && isNum(r.import_duty) && r.epa > r.import_duty) oddity('EPA above the general rate in the published tariff (ignored)', `${c} ${r.desc}: EPA ${r.epa}% > ${r.import_duty}%`);
  if (!HSD[c.slice(0, 4)] && !HSD[c.slice(0, 6)]) oddity('heading not in the HS 2022 descriptions', c);
  const T = gl.line(c);
  if (!T && ONLINE_REMOVED.has(c)) { oddity('in the PDF but not in Customs\' online tariff (dropped)', c); continue; }
  if (!T) { clash('tariff line not usable by the engine', c); continue; }
  if (!String(T.desc || '').trim()) clash('tariff line with no description at all', c);
  if (T.epa !== null && T.epa !== undefined && T.epa >= T.duty) clash('engine would use an EPA rate not below the general rate', `${c}: ${T.epa} vs ${T.duty}`);
  if (T.duty > 100 && !T.suspect) clash('engine uses an impossible duty rate without asking', `${c}: ${T.duty}%`);
  if (T.exciseKind === 'per' && !T.exciseUnit) oddity('specific excise with no unit (left to ASYCUDA, flagged on the entry)', `${c} ${T.desc}: ${T.excise}`);
  if (T.excise !== null && T.excise !== undefined && !T.exciseKind) clash('excise with no kind (ad valorem or per unit)', `${c}: ${T.excise}`);
  if (T.dbl && !/^22/.test(c)) clash('bottle deposit levy outside chapter 22 (beverages)', `${c} ${T.desc}`);
  for (const u of T.units || []) if (!/^[A-Z0-9]{3}$/.test(u)) clash('supplementary unit code not ASYCUDA-shaped', `${c}: ${u}`);
}
// a line and its own sub-lines both declarable: "73239300000" (undivided) beside "73239310000" (divided) under the same split
const by = (n) => { const m = new Map(); for (const c of codes) { const k = c.slice(0, n); m.set(k, [...(m.get(k) || []), c]); } return m; };
for (const [hs6, list] of by(6)) {
  const undivided = list.find(c => c.slice(6) === '00000'), divided = list.filter(c => c.slice(6, 8) !== '00');
  if (undivided && divided.length) { oddity('general line beside its own national split (stopped, never offered)', `${undivided} with ${divided.slice(0, 3).join(', ')}`);
    if (!(gl.line(undivided) || {}).subLines) clash('general line with sub-lines not flagged by the engine', undivided);
    if (gl.linesUnder(hs6).some(x => x.code === undivided)) clash('general line with sub-lines offered to the classifier', undivided); }
}
for (const [hs8, list] of by(8)) {
  const undivided = list.find(c => c.slice(8) === '000'), divided = list.filter(c => c.slice(8) !== '000');
  if (undivided && divided.length) { oddity('general line beside its own sub-lines (stopped, never offered)', `${undivided} with ${divided.slice(0, 3).join(', ')}`);
    if (!(gl.line(undivided) || {}).subLines) clash('general line with sub-lines not flagged by the engine', undivided);
    if (gl.linesUnder(hs8.slice(0, 6)).some(x => x.code === undivided)) clash('general line with sub-lines offered to the classifier', undivided); }
}
// the same goods description twice under one subheading at different rates
for (const [hs6, list] of by(6)) {
  const seen = new Map();
  for (const c of list) { const k = String(HS[c].desc || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); if (!k || /^other\b/.test(k)) continue;
    const o = seen.get(k); if (o && HS[o].import_duty !== HS[c].import_duty) oddity('the same short description twice under one subheading, at different duty (descriptions cut short in the tariff)', `${o} ${HS[o].import_duty}% / ${c} ${HS[c].import_duty}%: "${HS[c].desc}"`); seen.set(k, c); }
}
// CARICOM (Mdc's) lines: the CARICOM-only line should not charge more than the general line beside it (else the "saving" is a cost)
for (const c of codes) { if (!/mdc/i.test(HS[c].desc || '')) continue;
  const sib = by(8).get(c.slice(0, 8)).filter(x => x !== c && !/mdc/i.test(HS[x].desc || ''));
  for (const s2 of sib) if (isNum(HS[s2].import_duty) && HS[c].import_duty > HS[s2].import_duty) oddity("CARICOM (Mdc's) line dearer than the general line beside it", `${c} ${HS[c].import_duty}% vs ${s2} ${HS[s2].import_duty}%`); }

// ---- lines learned from real ASYCUDA entries: they must agree with the tariff where both have the line
for (const [c, a] of Object.entries(AW)) {
  if (!/^\d{11}$/.test(c)) { clash('learned line code is not 11 digits', c); continue; }
  const h = HS[c], T = gl.line(c);
  if (!T) clash('learned line not usable by the engine', c);
  if (!h) { oddity('learned from ASYCUDA, not in the published tariff (used as learned)', `${c} ${a.desc} ${a.duty}%`); continue; }
  if (isNum(a.duty) && isNum(h.import_duty) && a.duty !== h.import_duty) oddity('ASYCUDA and the published tariff differ on duty (ASYCUDA used)', `${c} ${a.desc}: ASYCUDA ${a.duty}% / tariff ${h.import_duty}% (engine uses ${T && T.duty}%)`);
  if (isNum(a.vat) && isNum(h.vat) && a.vat !== h.vat) oddity('ASYCUDA and the published tariff differ on VAT (ASYCUDA used)', `${c}: ${a.vat}% / ${h.vat}%`);
  if (T && isNum(a.vat) && T.vat !== a.vat) clash('engine does not use the VAT seen in ASYCUDA', `${c}: ${T.vat} / ${a.vat}`);
  if (isNum(a.csc) && isNum(h.csc) && a.csc !== h.csc) oddity('ASYCUDA and the published tariff differ on CSC (ASYCUDA used)', `${c}: ${a.csc}% / ${h.csc}%`);
  if (T && isNum(a.duty) && T.duty !== a.duty) clash('engine does not use the rate seen in ASYCUDA', `${c}: engine ${T.duty}% / ASYCUDA ${a.duty}%`);
}

// ---- Customs procedure codes and their relief
const TAXES = new Set(['ICD', 'CSC', 'VAT', 'EXC', 'EXT', 'DBL', 'VSUR', 'SUR']);
const listed = new Set(CPC.codes.map(x => `${x.cpc} ${x.add}`));
const R = gl.rules();
const dupList = CPC.codes.map(x => `${x.cpc} ${x.add}`).filter((k, i, a) => a.indexOf(k) !== i);
for (const k of new Set(dupList)) { const ds = new Set(CPC.codes.filter(x => `${x.cpc} ${x.add}` === k).map(x => x.desc)); ds.size > 1 ? clash('procedure code listed twice with different meanings', `${k}: ${[...ds].join(' / ')}`) : oddity('procedure code listed twice, identically', k); }
for (const [code, r] of Object.entries(R)) {
  if (code !== `${r.cpc} ${r.add}`) clash('procedure rule filed under the wrong code', `${code} vs ${r.cpc} ${r.add}`);
  if (!listed.has(code)) clash("procedure rule for a code not on Customs' list", code);
  if (!gl.validCpc(r.cpc, r.add)) clash('procedure rule for a code the engine rejects', code);
  for (const [t, v] of Object.entries(r.relief || {})) {
    if (!TAXES.has(t)) clash('relief on an unknown tax', `${code}: ${t}`);
    if (!isNum(v) || v < 0 || v > 100) clash('relief share not between 0 and 100%', `${code}: ${t} ${v}`);
    if ((r.payable || []).includes(t) && v > 0) clash('a tax both relieved and payable', `${code}: ${t}`);
  }
  for (const t of r.payable || []) if (!TAXES.has(t)) clash('payable tax unknown', `${code}: ${t}`);
  const first = String(r.cpc)[0];
  if (r.regime === 'warehousing' && first !== '7') oddity('warehousing regime on a code not starting 7', code);
  if (first === '7' && r.regime && !/warehous/i.test(r.regime)) oddity('code starting 7 not marked warehousing', `${code}: ${r.regime}`);
  if (first === '1' && Object.keys(r.relief || {}).length) clash('an export procedure relieving import taxes', code);
}
for (const k of listed) if (!R[k]) oddity("procedure on Customs' list with no rule (treated as no relief)", k);

// ---- weight ranges
for (const [tbl, T] of [['chapter', W.CHAPTER], ['heading', W.HEADING], ['piece', W.PIECE]]) for (const [k, v] of Object.entries(T)) {
  if (!Array.isArray(v) || v.length !== 2 || !(v[0] > 0) || !(v[1] > v[0])) clash(`weight ${tbl} range impossible`, `${k}: ${JSON.stringify(v)}`);
  if (tbl === 'heading' && W.CHAPTER[k.slice(0, 2)]) { const C = W.CHAPTER[k.slice(0, 2)]; if (v[1] < C[0] || v[0] > C[1]) oddity('heading weight range outside its chapter range', `${k} ${JSON.stringify(v)} vs chapter ${JSON.stringify(C)}`); }
  if (tbl !== 'piece' && !codes.some(c => c.startsWith(k))) oddity(`weight ${tbl} with no tariff lines`, k);
}

// ---- package and place codes
const pk = Object.entries(CODES.packages);
for (const [code, name] of pk) if (!/^[A-Z0-9]{2}$/.test(code) || !String(name).trim()) clash('package code malformed', `${code}: ${name}`);
for (const [code, name] of Object.entries(CODES.places)) if (!/^[A-Z]{2}[A-Z0-9]{3}$/.test(code)) clash('place code is not a UN/LOCODE', `${code}: ${name}`);
for (const [code, name] of Object.entries(gl.LOCATION_NAMES || {})) if (!/^[A-Z0-9]{3,8}$/.test(code) || !String(name).trim()) clash('location of goods code malformed', `${code}: ${name}`);

// ---- the engine's handling of the misreads, on a real entry
{ const mk = (code, origin = 'CN', extra = {}) => ({ invoice: { number: 'R-1', date: '2026-11-20', currency: 'USD', incoterm: 'FOB', seller: { name: 'S', country: 'US' }, buyer: { name: 'B' }, charges: {}, lines: [{ description: 'Goods', quantity: 1, unit: 'EA', unit_price: 100, amount: 100, origin }] },
    transport: { kind: 'awb', number: 'BQN1', from: 'Aguadilla', pieces: 1, gross_kg: 5, freight: 20 }, manifest: { manifest_ref: '2026 38', bol_reference: 'BQN1', packages: 1, package_code: 'PK', gross_kg: 5, location_code: 'AIACS', bol_nature: '23' }, consigneeCode: 'C0000001', exchangeRate: 2.717, acks: {}, overrides: {}, items: [{ code, ...extra }] });
  const p1 = gl.prepare(mk('20019000000'));
  if (!p1.checks.some(c => c.level === 'stop' && /more specific lines/.test(c.msg))) clash('a general line with sub-lines is not stopped on an entry', '20019000000');
  const p2 = gl.prepare(mk('91131000000'));
  if (!p2.checks.some(c => c.level === 'stop' && /can't be right/.test(c.msg) && c.fix)) clash('an impossible duty is not stopped with a way to give the rate', '91131000000');
  const d3 = mk('91131000000', 'CN', { rate: 20 }); let p3 = gl.prepare(d3); for (const c of p3.checks) if (c.level === 'check' && c.ack) d3.acks[c.id] = true; p3 = gl.prepare(d3);
  const icd = p3.assessment && (p3.assessment.items[0].assessment.taxes.find(t => t.type === 'ICD') || {}).rate;
  if (icd !== 20) clash("the broker's rate from ASYCUDA is not used on an impossible line", `ICD rate ${icd}`);
  const d4 = mk('07104010000', 'FR'); d4.acks.pref0 = true; const p4 = gl.prepare(d4);
  const r4 = p4.assessment && (p4.assessment.items[0].assessment.taxes.find(t => t.type === 'ICD') || {}).rate;
  if (r4 !== 5) clash('a misread EPA rate is charged instead of the general rate', `ICD rate ${r4}`);
  if (gl.savings(mk('07104010000', 'FR')).items.some(x => x.kind === 'origin')) clash('a misread EPA rate is offered as a saving', '07104010000');
}

// ---- report
const cn = Object.keys(clashes), on = Object.keys(odd);
console.log(`${codes.length} tariff lines, ${Object.keys(AW).length} learned from ASYCUDA, ${Object.keys(R).length} procedure rules (${listed.size} codes listed), ${Object.keys(W.CHAPTER).length + Object.keys(W.HEADING).length + Object.keys(W.PIECE).length} weight ranges, ${pk.length} package codes`);
if (!cn.length) console.log('NO CLASHES');
for (const n of cn) { console.log(`\nCLASH ×${clashes[n].length}  ${n}`); for (const x of clashes[n].slice(0, ALL ? 1e9 : 6)) console.log('   ' + x); }
if (on.length) console.log('\n— To look at (may be correct):');
for (const n of on) { console.log(`  ${odd[n].length} × ${n}${ALL ? '' : ': ' + odd[n].slice(0, 3).join(' | ')}`); if (ALL) for (const x of odd[n]) console.log('     ' + x); }
process.exitCode = cn.length ? 1 : 0;
