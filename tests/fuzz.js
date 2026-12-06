// Green Lane fuzz test: thousands of random shipments through the page's own document-combining code
// and the server's checks, duty and XML — with every variable changing at once.
// Run: node tests/fuzz.js [cases] [seed]
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const fs = require('fs'), path = require('path');
const gl = require('../netlify/functions/greenlane-core.js');
const { DOMParser } = require('@xmldom/xmldom');   // dev dependency

// the page's merge(), taken from the page itself so the test runs exactly what brokers run
const page = fs.readFileSync(path.join(__dirname, '../public/greenlane/index.html'), 'utf8');
const merge = new Function(page.match(/function merge\(reads\) \{[\s\S]*?\n\}\n/)[0] + ';return merge')();

const N = +process.argv[2] || 3000; let seed = +process.argv[3] || 20261201;
const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; // mulberry32
const pick = a => a[Math.floor(rnd() * a.length)], chance = p => rnd() < p, int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const T = require('../netlify/functions/greenlane-data/svg-tariff-hs2022.json').lines;
const ALL = Object.keys(T);
const normal = ALL.filter(c => gl.line(c) && T[c].vat != null && !T[c].excise);
const odd = { vatNull: ALL.filter(c => gl.line(c) && T[c].vat == null), excisePct: ALL.filter(c => gl.line(c) && T[c].excise >= 1), exciseSpec: ALL.filter(c => gl.line(c) && T[c].excise && T[c].excise < 1), epa: ALL.filter(c => gl.line(c) && T[c].epa != null && T[c].import_duty > T[c].epa) };
const GOODS = [['Paint, acrylic, 1 gal', 'gal'], ['Rice, 5kg bag', 'bag'], ['Vegetable seeds, 100 g pack', 'pk'], ['Feathers, 100 pcs bundle', 'bdl'], ['Steel nails, 50 lb box', 'box'], ['Orange juice 12 fl oz', 'case'], ['Potting mix, 40 qt bag', 'bag'], ['LED bulbs, 9 W', 'ea'], ['Sugar 2 lb', 'bag'], ['Tuna 170 g can', 'can'], ['Fabric, 1 yd', 'yd'], ['Pepper sauce 150 ml', 'btl']];
const TERMS = ['EXW', 'FCA', 'FOB', 'FAS', 'CFR', 'CPT', 'CIF', 'CIP', 'DAP', 'DDP', ''];
const CUR = [['USD', 2.717], ['USD', 2.7169], ['GBP', 3.45], ['EUR', 2.95], ['CAD', 1.98], ['XCD', 1], ['TTD', 0.4]];
const PKG = ['Cartons', 'Pallets', 'Boxes', 'Crates', '2 skids', 'Bags', 'Pieces', 'Envelope', 'Drums', 'totes'];
const ORIG = ['US', 'US', 'CN', 'TT', 'BB', 'FR', 'DE', 'GB', 'JM', ''];
const NAMES = [['Island Traders Ltd', 'ISLAND TRADERS LIMITED, KINGSTOWN'], ['Ember Mas Band', 'EMBER MAS BAND (TEST), Calliaqua'], ['Harbourview Hardware Ltd', 'Harbourview Hardware Limited'], ['Sky Lounge Inc.', 'SKY LOUNGE INCORPORATED']];
// numbers the way readers sometimes hand them back: "1,240.00", "US$ 486.00", "18 pcs", "268 KG"
const numStr = (x, unit) => { if (!chance(0.2)) return x; const r = rnd(); return r < 0.4 ? x.toLocaleString('en-US', { minimumFractionDigits: 2 }) : r < 0.7 && !unit ? 'US$ ' + x.toFixed(2) : `${x}${unit ? ' ' + unit : ''}`; };

function makeCase(k) {
  const [cur, rate] = pick(CUR), term = pick(TERMS), nl = chance(0.1) ? int(8, 14) : int(1, 5);
  const [buyer, buyerOnDocs] = pick(NAMES);
  const lines = Array.from({ length: nl }, () => { const [g, u] = pick(GOODS); const q = int(1, 400), p = r2(0.5 + rnd() * 80); return { description: g, quantity: q, unit: u, unit_price: p, amount: r2(q * p), origin: pick(ORIG), net_kg: chance(0.3) ? r2(rnd() * 200) : null }; });
  if (chance(0.08)) lines.push({ description: 'Discount', quantity: 1, unit_price: -r2(rnd() * 20), amount: null, origin: '' }), lines[lines.length - 1].amount = lines[lines.length - 1].unit_price;
  const sub = r2(lines.reduce((a, l) => a + l.amount, 0));
  const freight = r2(50 + rnd() * 2000), ins = r2(rnd() * 60), pieces = int(1, 40), gross = r2(10 + rnd() * 3000);
  const awbNo = pick(['000-', '176-', 'MSCU', '']) + int(10000000, 99999999);
  // where things are shown
  const freightOn = pick(['invoice', 'awb', 'both', 'none']), insOn = pick(['invoice', 'awb', 'none', 'none']);
  const charges = {}; if (freightOn === 'invoice' || freightOn === 'both') charges.external_freight = numStr(freight); if (insOn === 'invoice') charges.insurance = numStr(ins);
  if (chance(0.1)) charges.discount = r2(rnd() * 25);
  const invoice = { number: 'INV-' + int(100, 999), date: chance(0.05) ? '2027-06-01' : '2026-11-' + String(int(1, 28)).padStart(2, '0'), currency: cur, incoterm: term, seller: { name: 'Supplier ' + k, country: 'US' }, buyer: { name: buyer }, lines, charges, subtotal: chance(0.7) ? sub : null };
  const transport = { kind: chance(0.8) ? 'awb' : 'bl', number: awbNo, carrier: 'TEST CARRIER', pieces: numStr(pieces, 'pcs'), packaging: pick(PKG), gross_kg: numStr(gross, 'KG'), consignee: buyerOnDocs, freight: (freightOn === 'awb' || freightOn === 'both') ? (chance(0.1) ? numStr(freight) : freight) : null, insurance: insOn === 'awb' ? numStr(ins) : null, invoice_ref: chance(0.3) ? invoice.number : null };
  // manifest: absent, matching, or deliberately different in one field
  const mfKind = pick(['none', 'none', 'match', 'match', 'pieces', 'number', 'weight', 'nature']);
  const manifest = mfKind === 'none' ? null : { manifest_ref: chance(0.85) ? '2026 ' + int(1, 99) : '', bol_reference: mfKind === 'number' ? awbNo + '9' : (chance(0.3) ? awbNo.replace(/^\d{3}-/, '') : awbNo), packages: mfKind === 'pieces' ? pieces + 1 : pieces, package_code: 'PX', gross_kg: mfKind === 'weight' ? r2(gross * 1.2 + 5) : gross, consignee: buyerOnDocs, location_code: chance(0.8) ? 'AIACS' : '', bol_nature: mfKind === 'nature' ? '28 Transhipment' : pick(['23', '23 Import']) };
  // the documents as read: invoice (sometimes split over two photos, sometimes quoting the waybill), waybill, manifest, permit
  const reads = [];
  const half = Math.ceil(lines.length / 2), split = lines.length > 3 && chance(0.25);
  const invRead = (ls, quote) => ({ invoice: { ...invoice, lines: ls }, transport: quote ? { kind: transport.kind, number: awbNo, freight: null, pieces: null } : null, documents: [{ type: 'invoice' }], uncertain: [] });
  const quotes = chance(0.5);
  if (split) { reads.push(invRead(lines.slice(0, half), quotes)); reads.push({ ...invRead(lines.slice(half), false), invoice: { ...invoice, lines: lines.slice(half), charges: {} } }); } else reads.push(invRead(lines, quotes));
  const hasAwb = chance(0.92); if (hasAwb) reads.push({ transport, documents: [{ type: transport.kind }], uncertain: [] });
  if (manifest) reads.push({ manifest, documents: [{ type: 'asycuda_waybill' }] });
  const permit = chance(0.2) ? { type: 'Import Permit', number: 'P-' + k, importer: buyer, issued: '2026-10-01', expires: chance(0.15) ? '2026-11-01' : '2027-03-01', goods: [{ what: lines[0].description.split(',')[0], max: int(1, 500), unit: pick(['units', 'kg']) }], invoice_ref: null } : null;
  if (permit) reads.push({ permits: [permit], documents: [{ type: 'permit' }] });
  // tariff lines: mostly ordinary, sometimes the awkward kinds
  const codes = lines.map(() => { const r = rnd(); const lst = r < 0.04 ? odd.vatNull : r < 0.08 ? odd.excisePct : r < 0.1 ? odd.exciseSpec : r < 0.14 ? odd.epa : normal; return pick(lst.length ? lst : normal); });
  if (chance(0.05)) codes[int(0, codes.length - 1)] = null; // a line not yet classified
  return { k, invoice, transport, manifest, mfKind, hasAwb, freight, freightOn, ins, insOn, reads, codes, rate: chance(0.05) ? null : rate, cur, term, split, quotes, permit };
}

// build the draft exactly as the page does after reading
function draftFrom(c, order) {
  const r = merge(order.map(i => JSON.parse(JSON.stringify(c.reads[i]))));
  const inv = r.invoice || {}; inv.lines = inv.lines || []; inv.charges = inv.charges || {}; inv.seller = inv.seller || {}; inv.buyer = inv.buyer || {};
  // the page keeps the invoice's line order from the photo order; put lines back in invoice order for duty comparison
  return { invoice: inv, transport: r.transport || {}, manifest: r.manifest || {}, permits: r.permits || [], documents: r.documents || [], exchangeRate: c.rate, overrides: {}, items: [] };
}

const RULES = Object.values(gl.rules()); const fails = {}; let cases = 0, readyCases = 0;
const fail = (name, c, info) => { (fails[name] = fails[name] || { n: 0, ex: [] }).n++; if (fails[name].ex.length < 3) fails[name].ex.push(`case ${c.k} [${c.term || 'no term'} ${c.cur} freight on ${c.freightOn}${c.quotes ? ', invoice quotes AWB' : ''}${c.split ? ', invoice in 2 photos' : ''}${c.hasAwb ? '' : ', no AWB'} manifest ${c.mfKind}]: ${info}`); };
const num = v => { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };

for (let k = 0; k < N; k++) {
  const c = makeCase(k); cases++;
  const idx = c.reads.map((_, i) => i);
  let d;
  try {
    // 1. the order the photos are read in must not change what Green Lane understands
    const orders = [idx, idx.slice().reverse(), shuffle(idx)];
    const ds = orders.map(o => draftFrom(c, o));
    const sig = x => JSON.stringify([x.transport, x.manifest, x.invoice.charges, x.invoice.number, x.invoice.lines.length]);
    if (new Set(ds.map(sig)).size > 1) fail('reading order changes the result', c, ds.map(x => JSON.stringify(x.transport)).join(' | '));
    d = ds[0];
    // line order back to the invoice's, then tariff lines
    d.invoice.lines = c.invoice.lines.map(l => ({ ...l }));
    d.items = c.codes.map(code => code ? { code, source: 'broker', confidence: 1 } : { code: null, source: 'suggested', confidence: 0 });
    let p = gl.prepare(d);
    const bad = p.checks.filter(x => x.level !== 'ok');
    // 2. freight on any document must be found
    const needsFreight = ['EXW', 'FCA', 'FOB', 'FAS', ''].includes(c.term);   // no terms: priced at the shop, freight still declared
    const freightShown = c.freightOn === 'invoice' || c.freightOn === 'both' || (c.freightOn === 'awb' && c.hasAwb);
    const fStop = bad.some(x => x.level === 'stop' && /freight to St Vincent not found/.test(x.msg));
    if (needsFreight && freightShown && fStop) fail('freight shown on a document but reported missing', c, `awb freight ${JSON.stringify(d.transport.freight)}`);
    if (needsFreight && !freightShown && !fStop) fail('freight missing but no stop', c, '');
    // 3. every amber or red has a way to resolve it
    for (const x of bad) if (!x.fix && !x.go && !x.ack) fail('check with no way to resolve it: ' + x.msg.replace(/[\d.,]+/g, '#').replace(/"[^"]*"/g, '"…"').slice(0, 90), c, x.msg);
    // 4. greyed-out buttons always come with a red stop saying why
    if (!p.ready && !bad.some(x => x.level === 'stop')) fail('not ready but no stop explains why', c, bad.map(x => x.msg).join(' | '));
    // 5. manifest differences are caught
    if (c.manifest && c.hasAwb) {
      if (c.mfKind === 'pieces' && !bad.some(x => /Packages: manifest/.test(x.msg))) fail('manifest package difference missed', c, '');
      if (c.mfKind === 'number' && !bad.some(x => /Manifest waybill .* is not/.test(x.msg))) fail('manifest waybill difference missed', c, '');
      if (c.mfKind === 'weight' && !bad.some(x => /Gross weight: manifest/.test(x.msg))) fail('manifest weight difference missed', c, '');
      if (c.mfKind === 'nature' && !bad.some(x => /not an import/.test(x.msg))) fail('transhipment waybill not stopped', c, '');
      if (c.mfKind === 'match' && bad.some(x => x.level === 'stop' && /anifest|Packages: manifest/.test(x.msg))) fail('false manifest stop on a matching manifest', c, bad.filter(x => /anifest/.test(x.msg)).map(x => x.msg).join(' | '));
    }
    // 6. noting every notable check turns them green, and nothing breaks
    const acks = {}; for (const x of bad) if (x.ack) acks[x.id] = true;
    const p2 = gl.prepare({ ...d, acks }); const left = p2.checks.filter(x => x.level === 'check' && x.ack);
    if (left.length) fail('noted checks stay amber', c, left.map(x => x.msg).join(' | '));
    // 6b. a random procedure code: relief only on its taxes, payable + relieved = full, total relieved = difference
    if (p.ready && chance(0.4)) {
      const r = pick(RULES), dp = { ...d, procedure: { cpc: r.cpc, add: r.add, ref: chance(0.7) ? 'REF-' + c.k : '', reliefPct: chance(0.2) ? 50 : null, reliefTaxes: 'ICD VAT' } };
      const q = gl.prepare(dp);
      if (q.ready) {
        for (const it of q.assessment.items) for (const t of it.assessment.taxes) {
          if (t.relieved !== undefined && Math.abs(t.amount + t.relieved - t.full) > 0.011) fail('relief: payable + relieved ≠ full', c, `${r.code} ${t.type} ${t.amount}+${t.relieved}≠${t.full}`);
          const rel = gl.reliefFor(dp, 0) || {}; if (t.relieved && !rel[t.type] && !(t.type === 'EXT' && rel.EXC)) fail('relief on a tax the code does not relieve', c, `${r.code} ${t.type}`);
        }
        // full computed duty is conserved across procedures: it is split between payable (due), relieved, or — for IM7 warehousing — suspended
        const fullOf = a => a.totalDue + (a.totalRelieved || 0) + (a.totalSuspended || 0);
        if (Math.abs(fullOf(q.assessment) - fullOf(p.assessment)) > 0.02 * q.assessment.items.length + 0.02) fail('due + relieved + suspended ≠ full duty', c, `${r.code}: due ${q.assessment.totalDue} + relieved ${q.assessment.totalRelieved || 0} + suspended ${q.assessment.totalSuspended || 0} vs full ${fullOf(p.assessment)}`);
        if (!new RegExp(`<Extended_customs_procedure>${r.cpc}<`).test(q.xml)) fail('procedure code missing from XML', c, r.code);
      }
      if (/^4[3-7]/.test(r.cpc) && !/ (L35|L36|P20)$/.test(r.code) && !dp.procedure.ref && !q.checks.some(x => x.level === 'stop' && /needs the approval reference/.test(x.msg))) fail('concession without reference not stopped', c, r.code);
      for (const x of q.checks) if (x.level !== 'ok' && !x.fix && !x.go && !x.ack) fail('procedure check with no way to resolve it: ' + x.msg.slice(0, 60), c, x.msg);
    }
    // 7. when ready: duty, shares, weights and the XML
    if (p.ready) {
      readyCases++;
      const a = p.assessment, R = c.rate;
      // independent expectation of the costs Green Lane should use
      const exFr = (c.freightOn === 'invoice' || c.freightOn === 'both') ? c.freight : (needsFreight && c.freightOn === 'awb' && c.hasAwb ? c.freight : 0);
      let exIns = c.insOn === 'invoice' ? c.ins : (c.insOn === 'awb' && c.hasAwb ? c.ins : 0);
      const pos = c.invoice.lines.map((l, i) => ({ l, code: c.codes[i] })).filter(x => x.l.amount >= 0), negSum = c.invoice.lines.filter(l => l.amount < 0).reduce((s, l) => s - l.amount, 0);
      const lineSum = pos.reduce((s, x) => s + x.l.amount, 0), disc = r2(Math.abs(c.invoice.charges.discount || 0) + negSum);
      if (!exIns && !['CIF', 'CIP'].includes(c.term)) exIns = Math.floor(r2(r2(lineSum - disc + (Number(String(c.invoice.charges.internal_freight || 0).replace(/[^\d.]/g, '')) || 0) + exFr + (Number(String(c.invoice.charges.other || 0).replace(/[^\d.]/g, '')) || 0)) * R) + 1e-9) / 100 / R;   // 1% of C&F incl. other costs, worked out in EC$ and cut to the cent (as ASYCUDA does)
      const fSum = r2(a.items.reduce((s, it) => s + it.assessment.costsXCD.externalFreight, 0));
      if (Math.abs(fSum - r2(exFr * R)) > 0.01 * a.items.length + 0.01) fail('freight shares do not add up to the freight', c, `${fSum} vs ${r2(exFr * R)}`);
      const iSum = r2(a.items.reduce((s, it) => s + it.assessment.costsXCD.insurance, 0));
      if (Math.abs(iSum - r2(exIns * R)) > 0.01 * a.items.length + 0.01) fail('insurance not as expected', c, `${iSum} vs ${r2(exIns * R)} (on ${c.insOn})`);
      // independent duty per line
      let exTot = 0; const tot = lineSum;
      pos.forEach(({ l, code }, j) => { const t = gl.line(code), sh = l.amount / tot; const ai = a.items[j] && a.items[j].assessment.taxes;
        const costs = r2(exFr * sh * R) + r2(exIns * sh * R) - r2(disc * sh * R);
        const tx = k => ((ai || []).find(x => x.type === k) || {}).amount || 0;
        const vsur = tx('VSUR');   // vehicle surcharge: from Customs' calculator tables (tests/vehicles.js checks it); it sits in the VAT base
        const v = r2(r2(l.amount * R) + costs), icd = r2(v * t.duty / 100), csc = r2(v * t.csc / 100), exc = t.exciseKind === 'pct' && t.excise ? r2(v * t.excise / 100) : tx('EXT'), vat = r2(r2(v + icd + csc + exc + vsur) * (t.vat ?? 16) / 100);
        const dbl = tx('DBL'), tvl = tx('TVL');   // per-unit amounts come from quantities, not value (TV licence EC$100 a set)
        exTot += icd + csc + exc + vat + dbl + vsur + tvl; });
      if (Math.abs(a.totalDue - r2(exTot)) > 0.02 * a.items.length + 0.02) fail('duty differs from independent calculation', c, `${a.totalDue} vs ${r2(exTot)}`);
      // XML
      const errs = []; const doc = new DOMParser({ onError: (l, m) => { if (l !== 'warning') errs.push(m); } }).parseFromString(p.xml, 'text/xml');
      if (errs.length) fail('XML not well-formed', c, errs[0]);
      if (/undefined|NaN|\[object|>null</.test(p.xml)) fail('XML contains undefined/NaN/null', c, (p.xml.match(/.{40}(undefined|NaN|\[object|>null<).{20}/) || [''])[0]);
      if ((p.xml.match(/<Item>/g) || []).length !== pos.length) fail('XML item count differs from invoice lines', c, '');
      if (/>-\d/.test(p.xml.replace(/<Deduction[^>]*>[^<]*|<Value_details>[^<]*|<Total_cost(_itm)?>[^<]*/g, ''))) fail('negative number in XML', c, (p.xml.match(/<[A-Za-z_]+>-[\d.]+/) || [''])[0]);
      const g = (p.xml.match(/<Gross_weight_itm>[^<]*/g) || []).map(x => Number(x.split('>')[1]));
      const gSrc = num(c.manifest && c.manifest.gross_kg) ?? (c.hasAwb ? num(String(c.transport.gross_kg).replace(/[^\d.]/g, '')) : null);
      if (gSrc && g.length && Math.abs(g.reduce((s, x) => s + x, 0) - gSrc) > 0.01 * g.length) fail('item gross weights do not add up', c, `${r2(g.reduce((s, x) => s + x, 0))} vs ${gSrc}`);
      if (!/<Manifest_reference_number>/.test(p.xml) && c.manifest && c.manifest.manifest_ref && c.hasAwb) fail('manifest reference missing from XML', c, '');
    }
  } catch (e) { fail('crash: ' + e.message.slice(0, 80), c, e.stack.split('\n')[1]); }
}
const names = Object.keys(fails).sort((a, b) => fails[b].n - fails[a].n);
console.log(`${cases} random shipments (${readyCases} complete enough for duty and XML)`);
if (!names.length) console.log('ALL INVARIANTS HELD');
for (const n of names) { console.log(`\nFAIL ×${fails[n].n}  ${n}`); for (const e of fails[n].ex) console.log('   ' + e.slice(0, 300)); }
process.exitCode = names.length ? 1 : 0;
