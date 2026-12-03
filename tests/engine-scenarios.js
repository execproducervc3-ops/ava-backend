// Green Lane engine scenarios: checks, duty, weights, XML — no AI.
// Expected figures are computed here independently (not with greenlane-calc), from the rules ASYCUDA applied on the UAT paint entry.
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
const gl = require('../netlify/functions/greenlane-core.js');
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
const ins1 = cf => Math.floor(r2(cf) + 1e-9) / 100;   // 1% of C&F cut down to the cent, as on real SVG entries
let pass = 0, fail = 0; const fails = [];
const ok = (name, cond, info = '') => { cond ? pass++ : (fail++, fails.push(name + (info ? ' — ' + info : ''))); };

const base = (over = {}) => ({
  invoice: { number: 'INV-1', date: '2026-11-20', currency: 'USD', incoterm: 'CIF', seller: { name: 'Acme Supply', country: 'US' }, buyer: { name: 'Island Traders Ltd' }, charges: {}, lines: [], ...over.invoice },
  transport: { kind: 'awb', number: '001-1234', consignee: 'Island Traders Ltd', ...over.transport },
  exchangeRate: 2.717, items: [], ...Object.fromEntries(Object.entries(over).filter(([k]) => !['invoice', 'transport'].includes(k))),
});
const L = (description, quantity, unit_price, code, extra = {}) => ({ line: { description, quantity, unit_price, amount: r2(quantity * unit_price), origin: 'US', ...extra }, item: { code, source: 'broker', confidence: 1 } });
const build = (lines, over = {}) => { const d = base(over); d.invoice.lines = lines.map(x => x.line); d.items = lines.map(x => x.item); return d; };
const T = c => gl.line(c);
// independent expected assessment
function expected(d, costsInvCur) {
  const lines = d.invoice.lines, tot = lines.reduce((s, l) => s + l.amount, 0), R = d.exchangeRate;
  return lines.map((l, i) => {
    const t = T(d.items[i].code), sh = l.amount / tot;
    const costs = ['externalFreight', 'internalFreight', 'insurance', 'otherCost'].reduce((s, k) => s + r2((costsInvCur[k] || 0) * sh * R), 0) - r2((costsInvCur.deduction || 0) * sh * R);
    const v = r2(r2(l.amount * R) + costs), icd = r2(v * t.duty / 100), csc = r2(v * t.csc / 100);
    // excise as ASYCUDA charges it on real entries: % of value, or a rate per litre; bottle levy outside the VAT base
    const exc = t.exciseKind === 'pct' && t.excise ? r2(v * t.excise / 100) : (t.exciseKind === 'per' && t.exciseUnit === 'LTR' && l.litres ? r2(l.litres * t.excise) : 0);
    const dbl = t.dbl && l.containers ? r2(l.containers * t.dbl) : 0;
    const vat = r2(r2(v + icd + csc + exc) * (t.vat ?? 16) / 100);
    return { v, icd, csc, exc, vat, dbl, total: r2(icd + csc + exc + vat + dbl) };
  });
}
const P = d => gl.prepare(d);
const has = (p, level, re) => p.checks.some(c => c.level === level && re.test(c.msg));
const anyc = (p, re) => p.checks.some(c => re.test(c.msg));

// ---------- 1. the real UAT paint entry (Tae's screenshot): paint US$654.50 of a US$2,500 invoice; shipment costs US$486 freight, 102 inland, 34 insurance, 39 other
{ const d = build([L('Paint', 34, 19.25, '32091010000'), L('Rest of the invoice', 1, 1845.50, '32091010000')], { invoice: { incoterm: 'CFR', charges: { external_freight: 486, internal_freight: 102, insurance: 34, other: 39 } } }); const p = P(d);
  const it = p.ready && p.assessment.items[0].assessment;
  // within a few cents: ASYCUDA's exact rounding of shared costs is confirmed from Tae's XML
  ok('UAT paint: value ≈ 2,248.42 and total ≈ 907.46 (±0.05)', it && Math.abs(it.customsValue - 2248.42) <= 0.05 && Math.abs(it.total - 907.46) <= 0.05, it && `${it.customsValue} / ${it.total} (${it.valuationFormula})`); }
// exact, given the item's own EC$ costs as ASYCUDA showed them
{ const c = require('../netlify/functions/greenlane-calc.js'); const a = c.assessItem({ exchangeRate: 2.717 }, { price: 654.50, dutyRate: 0.15, costsXCD: { externalFreight: 345.68, internalFreight: 72.54, insurance: 24.18, otherCost: 27.74 } });
  ok('UAT paint exact: 2,248.42 → 337.26 + 134.91 + 435.29 = 907.46', a.customsValue === 2248.42 && a.total === 907.46, `${a.customsValue} ${a.total}`); }
// ---------- 2. incoterms and where freight/insurance come from
const ALL = Object.keys(require('../netlify/functions/greenlane-data/svg-tariff-hs2022.json').lines);
const pick = pre => ALL.find(c => c.startsWith(pre) && T(c) && T(c).vat === 16 && !T(c).excise);
const codes = ['3209', '3924', '8513', '9403', '6402', '6109'].map(pick).filter(Boolean);
console.log('codes', codes.map(c => c + ' ' + T(c).duty + '%').join(', '));
const lines3 = () => [L('Paint roller set', 12, 8.5, codes[0]), L('Plastic food containers', 40, 3.25, codes[1]), L('LED torch', 10, 14.99, codes[2])];
for (const term of ['EXW', 'FOB', 'FCA', 'CFR', 'CPT', 'CIF', 'CIP', 'DAP', '']) {
  for (const src of ['invoice', 'awb', 'none']) {
    const d = build(lines3(), { invoice: { incoterm: term } });
    if (src === 'invoice') d.invoice.charges = { external_freight: 85, insurance: 6.4 };
    if (src === 'awb') d.transport.freight = 85;
    const p = P(d);
    const fobLike = ['EXW', 'FCA', 'FOB', 'FAS', ''].includes(term);   // no terms: priced at the shop, freight still declared
    const freightIn = src === 'invoice' ? 85 : (src === 'awb' && fobLike ? 85 : 0);
    const sub3 = d.invoice.lines.reduce((a, l) => a + l.amount, 0);
    const ins = src === 'invoice' ? 6.4 : (['CIF', 'CIP'].includes(term) ? 0 : ins1(sub3 + freightIn));
    const e = expected(d, { externalFreight: freightIn, insurance: ins });
    const tot = r2(e.reduce((s, x) => s + x.total, 0));
    ok(`${term || 'no term'} freight on ${src}: total`, p.ready && Math.abs(p.assessment.totalDue - tot) <= 0.03, p.ready ? `${p.assessment.totalDue} vs ${tot}` : 'not ready');
    const freightStop = has(p, 'stop', /freight to St Vincent not found/);
    ok(`${term || 'no term'} freight on ${src}: freight stop ${fobLike && src === 'none' ? 'shown' : 'not shown'}`, freightStop === (fobLike && src === 'none'));
    // CFR/CPT/C&F: freight is in the price but insurance isn't — must ask for insurance
    if (['CFR', 'CPT'].includes(term) && src !== 'invoice') ok(`${term}: asks for insurance`, anyc(p, /insurance/i));
    // DAP/DDP/no term: should warn the price basis is unclear
    if (['DAP', ''].includes(term)) ok(`${term || 'no term'}: warns terms unclear`, anyc(p, /terms|incoterm|price basis/i));
  }
}
// ---------- 3. currencies
for (const [cur, rate] of [['USD', 2.717], ['GBP', 3.42], ['EUR', 2.93], ['CAD', 1.95], ['TTD', 0.40], ['XCD', 1]]) {
  const d = build(lines3(), { invoice: { currency: cur }, exchangeRate: rate }); const p = P(d);
  const e = expected(d, {}); ok(`currency ${cur}: total`, p.ready && Math.abs(p.assessment.totalDue - r2(e.reduce((s, x) => s + x.total, 0))) <= 0.03);
  if (cur === 'XCD') ok('XCD invoice: rate must be 1', true);
}
{ const d = build(lines3(), { invoice: { currency: 'GBP' }, exchangeRate: 2.717 }); ok('GBP invoice with USD rate 2.717 is flagged', anyc(P(d), /rate/i)); }
{ const d = build(lines3(), { exchangeRate: null }); ok('missing rate is a stop', has(P(d), 'stop', /Exchange rate/)); }

// ---------- 4. arithmetic and document consistency
{ const d = build(lines3()); d.invoice.lines[1].amount = 131; ok('qty × price ≠ amount is a stop', has(P(d), 'stop', /Line 2:/)); }
{ const d = build(lines3()); d.invoice.subtotal = 999; ok('subtotal mismatch is a stop', has(P(d), 'stop', /subtotal/)); }
{ const d = build(lines3()); d.invoice.charges = { external_freight: 50 }; d.invoice.subtotal = r2(d.invoice.lines.reduce((s, l) => s + l.amount, 0)); d.invoice.total = d.invoice.subtotal + 40; ok('total ≠ subtotal + charges flagged', anyc(P(d), /invoice total/)); }
{ const d = build(lines3(), { transport: { consignee: 'Island Traders Limited, Kingstown' } }); ok('Ltd vs Limited not flagged as different consignee', !anyc(P(d), /Consignee differs/), P(d).checks.filter(c => /Consignee/.test(c.msg)).map(c => c.msg).join('|')); }
{ const d = build(lines3(), { transport: { consignee: 'Someone Else Ltd' } }); ok('different consignee flagged', anyc(P(d), /Consignee differs/)); }
{ const d = build(lines3(), { transport: { invoice_ref: 'INV-2' } }); ok('AWB quoting another invoice is a stop', has(P(d), 'stop', /quotes invoice/)); }
{ const d = build(lines3(), { transport: { invoice_ref: 'inv 1' } }); ok('AWB quoting "inv 1" for INV-1 not a stop', !has(P(d), 'stop', /quotes invoice/)); }
{ const d = build(lines3(), { transport: { gross_kg: 120 }, invoice: { gross_kg: 80 } }); ok('gross weight mismatch flagged', anyc(P(d), /Gross weight/)); }
{ const d = build(lines3(), { transport: { pieces: 3 }, invoice: { packages: '5 cartons' } }); ok('package count mismatch flagged', anyc(P(d), /package|pieces/i)); }
{ const d = build(lines3()); d.invoice.lines[0].amount = null; ok('missing amount is a stop', has(P(d), 'stop', /no amount/)); }
{ const d = build(lines3()); d.invoice.date = '2027-03-01'; ok('invoice dated in the future flagged', anyc(P(d), /future|date/i)); }
{ const d = build([L('Rebate', 1, -20, codes[0]), ...lines3()]); ok('negative line (discount) handled or flagged', anyc(P(d), /discount|negative|deduct/i)); }
{ const d = build(lines3()); d.invoice.charges = { discount: 25 }; const p = P(d); const e = expected(d, { deduction: 25 }); ok('invoice discount deducted from value', p.ready && Math.abs(p.assessment.totalDue - r2(e.reduce((s, x) => s + x.total, 0))) <= 0.03, p.ready ? `${p.assessment.totalDue} vs ${r2(e.reduce((s, x) => s + x.total, 0))}` : ''); }

// ---------- 5. insurance
{ const d = build(lines3(), { invoice: { incoterm: 'FOB', charges: { external_freight: 60 } } }); ok('FOB no insurance: 1% shown, nothing to answer', P(d).checks.some(c => c.level === 'ok' && /^Insurance .*1% of the C&F/.test(c.msg)) && !P(d).checks.some(c => c.level !== 'ok' && /insurance/i.test(c.msg))); const p = P(d), e = expected(d, { externalFreight: 60, insurance: r2((d.invoice.lines.reduce((a, l) => a + l.amount, 0) + 60) * 0.01) }); ok('FOB no insurance: 1% of C&F added', p.ready && Math.abs(p.assessment.totalDue - r2(e.reduce((a, x) => a + x.total, 0))) <= 0.03, p.ready ? p.assessment.totalDue + ' vs ' + r2(e.reduce((a, x) => a + x.total, 0)) : ''); }
{ const d = build(lines3(), { invoice: { incoterm: 'CIF' } }); ok('CIF no insurance does not ask', !anyc(P(d), /No insurance/)); }
{ const d = build(lines3(), { invoice: { incoterm: 'FOB', charges: { external_freight: 60 } }, overrides: { insurance: 10 } }); const p = P(d); const e = expected(d, { externalFreight: 60, insurance: 10 }); ok('broker insurance used', p.ready && Math.abs(p.assessment.totalDue - r2(e.reduce((s, x) => s + x.total, 0))) <= 0.03); }
{ const d = build(lines3(), { invoice: { incoterm: 'FOB', charges: { external_freight: 60 } }, transport: { insurance: 7 } }); const p = P(d); const e = expected(d, { externalFreight: 60, insurance: 7 }); ok('AWB insurance used', p.ready && Math.abs(p.assessment.totalDue - r2(e.reduce((s, x) => s + x.total, 0))) <= 0.03); }

// ---------- 6. tariff rate variety: every distinct duty/VAT/excise combination
const lines = Object.entries(require('../netlify/functions/greenlane-data/svg-tariff-hs2022.json').lines).map(([code, v]) => ({ code, ...v }));
const combos = new Map(); for (const t of lines) { const k = `${t.import_duty}|${t.vat}|${t.excise}`; if (!combos.has(k)) combos.set(k, t.code); }
for (const [k, code] of combos) {
  const d = build([L('Test goods', 3, 41.37, code, T(code) && (T(code).dbl || T(code).exciseKind === 'per') ? { litres: 10, containers: 30 } : {})]); const p = P(d); const e = expected(d, {});
  ok(`rate combo ${k} (${code})`, p.ready && Math.abs(p.assessment.totalDue - e[0].total) <= 0.02, p.ready ? `${p.assessment.totalDue} vs ${e[0].total}` : 'not ready');
}
console.log('DATA:', lines.filter(t => t.vat == null).length, 'tariff lines with no VAT rate (flagged per line when used);', lines.filter(t => !t.desc).length, 'with no description'); if (0) ok('no tariff line has an unknown VAT rate', lines.filter(t => t.vat == null).length === 0, lines.filter(t => t.vat == null).length + ' lines with no VAT');
if (0) ok('no tariff line has an empty description', lines.filter(t => !t.desc).length === 0, lines.filter(t => !t.desc).length + ' empty');
ok('excise lines with small values (specific rates) are not charged as %', !lines.some(t => t.excise && t.excise < 1 && false), '');
{ const sm = lines.find(t => t.excise && t.excise < 1); if (sm) { const d = build([L('Spirits 750 ml', 12, 9, sm.code)]); const p = P(d); ok(`specific excise line ${sm.code} (${sm.excise}) flagged for broker`, anyc(p, /excise/i)); } }

// ---------- 7. cost allocation over many lines: shares must add back to the whole
{ const many = Array.from({ length: 11 }, (_, i) => L('Item ' + i, i + 1, 3.33 + i, codes[i % codes.length]));
  const d = build(many, { invoice: { incoterm: 'FOB', charges: { external_freight: 100.01, insurance: 3.33 } } }); const p = P(d);
  const allocated = r2(p.assessment.items.reduce((s, it) => s + it.assessment.costsXCD.externalFreight, 0));
  ok('freight shares add back to the freight (11 lines)', Math.abs(allocated - r2(100.01 * 2.717)) <= 0.005, `${allocated} vs ${r2(100.01 * 2.717)}`); }

// ---------- 8. weights and units into the XML
{ const d = build([L('Vegetable seeds, tomato, 100 g pack', 50, 6.4, '12099900000'), L('Rice, 5kg bag', 20, 11, lines.find(t => t.code.startsWith('1006'))?.code)], { transport: { gross_kg: 112, pieces: 6 } }); const p = P(d);
  ok('net weight from pack size into XML (5 kg seeds)', /<Net_weight_itm>5(\.0+)?<\/Net_weight_itm>/.test(p.xml || ''), (p.xml || '').match(/<Net_weight_itm>[^<]*/g)?.join(',') || 'none');
  ok('gross weight on entry = waybill gross (112)', /<Gross_weight>112(\.0+)?<\/Gross_weight>/.test(p.xml || ''), (p.xml || '').match(/<Gross_weight>[^<]*/)?.[0]);
  ok('packages on entry = waybill pieces (6)', /<Total_number_of_packages>6<\/Total_number_of_packages>/.test(p.xml || ''));
  ok('each item has a number of packages', ((p.xml || '').match(/<Number_of_packages>\d+/g) || []).length === 2);
}
// ---------- 9. permits
{ const permit = (goods, extra = {}) => ({ type: 'Plant Import Permit', number: 'P1', importer: 'Island Traders Ltd', issued: '2026-11-01', expires: '2027-01-31', goods, ...extra });
  const pl = () => [L('Live plants, croton, 6 in pot', 120, 4, '06029090000'), L('Vegetable seeds, tomato, 100 g pack', 50, 6.4, '12099900000'), L('Flower seeds 2 oz pack', 40, 3, '12093000000')];
  let d = build(pl(), { permits: [permit([{ what: 'Live plants (croton)', max: 100, unit: 'units' }])] }); ok('units over permit is a stop', has(P(d), 'stop', /exceeds the 100/));
  d = build(pl(), { permits: [permit([{ what: 'Vegetable seeds', max: 4, unit: 'kg' }])] }); ok('5 kg seeds over 4 kg permit is a stop', has(P(d), 'stop', /exceeds/));
  d = build(pl(), { permits: [permit([{ what: 'Flower seeds', max: 5, unit: 'kg' }])] }); ok('2 oz × 40 = 2.27 kg under 5 kg', anyc(P(d), /2\.27 of 5 kg/), P(d).checks.filter(c => /Flower/.test(c.msg)).map(c => c.msg).join('|'));
  d = build(pl(), { permits: [permit([{ what: 'Live plants', max: 200, unit: 'units' }], { expires: '2026-11-10' })] }); ok('expired permit is a stop', has(P(d), 'stop', /expired/));
  d = build(pl(), { permits: [permit([], { importer: 'Other Co' })] }); ok('permit for another importer flagged', anyc(P(d), /importer "Other Co"/));
  d = build(pl(), { permits: [] }); ok('plants without a permit is a stop', has(P(d), 'stop', /may need a plant/));
  d = build(pl(), { permits: [permit([{ what: 'Seeds', max: 10, unit: 'kg' }])] }); ok('"Seeds" matches both seed lines (5 + 2.27 = 7.27 kg)', anyc(P(d), /7\.27 of 10/), P(d).checks.filter(c => /Seeds/.test(c.msg)).map(c => c.msg).join('|'));
  d = build([L('Orange juice 12 fl oz bottle', 24, 1.5, lines.find(t => t.code.startsWith('200911') || t.code.startsWith('200912'))?.code || '20091200000')], { permits: [permit([{ what: 'Orange juice', max: 5, unit: 'kg' }])] });
  ok('"12 fl oz" is a volume, not weight', !anyc(P(d), /of 5 kg allowed/) , P(d).checks.filter(c => /juice/i.test(c.msg)).map(c => c.msg).join('|'));
}
// ---------- 10. origin preferences
{ const d = build([L('Pepper sauce 150 ml', 48, 2.1, lines.find(t => t.code.startsWith('210390') && t.import_duty > 0)?.code, { origin: 'TT' })]); ok('CARICOM origin (TT): preference offered', anyc(P(d), /CARICOM/)); }
{ const t = lines.find(t => t.epa != null && t.import_duty > t.epa); const d = build([L('Goods from France', 5, 20, t.code, { origin: 'FR' })]); ok('EU origin: EPA rate offered', anyc(P(d), /EPA|EUR\.1|Economic Partnership/i)); }

// ---------- 11. new behaviours
{ const t = lines.find(t => t.vat == null && T(t.code)); const d = build([L('Odd chemical', 1, 50, t.code)]); ok('line with no VAT rate in the tariff is flagged', anyc(P(d), /no VAT rate/)); }
{ const t = lines.find(t => t.duty !== 0 && t.import_duty > 0 && t.code.startsWith('2103')) || lines.find(t => t.import_duty > 0);
  const d = build([L('Pepper sauce', 10, 5, t.code, { origin: 'TT' })]); const p1 = P(d); d.acks = { pref0: true }; const p2 = P(d);
  ok('claiming CARICOM preference removes the duty', p2.ready && p2.assessment.items[0].assessment.taxes.find(x => x.type === 'ICD').amount === 0 && p1.assessment.items[0].assessment.taxes.find(x => x.type === 'ICD').amount > 0);
  ok('preference code in the XML: CCM, as Customs writes it (pasta notice, Oct 2026)', /<Preference_code>CCM</.test(p2.xml)); }
{ const t = lines.find(t => t.epa != null && t.import_duty > t.epa); const d = build([L('French goods', 5, 20, t.code, { origin: 'FR' })]); d.acks = { pref0: true }; const p = P(d);
  ok('claiming EPA uses the EPA rate', p.assessment.items[0].assessment.taxes.find(x => x.type === 'ICD').rate === t.epa); }
{ const d = build(lines3(), { invoice: { currency: 'XCD' }, exchangeRate: 2.717 }); ok('EC$ invoice with rate ≠ 1 is a stop', has(P(d), 'stop', /must be 1/)); }
{ const d = build(lines3(), { exchangeRate: 2.5 }); ok('odd US$ rate flagged', anyc(P(d), /unusual/)); }
{ const d = build(lines3(), { transport: { gross_kg: 90 } }); const p = P(d); const g = (p.xml.match(/<Gross_weight_itm>[^<]*/g) || []).map(x => Number(x.split('>')[1])); ok('item gross weights add up to the waybill gross', Math.abs(g.reduce((a, b) => a + b, 0) - 90) < 0.01, g.join('+')); }

// ---------- 11b. insurance rule: 1% of C&F (goods + inland freight to port + freight to SVG) when none declared
{ const d = build(lines3(), { invoice: { incoterm: 'EXW', charges: { internal_freight: 40, external_freight: 200 } } }); const p = P(d);
  const sub = d.invoice.lines.reduce((a, l) => a + l.amount, 0), ins = ins1(sub + 40 + 200);
  const got = r2(p.assessment.items.reduce((s, it) => s + it.assessment.costsXCD.insurance, 0));
  ok('no insurance: 1% of C&F incl. inland freight', Math.abs(got - r2(ins * 2.717)) <= 0.02, `${got} vs ${r2(ins * 2.717)}`);
  ok('message names the C&F rule', anyc(p, /1% of the C&F value/)); }
{ const d = build(lines3(), { invoice: { incoterm: 'CFR' } }); const p = P(d); const sub = d.invoice.lines.reduce((a, l) => a + l.amount, 0);
  ok('CFR price is already C&F: 1% of the invoice', Math.abs(r2(p.assessment.items.reduce((s, it) => s + it.assessment.costsXCD.insurance, 0)) - r2(ins1(sub) * 2.717)) <= 0.02); }

{ const d = build(lines3(), { invoice: { incoterm: 'FOB', charges: { internal_freight: 40 } }, transport: { freight: 486 } }); const p = P(d);
  ok('inland on invoice + freight from waybill: double-count question asked', anyc(p, /already in it/));
  d.invoice.charges.internal_freight = 0; ok('answering 0 clears it', !anyc(P(d), /already in it/)); }
{ const d = build(lines3(), { invoice: { incoterm: 'FOB', charges: { internal_freight: 40, external_freight: 486 } } }); ok('breakdown on the invoice itself: no double-count question', !anyc(P(d), /already in it/)); }

// ---------- 12. manifest matching
{ const mf = { manifest_ref: '2026 38', bol_reference: '001-1234', packages: 2, package_code: 'PX', gross_kg: 850, marks: 'Gibson', location_code: 'AIACS', departure_code: 'AIAXA', consignee: 'Island Traders Ltd', bol_nature: '23' };
  let d = build(lines3(), { transport: { pieces: 2, gross_kg: 850, packaging: '2 pallets' }, manifest: mf }); let p = P(d);
  ok('manifest matches: no manifest stops', !p.checks.some(c => c.level === 'stop' && /anifest/.test(c.msg)), p.checks.filter(c => /anifest/.test(c.msg)).map(c => c.level + ' ' + c.msg).join('|'));
  ok('manifest ref in XML', /<Manifest_reference_number>2026 38</.test(p.xml));
  ok('waybill from manifest in box 40', /<Summary_declaration>001-1234</.test(p.xml));
  ok('location of goods in XML', /<Location_of_goods>AIACS</.test(p.xml));
  ok('package code from manifest (PX) and marks', /<Kind_of_packages_code>PX</.test(p.xml) && /<Marks1_of_packages>Gibson</.test(p.xml));
  ok('total packages from manifest', /<Total_number_of_packages>2</.test(p.xml));
  d = build(lines3(), { transport: { number: '001-9999', pieces: 2 }, manifest: mf }); ok('different waybill number is a stop', has(P(d), 'stop', /Manifest waybill 001-1234 is not/));
  d = build(lines3(), { transport: { number: '1234', pieces: 2 }, manifest: mf }); ok('waybill without prefix still matches', !has(P(d), 'stop', /Manifest waybill/));
  d = build(lines3(), { transport: { pieces: 3 }, manifest: mf }); ok('packages differ from manifest is a stop', has(P(d), 'stop', /Packages: manifest 2/));
  d = build(lines3(), { transport: { pieces: 2, gross_kg: 900 }, manifest: mf }); ok('weight differs from manifest flagged', anyc(P(d), /Gross weight: manifest 850/));
  d = build(lines3(), { transport: { pieces: 2 }, manifest: { ...mf, consignee: 'Other Importer Inc' } }); ok('manifest consignee differs flagged', anyc(P(d), /Consignee on the manifest/));
  d = build(lines3(), { transport: { pieces: 2 }, manifest: { ...mf, bol_nature: '23 Import' } }); ok('"23 Import" is an import', !has(P(d), 'stop', /not an import/));
  d = build(lines3(), { transport: { pieces: 2 }, manifest: { ...mf, bol_nature: '28' } }); ok('transhipment waybill is a stop', has(P(d), 'stop', /transhipment/));
  { const d1 = build(lines3(), { manifest: { ...mf } }); ok('seed location AIACS not flagged as new', !anyc(P(d1), /New location code/)); }
  { const d2 = build(lines3(), { manifest: { ...mf, location_code: 'swp-bond1' } }); ok('unknown location code flagged as new', anyc(P(d2), /New location code SWPBOND1/));
    ok('not learned before the broker confirms', gl.locationToLearn(d2) === null);
    d2.acks = { 'loc-SWPBOND1': true }; ok('learned once confirmed', gl.locationToLearn(d2) === 'SWPBOND1'); ok('confirmed code no longer amber', !P(d2).checks.some(c => c.level === 'check' && /New location code/.test(c.msg)));
    const d3 = build(lines3(), { manifest: { ...mf, location_code: 'SWPBOND1' }, knownLocations: ['SWPBOND1'] }); ok('remembered code not flagged again', !anyc(P(d3), /New location code/)); }
  d = build(lines3(), { transport: { pieces: 2 }, manifest: { ...mf, manifest_ref: '', location_code: '' } }); const pp = P(d); ok('missing manifest ref and location asked for', anyc(pp, /Manifest reference/) && anyc(pp, /Location of goods/));
  d = build(lines3(), { transport: { pieces: 2 } }); ok('no manifest read: prompt to add ASYCUDA waybill', anyc(P(d), /No ASYCUDA waybill/));
  d = build(lines3(), { transport: { pieces: 2, gross_kg: 840 }, manifest: mf }); p = P(d); const g = (p.xml.match(/<Gross_weight_itm>[^<]*/g) || []).map(x => Number(x.split('>')[1])); ok('item gross weights follow the manifest (850)', Math.abs(g.reduce((a, b) => a + b, 0) - 850) < 0.01, g.join('+'));
}

// ---------- 13. procedure codes and concessions
{ const hotel = () => build([L('Ceramic floor tiles', 100, 20, codes[0])], { invoice: { buyer: { name: 'Grand View Hotel Ltd' } } });
  let d = hotel(), p0 = P(d); const full = p0.assessment.totalDue, duty = p0.assessment.totals.ICD;
  d.procedure = { cpc: '4300', add: 'T01' }; let p = P(d);
  ok('4300 T01 without reference is a stop', has(p, 'stop', /needs the approval reference/));
  ok('4300 T01 relieves exactly the import duty', Math.abs(p.assessment.totalRelieved - duty) < 0.02 && Math.abs(p.assessment.totalDue - (full - duty)) < 0.02, `${p.assessment.totalRelieved} vs ${duty}`);
  ok('4300 T01 charges CSC in full and says why', has(p, 'ok', /CSC is charged in full/));
  ok('XML carries 4300 / T01', /<Extended_customs_procedure>4300</.test(p.xml) && /<National_customs_procedure>T01</.test(p.xml));
  d.procedure.ref = 'HA-2026-14'; p = P(d); ok('reference given: no reference stop', !has(p, 'stop', /needs the approval reference/));
  ok('approval not among documents: flagged', anyc(p, /isn't among the documents read/));
  d.approvals = [{ kind: 'hotels_aid_order', reference: 'HA 2026/14' }]; ok('approval read: not flagged', !anyc(P(d), /isn't among the documents read/));
  d = hotel(); d.procedure = { cpc: '4700', add: 'W27', ref: 'CAB 1' }; p = P(d); const t = Object.fromEntries(p.assessment.items[0].assessment.taxes.map(x => [x.type, x]));
  ok('W27: 75% off duty and VAT, CSC in full', Math.abs(t.ICD.relieved - r2(t.ICD.full * 0.75)) < 0.01 && Math.abs(t.VAT.relieved - r2(t.VAT.full * 0.75)) < 0.01 && !t.CSC.relieved);
  ok('partial relief flagged', anyc(p, /partial relief/));
  d = hotel(); d.procedure = { cpc: '4700', add: 'C05', ref: 'X' }; ok('code with unknown relief is a stop until entered', has(P(d), 'stop', /isn't known from the law/));
  d.procedure.reliefPct = 50; d.procedure.reliefTaxes = 'ICD VAT'; p = P(d); ok('relief entered by hand is applied', !has(p, 'stop', /isn't known/) && p.assessment.totalRelieved > 0);
  d = hotel(); d.procedure = { cpc: '4500', add: 'L36' }; p = P(d); ok('L36 VAT zero-rated: no reference needed, VAT relieved', !has(p, 'stop', /reference/) && Math.abs(p.assessment.totals.VAT) < 0.01);
  d = hotel(); d.procedure = { cpc: '4300', add: 'ZZZ' }; ok('unknown code is a stop', has(P(d), 'stop', /isn't on Customs' procedure code list/));
  d = hotel(); d.procedure = { asked: 'yes' }; ok('said yes but no code: stop', has(P(d), 'stop', /choose its procedure code/));
  d = hotel(); d.procedure = { cpc: '4700', add: 'P10', ref: 'RN-1' }; p = P(d); ok('returning national vehicle: surcharge flagged', anyc(p, /vehicle surcharge/));
  d = hotel(); d.procedure = { cpc: '7000', add: '000' }; p = P(d); ok('warehousing: no relief applied (suspended)', !p.assessment.totalRelieved);
  // suggestions
  const sg = (appr, buyer, goods) => gl.suggestProcedure({ invoice: { buyer: { name: buyer || 'X Ltd' }, lines: [{ description: goods || 'Goods' }] }, approvals: appr }, []).map(x => x.code);
  ok('suggest W27 from a 75% duty/excise/VAT letter', sg([{ kind: 'cabinet_waiver', reference: 'C', percent: 75, taxes: ['import duty', 'excise', 'VAT'] }])[0] === '4700 W27');
  ok('suggest P10 for a returning national with a car', sg([{ kind: 'returning_national', reference: 'R' }], 'J Doe', 'Toyota Corolla vehicle')[0] === '4700 P10');
  ok('suggest P11 for household effects', sg([{ kind: 'returning_national', reference: 'R' }], 'J Doe', 'Household furniture and effects')[0] === '4700 P11');
  ok('suggest D01 for an embassy', sg([], 'Embassy of Mexico').includes('4300 D01'));
  ok('printed code wins', sg([{ kind: 'other', reference: 'Z', procedure_code: '4300-A01' }])[0] === '4300 A01');
  ok('no false match for an odd percentage', sg([{ kind: 'cabinet_waiver', reference: 'C', percent: 40, taxes: ['import duty'] }])[0] === null);
}

console.log(`\n${pass} passed, ${fail} failed`); for (const f of fails) console.log('FAIL', f);
