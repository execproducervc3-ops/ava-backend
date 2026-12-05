// Green Lane fuzz on real ASYCUDA entries: each case takes a real SVG import entry (IM4 XML exported from ASYCUDA),
// changes it at random — in the file itself (amounts, rates, freight, weights, blanked or missing fields, lines
// reordered, duplicated or dropped) and in the opened entry (currencies, origins, procedure codes, lines split, prices
// changed) — and runs it through Green Lane. Changed entries have no Customs answer to compare with, so the test checks
// that Green Lane agrees with itself:
//   nothing crashes; every figure is a real, non-negative number; each line's taxes add up to the line, and the lines
//   to the entry; the entry file reads back, with one item per line and header totals that are the sum of the items;
//   reopening Green Lane's own file gives the same duty and tariff lines (round trip); the order of the lines doesn't
//   change the duty; splitting a line in two doesn't change it beyond rounding; raising a price never lowers the duty.
// The unchanged files must still match what ASYCUDA charged.
// The real files are client data and never go in the repo: point the test at them.
// Run: node tests/fuzz-real.js [cases] [seed] [folder]     (folder defaults to $GL_REAL_DIR, then /mnt/user-data/uploads)
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const fs = require('fs'), path = require('path');
const gl = require('../netlify/functions/greenlane-core.js');
const OE = require('../public/greenlane/open-entry.js');
const LA = require('../public/greenlane/line-acks.js');
const HS = require('../netlify/functions/greenlane-data/svg-tariff-hs2022.json').lines;

const N = +process.argv[2] || 2000; let seed = +process.argv[3] || 20261205;
const DIR = process.argv[4] || process.env.GL_REAL_DIR || '/mnt/user-data/uploads';
const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)], chance = p => rnd() < p, int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
const clone = o => JSON.parse(JSON.stringify(o));

// ---- the real import entries (registered IM4s with taxes)
let files = [];
try { files = fs.readdirSync(DIR).filter(f => /\.xml$/i.test(f)); } catch (e) {}
const REAL = files.map(f => ({ name: f.replace(/^[0-9a-f]{8}-/, ''), xml: fs.readFileSync(path.join(DIR, f), 'utf8') }))
  .filter(r => /<Type_of_declaration>\s*IM/.test(r.xml) && /<(General_procedure_code|Declaration_gen_procedure_code)>\s*4/.test(r.xml) && /<Serial_number>\s*C/.test(r.xml) && /<Totals_taxes>\s*[1-9]/.test(r.xml));
if (!REAL.length) { console.log(`No real ASYCUDA import entries in ${DIR}: nothing to fuzz (pass a folder, or set GL_REAL_DIR).`); process.exit(0); }

const ORDINARY = Object.keys(HS).filter(c => gl.line(c) && HS[c].vat != null && !HS[c].excise);
const CARICOM = ['TT', 'BB', 'JM', 'GY', 'LC', 'GD'], OTHER = ['US', 'CN', 'GB', 'JP', 'CA', 'DE'];
const CUR = [['USD', 2.717], ['TTD', 0.4313], ['BBD', 1.3568], ['XCD', 1], ['GBP', 3.45], ['EUR', 3.05]];

const fails = {}; const fail = (name, k, info) => { (fails[name] = fails[name] || { n: 0, ex: [] }).n++; if (fails[name].ex.length < 3) fails[name].ex.push(`case ${k}: ${String(info).slice(0, 300)}`); };
const stat = { cases: 0, opened: 0, assessed: 0, files: 0, roundTrips: 0, declined: 0, fileMut: 0, draftMut: 0 };

// ---- prepare as a broker would: confirm the routine checks, but never claim a preference or exemption the file didn't
function run(d) {
  let p = gl.prepare(d);
  for (let i = 0; i < 2; i++) { let more = false; for (const c of p.checks) if (c.ack && c.id && !/^(pref|mdc)/.test(c.id) && !d.acks[c.id]) { d.acks[c.id] = true; more = true; } if (!more) break; p = gl.prepare(d); }
  return p;
}
const T = x => OE.parseXml(x);
const kids = (n, t) => (n ? n.kids.filter(k => k.tag === t) : []);
const at = (n, p) => p.split('/').reduce((x, t) => x && kids(x, t)[0], n);
const tx = (n, p) => { const x = at(n, p); return x ? x.text.trim() : ''; };
const num = (n, p) => { const v = tx(n, p); return v === '' ? null : Number(v); };

// ---- changes made to the file itself, as text, so the opener meets odd but possible files
function mutateXml(xml) {
  const ops = [];
  const nth = (re) => { const all = [...xml.matchAll(re)]; return all.length ? pick(all) : null; };
  const n = int(1, 3);
  for (let j = 0; j < n; j++) {
    const op = pick(['amount', 'rate', 'freight', 'weight', 'blank', 'drop', 'reorder', 'duplicate', 'packages', 'decimals']);
    if (op === 'amount' || op === 'freight' || op === 'weight' || op === 'packages' || op === 'rate') {
      const tag = { amount: 'Amount_foreign_currency', freight: 'Amount_foreign_currency', weight: pick(['Gross_weight_itm', 'Net_weight_itm']), packages: 'Number_of_packages', rate: pick(['Rate', 'Currency_rate']) }[op];
      const m = nth(new RegExp(`<${tag}>([0-9.]+)</${tag}>`, 'g')); if (!m) continue;
      const v = Number(m[1]), nv = op === 'packages' ? int(1, 40) : op === 'rate' ? r2(pick([0.4313, 2.717, 1, 1.3568, 3.45, v * (0.5 + rnd())])) || 1 : r2(v * pick([0, 0.01, 0.5, 1.1, 2, 10, 137]) + (chance(0.2) ? 0.005 : 0));
      xml = xml.slice(0, m.index) + `<${tag}>${nv}</${tag}>` + xml.slice(m.index + m[0].length); ops.push(`${op} ${v}→${nv}`);
    } else if (op === 'blank') {
      const tag = pick(['Commercial_Description', 'Country_of_origin_code', 'Kind_of_packages_code', 'Consignee_code', 'Identity', 'Nationality', 'Place_of_loading', 'Currency_code']);
      const m = nth(new RegExp(`<${tag}>[^<]*</${tag}>`, 'g')); if (!m) continue;
      xml = xml.slice(0, m.index) + `<${tag}><null/></${tag}>` + xml.slice(m.index + m[0].length); ops.push(`blank ${tag}`);
    } else if (op === 'decimals') {
      const m = nth(/<Amount_foreign_currency>([0-9]+)\.([0-9]+)<\/Amount_foreign_currency>/g); if (!m) continue;
      const nv = `${m[1]}.${m[2]}${int(0, 9)}${int(0, 9)}`; xml = xml.slice(0, m.index) + `<Amount_foreign_currency>${nv}</Amount_foreign_currency>` + xml.slice(m.index + m[0].length); ops.push('more decimals');
    } else {
      const items = [...xml.matchAll(/<Item>[\s\S]*?<\/Item>/g)]; if (!items.length) continue;
      const first = items[0].index, last = items[items.length - 1].index + items[items.length - 1][0].length;
      let list = items.map(m => m[0]);
      if (op === 'drop' && list.length > 1) { list.splice(int(0, list.length - 1), 1); ops.push('drop a line'); }
      else if (op === 'reorder' && list.length > 1) { list = list.map(v => [rnd(), v]).sort((a, b) => a[0] - b[0]).map(x => x[1]); ops.push('reorder'); }
      else if (op === 'duplicate' && list.length < 90) { const i = int(0, list.length - 1); list.splice(i, 0, list[i]); ops.push('duplicate a line'); }
      else continue;
      xml = xml.slice(0, first) + list.join('\n') + xml.slice(last);
    }
  }
  return { xml, ops };
}

// ---- changes made to the opened entry, as a broker editing it might
function mutateDraft(d) {
  const ops = [];
  for (let j = 0, n = int(1, 3); j < n; j++) {
    const L = d.invoice.lines;   // fresh each time: moving lines makes new arrays
    const op = pick(['price', 'currency', 'origin', 'code', 'cpc', 'freight', 'insurance', 'split', 'qty', 'addLine', 'removeLine']);
    const i = int(0, L.length - 1), l = L[i];
    if (op === 'price') { const f = pick([0.1, 0.5, 2, 3.3, 25]); l.amount = r2((l.amount || 1) * f); ops.push(`line ${i + 1} price ×${f}`); }
    else if (op === 'currency') { const [c, r] = pick(CUR); d.invoice.currency = c; d.exchangeRate = r; ops.push(`invoice in ${c}`); }
    else if (op === 'origin') { const o = pick([...CARICOM, ...OTHER]); l.origin = o; ops.push(`line ${i + 1} from ${o}`); }
    else if (op === 'code') { const c = pick(ORDINARY); d.items[i] = { code: c, source: 'broker', confidence: 1 }; ops.push(`line ${i + 1} → ${c}`); }
    else if (op === 'cpc') { const it = d.items[i]; if (chance(0.5)) { it.cpc = '4000'; it.add = pick(['000', '000']); } else { delete it.cpc; delete it.add; } ops.push(`line ${i + 1} normal procedure`); }
    else if (op === 'freight') { const ch = d.invoice.charges = d.invoice.charges || {}; ch.external_freight = r2((ch.external_freight || 100) * pick([0, 0.5, 2, 7])); ops.push(`freight ${ch.external_freight}`); }
    else if (op === 'insurance') { d.overrides = d.overrides || {}; if (chance(0.5)) { delete d.overrides.insurance; ops.push('insurance worked out (1%)'); } else { d.overrides.insurance = r2(rnd() * 200); ops.push(`insurance ${d.overrides.insurance}`); } }
    else if (op === 'split' && (l.amount || 0) > 1) { const a = r2(l.amount / 2); const b = { ...clone(l), amount: r2(l.amount - a) }; l.amount = a;
      for (const k of ['quantity', 'net_kg', 'gross_kg', 'litres', 'sqm', 'containers']) if (num2(l[k])) { const h = l[k] / 2; l[k] = h; b[k] = h; }
      const it = clone(d.items[i]); moveLines(d, [...L.keys()].flatMap(x => x === i ? [x, -1] : [x]), () => ({ line: b, item: it })); ops.push(`split line ${i + 1}`); }
    else if (op === 'qty') { l.quantity = int(1, 500); ops.push(`line ${i + 1} qty ${l.quantity}`); }
    else if (op === 'addLine' && L.length < 90) { const c = pick(ORDINARY); moveLines(d, [...L.keys(), -1], () => ({ line: { description: 'Added goods', quantity: int(1, 20), unit: 'EA', amount: r2(rnd() * 900 + 1), origin: pick(OTHER), net_kg: r2(rnd() * 30 + 0.1) }, item: { code: c, source: 'broker', confidence: 1 } })); ops.push(`add a line ${c}`); }
    else if (op === 'removeLine' && L.length > 1) { moveLines(d, [...L.keys()].filter(x => x !== i)); ops.push(`remove line ${i + 1}`); }
  }
  // weights a broker changes keep adding up: drop each line's own gross if they no longer match the waybill
  return ops;
}
const num2 = v => typeof v === 'number' && isFinite(v) && v > 0;
// lines moved as the page moves them: each line's item and line-numbered confirmations go with it
// order[newIndex] = old index (-1 for a new line)
function moveLines(d, order, make) {
  const L = d.invoice.lines, I = d.items;
  d.invoice.lines = order.map((o, n) => (o >= 0 ? L[o] : make(n).line)); d.items = order.map((o, n) => (o >= 0 ? I[o] : make(n).item));
  d.acks = LA.remap(d.acks, order);
}
const isVehicle = code => /^87(0[1-5]|11)/.test(String(code || ''));   // duty and surcharge per vehicle: two half-vehicles are two vehicles

// ---- the checks on one assessed entry
function checkAll(k, label, d, p) {
  const A = p.assessment;
  const bad = [];
  const fin = (v, w) => { if (typeof v !== 'number' || !isFinite(v) || v < -0.005) bad.push(`${w}=${v}`); };
  fin(A.totalDue, 'totalDue');
  let sum = 0;
  A.items.forEach((it, i) => { const a = it.assessment; fin(a.total, `line ${i + 1} total`); fin(a.customsValue, `line ${i + 1} CIF`);
    let s = 0; for (const t of a.taxes) { fin(t.amount, `line ${i + 1} ${t.type}`); s += t.amount || 0; }
    if (Math.abs(r2(s) - a.total) > 0.011) fail('line taxes add up to the line', k, `${label} line ${i + 1}: ${r2(s)} vs ${a.total}`);
    sum += a.total; });
  if (bad.length) fail('every figure is a real, non-negative number', k, `${label}: ${bad.slice(0, 4).join(', ')}`);
  if (Math.abs(r2(sum) - A.totalDue) > 0.011 * Math.max(1, A.items.length)) fail('lines add up to the entry', k, `${label}: ${r2(sum)} vs ${A.totalDue}`);
  if (A.items.length !== d.invoice.lines.length) fail('one assessed item per invoice line', k, `${label}: ${A.items.length} vs ${d.invoice.lines.length}`);
  if (!p.xml) return;
  stat.files++;
  let G; try { G = T(p.xml); } catch (e) { fail('entry file reads back', k, `${label}: ${e.message}`); return; }
  const GI = kids(G, 'Item');
  if (GI.length !== A.items.length) fail('one item in the file per line', k, `${label}: ${GI.length} vs ${A.items.length}`);
  const sCIF = GI.reduce((s, it) => s + (num(it, 'Valuation_item/Total_CIF_itm') || 0), 0), sCost = GI.reduce((s, it) => s + (num(it, 'Valuation_item/Total_cost_itm') || 0), 0);
  const hCIF = num(G, 'Valuation/Total_CIF'), hCost = num(G, 'Valuation/Total_cost'), tol = 0.011 * Math.max(1, GI.length);
  if (hCIF !== null && Math.abs(hCIF - sCIF) > tol) fail('header Total_CIF is the sum of the items', k, `${label}: ${hCIF} vs ${r2(sCIF)}`);
  if (hCost !== null && Math.abs(hCost - sCost) > tol) fail('header Total_cost is the sum of the items', k, `${label}: ${hCost} vs ${r2(sCost)}`);
  if (num(G, 'Property/Nbers/Total_number_of_items') !== null && num(G, 'Property/Nbers/Total_number_of_items') !== GI.length) fail('item count in the header', k, `${label}: ${num(G, 'Property/Nbers/Total_number_of_items')} vs ${GI.length}`);
  // round trip: Green Lane's own file opens to the same entry
  let o2; try { o2 = OE.open(p.xml, 'roundtrip.xml'); } catch (e) { fail('reopening our file never crashes', k, `${label}: ${e.message}`); return; }
  if (!o2 || !o2.draft) { fail('our own file reopens', k, `${label}: ${o2 && o2.error}`); return; }
  const d2 = o2.draft;
  for (const [id, v] of Object.entries(d.acks || {})) if (/^(pref|mdc)/.test(id)) d2.acks[id] = v;   // the same claims as the broker made
  const p2 = run(d2);
  if (!p2.assessment) { fail('our own file reassesses', k, label); return; }
  stat.roundTrips++;
  // to the cent per tax on each line: a cost of a few cents shared across lines can't be carried exactly in a 2-decimal file
  if (Math.abs(p2.assessment.totalDue - A.totalDue) > 0.05 * Math.max(1, A.items.length)) fail('round trip: same duty', k, `${label}: ${A.totalDue} → ${p2.assessment.totalDue}`);
  const c1 = d.items.map(i => i.code).join(), c2 = d2.items.map(i => i.code).join();
  if (c1 !== c2) fail('round trip: same tariff lines', k, `${label}: ${c1.slice(0, 80)} → ${c2.slice(0, 80)}`);
}

// ---- 1. the unchanged files still match ASYCUDA
for (const r of REAL) {
  const o = OE.open(r.xml, r.name), p = run(o.draft), asy = Number(tx(T(r.xml), 'Financial/Amounts/Totals_taxes'));
  const due = p.assessment ? p.assessment.totalDue : NaN;
  if (!(Math.abs(due - asy) <= 0.05)) fail('unchanged real entries match what ASYCUDA charged', 0, `${r.name}: ASYCUDA ${asy}, Green Lane ${due}`);
  checkAll(0, r.name, o.draft, p);
}

// ---- 2. random changes
for (let k = 1; k <= N; k++) {
  stat.cases++;
  const r = pick(REAL); let xml = r.xml, label = r.name, ops = [];
  try {
    if (chance(0.5)) { const m = mutateXml(xml); xml = m.xml; ops.push(...m.ops); stat.fileMut++; }
    const o = OE.open(xml, r.name);
    if (!o || !o.draft) { stat.declined++; if (!o || !o.error) fail('a file Green Lane declines says why', k, `${label} [${ops}]`); continue; }
    stat.opened++;
    const d = o.draft;
    if (chance(0.6) || !ops.length) { ops.push(...mutateDraft(d)); stat.draftMut++; }
    // weights the change no longer adds up are shared out again by the engine; that's by design
    label = `${r.name} [${ops.join('; ')}]`;
    const p = run(d);
    if (!p.assessment) continue;   // stopped before duty (e.g. a blanked rate): fine, as long as it said why
    stat.assessed++;
    checkAll(k, label, d, p);
    // order of the lines doesn't change the duty
    if (d.invoice.lines.length > 1 && chance(0.3)) {
      const e = clone(d), ix = e.invoice.lines.map((_, i) => i).sort(() => rnd() - 0.5);
      moveLines(e, ix);
      const pe = run(e);
      if (pe.assessment && Math.abs(pe.assessment.totalDue - p.assessment.totalDue) > 0.01 * d.invoice.lines.length) fail('line order does not change the duty', k, `${label}: ${p.assessment.totalDue} vs ${pe.assessment.totalDue}`);
    }
    // a higher price never lowers the duty
    if (chance(0.3)) {
      // (the line's own duty: a dearer line takes a bigger share of the freight, so a cheaper-rated line can lower the entry's total)
      const e = clone(d), i = int(0, e.invoice.lines.length - 1); e.invoice.lines[i].amount = r2((e.invoice.lines[i].amount || 0) * 1.5 + 10);
      const pe = run(e), before = p.assessment.items[i].assessment.total, after = pe.assessment && pe.assessment.items[i].assessment.total;
      if (pe.assessment && !isVehicle(e.items[i] && e.items[i].code) && after + 0.011 < before) fail("a higher price never lowers the line's duty", k, `${label} line ${i + 1}: ${before} → ${after}`);
    }
    // splitting a line in two (same goods, same totals) keeps the duty, to rounding
    if (chance(0.3)) {
      const e = clone(d), i = int(0, e.invoice.lines.length - 1), l = e.invoice.lines[i];
      if ((l.amount || 0) > 2 && !isVehicle(e.items[i] && e.items[i].code)) {
        const b = clone(l); const a = r2(l.amount / 2); b.amount = r2(l.amount - a); l.amount = a;
        for (const kk of ['quantity', 'net_kg', 'gross_kg', 'litres', 'sqm', 'containers', 'metres']) if (num2(l[kk])) { const h = l[kk] / 2; l[kk] = h; b[kk] = h; }
        const it = clone(e.items[i]); moveLines(e, [...e.invoice.lines.keys()].flatMap(x => x === i ? [x, -1] : [x]), () => ({ line: b, item: it }));
        for (const [id, v] of Object.entries(e.acks)) { const m = LA.RE.exec(id); if (m && +(m[2] || m[4]) === i) e.acks[(m[1] || m[3]) + (i + 1) + (m[5] || '')] = v; }   // both halves keep the line's claims (a certificate covers the goods)
        const pe = run(e);
        const tol = 0.05 + 0.002 * p.assessment.totalDue;   // one more line's rounding on each tax
        if (pe.assessment && Math.abs(pe.assessment.totalDue - p.assessment.totalDue) > tol) {
          const tax = (A, j) => A.items[j].assessment.taxes.map(t => `${t.type}:${t.amount}`).join(' ');
          fail('splitting a line keeps the duty, to rounding', k, `${label} line ${i + 1} (${e.items[i].code}): ${p.assessment.totalDue} → ${pe.assessment.totalDue}; was ${tax(p.assessment, i)}; now ${tax(pe.assessment, i)} + ${tax(pe.assessment, i + 1)}`);
        }
      }
    }
  } catch (e) { fail('nothing crashes', k, `${label}: ${e.stack.split('\n').slice(0, 3).join(' | ')}`); }
}

console.log(`Real entries: ${REAL.map(r => r.name).join(', ')}`);
console.log(`${stat.cases} cases: ${stat.fileMut} with the file changed, ${stat.draftMut} with the entry changed; ${stat.opened} opened, ${stat.declined} declined with a reason, ${stat.assessed} assessed, ${stat.files} entry files built, ${stat.roundTrips} round trips`);
const names = Object.keys(fails);
if (!names.length) { console.log('ALL INVARIANTS HELD'); process.exit(0); }
for (const n of names) { console.log(`FAIL ${n}: ${fails[n].n}`); for (const e of fails[n].ex) console.log('   ' + e); }
process.exit(1);
