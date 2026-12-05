// Green Lane: Open entry. Turns an ASYCUDA entry file (an IM 4 declaration: one Green Lane made, in either layout,
// or one exported from ASYCUDA itself) back into a Green Lane entry the broker can work on again. Duty is worked out
// afresh from the lines, codes, costs and rates; ASYCUDA's own figures in the file are kept only to compare with.
// Shared by the page (window.OpenEntry) and the tests (require). No network, no storage.
(function (root) {
  // ---- a small XML reader: elements and text only (ASYCUDA files carry no attributes that matter)
  function parseXml(src) {
    const s = String(src || '').replace(/^﻿/, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!DOCTYPE[^>]*>/gi, '');
    const rootNode = { tag: '#root', kids: [], text: '' }, stack = [rootNode], re = /<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w.\-:]*)([^>]*?)(\/?)>|([^<]+)/g;
    const dec = t => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16))).replace(/&amp;/g, '&');
    let m;
    while ((m = re.exec(s))) {
      const top = stack[stack.length - 1];
      if (m[1] !== undefined) top.text += m[1];
      else if (m[6] !== undefined) top.text += dec(m[6]);
      else if (m[2]) { if (stack.length > 1 && top.tag === m[3]) stack.pop(); else { const i = stack.map(n => n.tag).lastIndexOf(m[3]); if (i > 0) stack.length = i; } }
      else { const n = { tag: m[3], kids: [], text: '' }; top.kids.push(n); if (!m[5] && !/\/\s*$/.test(m[4])) stack.push(n); }
    }
    return rootNode.kids[0] || null;
  }
  const kid = (n, tag) => n && n.kids.find(k => k.tag === tag);
  const kids = (n, tag) => (n ? n.kids.filter(k => k.tag === tag) : []);
  const at = (n, path) => { let x = n; for (const p of path.split('/')) { x = kid(x, p); if (!x) return null; } return x; };
  // text of the first path that has a value; <Tag><null/></Tag> counts as empty, as ASYCUDA writes it
  const txt = (n, ...paths) => { for (const p of paths) { const x = at(n, p); if (x && !kid(x, 'null')) { const v = x.text.trim(); if (v) return v; } } return ''; };
  const num = (n, ...paths) => { const v = txt(n, ...paths); if (v === '') return null; const x = Number(v.replace(/,/g, '')); return isFinite(x) ? x : null; };
  const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
  const firstLine = v => String(v || '').split(/\r?\n/)[0].trim();
  const rest = v => String(v || '').split(/\r?\n/).slice(1).map(x => x.trim()).filter(Boolean).join(', ');
  // ASYCUDA writes dates as 10/9/26 (month/day/year); Green Lane keeps 2026-10-09
  const isoDate = v => { const m = String(v || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/); if (!m) return /^\d{4}-\d{2}-\d{2}/.test(v || '') ? String(v).slice(0, 10) : ''; const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; };

  // one cost line in either layout: { amount (foreign), nat (EC$), code, rate }
  function cost(n, a, u) {
    const g = at(n, a) || at(n, u); if (!g) return null;
    const amount = num(g, 'Amount_foreign_currency'), nat = num(g, 'Amount_national_currency');
    let code = txt(g, 'Currency_code').toUpperCase(); const rate = num(g, 'Currency_rate');
    if (!code && /no foreign currency/i.test(txt(g, 'Currency_name'))) code = '';
    if (!amount && !nat) return null;
    return { amount: amount ?? nat, nat, code: code || (nat !== null && amount === null ? 'XCD' : ''), rate };
  }

  function open(xml, name) {
    const R = parseXml(xml);
    if (!R) return { error: `${name || 'This file'} isn't an XML file Green Lane can read.` };
    if (R.tag !== 'ASYCUDA' || !at(R, 'Identification')) {
      if (/Awmds|Awbolds|Manifest/i.test(R.tag)) return { error: `${name || 'This file'} is a manifest or waybill file, not an entry. Add it under New entry (it fills in the waybill) or in Batches.` };
      return { error: `${name || 'This file'} isn't an ASYCUDA entry file.` };
    }
    const type = txt(R, 'Identification/Type/Type_of_declaration'), gen = txt(R, 'Identification/Type/Declaration_gen_procedure_code', 'Identification/Type/General_procedure_code');
    if (type && type !== 'IM') return { error: `This is ${type === 'EX' ? 'an export' : 'a ' + type} entry (${type}${gen ? ' ' + gen : ''}). Green Lane prepares import entries (IM 4) only.` };
    if (gen && gen !== '4') return { error: `This is an IM ${gen} entry. Green Lane prepares IM 4 entries only${gen === '7' ? ' (IM 7 warehouse entries are done separately)' : ''}.` };
    const items = kids(R, 'Item'); if (!items.length) { const w = kid(R, 'Items'); if (w) items.push(...kids(w, 'Item')); }
    if (!items.length) return { error: 'The file has no items to open.' };
    const notes = [];

    // ---- the whole entry
    const office = { code: txt(R, 'Identification/Office_segment/Customs_clearance_office_code'), name: txt(R, 'Identification/Office_segment/Customs_Clearance_office_name', 'Identification/Office_segment/Customs_clearance_office_name') };
    const docs = items.flatMap(it => kids(it, 'Attached_documents').flatMap(g => kid(g, 'Attached_document') ? kids(g, 'Attached_document') : [g]))
      .map(g => ({ code: txt(g, 'Attached_document_code').toUpperCase(), name: txt(g, 'Attached_document_name'), reference: txt(g, 'Attached_document_reference'), date: isoDate(txt(g, 'Attached_document_date')) }));
    const invDoc = docs.find(x => x.code === 'IV05'), billDoc = docs.find(x => /^BL\d\d$/.test(x.code));
    const air = office.code === 'VCAIA' || (billDoc && /^BL0[67]$/.test(billDoc.code)) || txt(R, 'Transport/Means_of_transport/Border_information/Mode') === '4';
    const consName = txt(R, 'Traders/Consignee/Consignee_name'), expName = txt(R, 'Traders/Exporter/Exporter_name');
    const invCost = cost(R, 'Valuation/Gs_Invoice', 'Valuation/Invoice');
    const invCur = (invCost && invCost.code) || txt(R, 'Valuation/Gs_Invoice/Currency_code', 'Valuation/Invoice/Currency_code').toUpperCase();
    const invRate = (invCost && invCost.rate) || num(R, 'Valuation/Gs_Invoice/Currency_rate', 'Valuation/Invoice/Currency_rate') || null;   // kept even when the invoice total is 0
    const bol = txt(items[0], 'Previous_doc/Summary_declaration', 'Previous_document/Summary_declaration') || (billDoc && billDoc.reference) || '';
    const term = txt(R, 'Transport/Delivery_terms/Code').toUpperCase() || txt(items[0], 'IncoTerms/Code').toUpperCase();

    const d = {
      office: office.code ? office : undefined,
      consigneeCode: txt(R, 'Traders/Consignee/Consignee_code').toUpperCase() || undefined,
      exchangeRate: invCur === 'XCD' ? 1 : invRate || undefined,
      invoice: {
        number: (invDoc && invDoc.reference) || '', date: (invDoc && invDoc.date) || '', currency: invCur || '', incoterm: term || '',
        seller: { name: firstLine(expName), address: rest(expName) || undefined, country: txt(R, 'General_information/Country/Export/Export_country_code', 'General_information/Country/Trading_country').toUpperCase() || undefined },
        buyer: { name: firstLine(consName), address: rest(consName) || undefined },
        charges: {}, lines: [],
      },
      firstDestination: txt(R, 'General_information/Country/Country_first_destination') || undefined,
      transport: { kind: air ? 'awb' : 'bl', number: bol || undefined, carrier: txt(R, 'Transport/Means_of_transport/Departure_arrival_information/Identity') || undefined, identity: txt(R, 'Transport/Means_of_transport/Departure_arrival_information/Identity') || undefined, nationality: txt(R, 'Transport/Means_of_transport/Departure_arrival_information/Nationality') || txt(R, 'Transport/Means_of_transport/Border_information/Nationality') || undefined, container: txt(R, 'Transport/Container_flag') === 'true' || undefined, date: (billDoc && billDoc.date) || undefined },
      manifest: { manifest_ref: txt(R, 'Identification/Manifest_reference_number') || undefined, bol_reference: bol || undefined, location_code: txt(R, 'Transport/Location_of_goods') || undefined,
        departure_code: txt(R, 'Transport/Place_of_loading/Code').toUpperCase() || undefined, departure: txt(R, 'Transport/Place_of_loading/Name') || undefined },
      items: [], acks: {}, overrides: {}, costCurrency: {}, rates: {}, rateFrom: {},
    };
    // permits and certificates the entry was lodged with (PM.. permits, CE.. certificates): kept so the checks know they exist
    const seenDoc = new Set(), perm = [], certs = [];
    for (const x of docs) { const k = x.code + '|' + x.reference; if (seenDoc.has(k)) continue; seenDoc.add(k);
      if (/^PM/.test(x.code) || /phyto|veterinar|health certificate/i.test(x.name)) perm.push({ type: x.name || x.code, number: x.reference || undefined, date: x.date || undefined, code: x.code, fromFile: true });
      else if (/^CE/.test(x.code)) certs.push({ type: x.name || x.code, title: x.name || x.code, reference: x.reference || undefined, date: x.date || undefined, code: x.code, fromFile: true }); }
    if (perm.length) d.permits = perm; if (certs.length) d.documents = certs;
    if (perm.length || certs.length) notes.push(['ok', `Documents listed in the file: ${[...perm.map(x => x.type), ...certs.map(x => x.type)].map(x => x.toLowerCase()).join(', ')}. Attach the documents themselves if you need them for the checks`]);
    const pay = txt(R, 'Financial/Mode_of_payment');
    if (pay) d.payment = /account/i.test(pay) ? { mode: 'account', pra: txt(R, 'Financial/Deffered_payment_reference', 'Financial/Deferred_payment_reference') || '' } : { mode: 'cash' };

    // ---- costs, each in its own currency, as the file has them
    const seenRate = (code, rate) => { if (code && rate && code !== invCur && code !== 'XCD') { d.rates[code] = rate; d.rateFrom[code] = { rate, source: 'file', from: name || 'entry file' }; } };
    const C = { external_freight: cost(R, 'Valuation/Gs_external_freight', 'Valuation/External_freight'), internal_freight: cost(R, 'Valuation/Gs_internal_freight', 'Valuation/Internal_freight'),
      insurance: cost(R, 'Valuation/Gs_insurance', 'Valuation/Insurance'), other: cost(R, 'Valuation/Gs_other_cost', 'Valuation/Other_cost'), discount: cost(R, 'Valuation/Gs_deduction', 'Valuation/Deduction') };
    // the 1% insurance Customs charges when none is declared: leave it out and Green Lane works it out again the same way
    if (C.insurance && C.insurance.code === 'XCD' && invCost && invCost.nat !== null) {
      const cf = r2(invCost.nat + ['external_freight', 'internal_freight', 'other'].reduce((s, k) => s + ((C[k] && C[k].nat) || 0), 0) - ((C.discount && C.discount.nat) || 0));
      if (Math.abs(Math.floor(cf + 1e-9) / 100 - (C.insurance.nat ?? C.insurance.amount)) <= 0.011) { C.insurance = null; notes.push(['ok', 'Insurance was the 1% Customs charges when none is declared: Green Lane works it out again']); }
    }
    for (const [k, c] of Object.entries(C)) {
      if (!c) continue;
      d.invoice.charges[k] = r2(c.amount);
      if (c.code && c.code !== invCur) { d.costCurrency[k] = c.code; seenRate(c.code, c.rate); }
    }
    if (C.insurance) notes.push(['check', `Insurance kept as in the file (${C.insurance.code || invCur} ${C.insurance.amount.toFixed(2)}). Clear it to have Green Lane work out the 1% again`]);

    // ---- the lines
    let pk = 0, pkCode = '', gross = 0, grossAny = false; const procs = [];
    // ASYCUDA keeps blank item forms (no code, no goods, no value): those aren't lines
    const blank = it => !txt(it, 'Tarification/HScode/Commodity_code', 'Tariff/Harmonized_system/Commodity_code') && !num(it, 'Valuation_item/Item_Invoice/Amount_foreign_currency', 'Valuation_item/Invoice/Amount_foreign_currency') && !txt(it, 'Goods_description/Commercial_Description', 'Goods_description/Description_of_goods');
    const dropped = items.filter(blank).length; if (dropped) { for (let k = items.length - 1; k >= 0; k--) if (blank(items[k])) items.splice(k, 1); notes.push(['ok', `${dropped} blank item${dropped === 1 ? '' : 's'} in the file left out`]); }
    if (!items.length) return { error: 'The file has no filled-in items to open.' };
    items.forEach((it, i) => {
      const hs = txt(it, 'Tarification/HScode/Commodity_code', 'Tariff/Harmonized_system/Commodity_code').replace(/\D/g, ''), prec = txt(it, 'Tarification/HScode/Precision_1', 'Tariff/Harmonized_system/Precision_1').replace(/\D/g, '');
      const code = !hs ? '' : (hs + prec).length === 11 ? hs + prec : (hs.padEnd(8, '0') + (prec || '').padEnd(3, '0')).slice(0, 11);
      const cpc = txt(it, 'Tarification/Extended_customs_procedure', 'Tariff/Extended_customs_procedure') || '4000', add = txt(it, 'Tarification/National_customs_procedure', 'Tariff/National_customs_procedure') || '000';
      procs.push(`${cpc} ${add}`);
      const units = [...kids(at(it, 'Tarification'), 'Supplementary_unit'), ...kids(at(it, 'Tariff'), 'Supplementary_unit')]
        .map(u => ({ code: txt(u, 'Suppplementary_unit_code', 'Supplementary_unit_code').toUpperCase(), qty: num(u, 'Suppplementary_unit_quantity', 'Supplementary_unit_quantity') }));
      const nmb = units.find(u => u.code === 'NMB'), ltr = units.find(u => u.code === 'LTR'), mtk = units.find(u => u.code === 'MTK'), mtr = units.find(u => u.code === 'MTR'), kgm = units.find(u => u.code === 'KGM');
      const amount = num(it, 'Valuation_item/Item_Invoice/Amount_foreign_currency', 'Valuation_item/Invoice/Amount_foreign_currency') ?? 0;
      const qty = nmb && nmb.qty ? nmb.qty : 1;
      const g = num(it, 'Valuation_item/Weight_itm/Gross_weight_itm', 'Valuation_item/Weight/Gross_weight_itm'), n = num(it, 'Valuation_item/Weight_itm/Net_weight_itm', 'Valuation_item/Weight/Net_weight_itm');
      if (g !== null) { gross += g; grossAny = true; }
      const np = num(it, 'Packages/Number_of_packages'); if (np) pk += np; if (!pkCode) pkCode = txt(it, 'Packages/Kind_of_packages_code').toUpperCase();
      d.invoice.lines.push({ description: txt(it, 'Goods_description/Commercial_Description', 'Goods_description/Commercial_description', 'Goods_description/Description_of_goods'),
        quantity: qty, unit: 'EA', unit_price: null, amount, ...(nmb && nmb.qty ? { containers: nmb.qty } : {}), origin: txt(it, 'Goods_description/Country_of_origin_code').toUpperCase() || undefined,
        net_kg: n ?? undefined, ...(g ? { gross_kg: g } : {}), ...(ltr && ltr.qty ? { litres: ltr.qty } : {}), ...(mtk && mtk.qty ? { sqm: mtk.qty } : {}), ...(mtr && mtr.qty ? { metres: mtr.qty } : {}), ...(kgm && kgm.qty && n == null ? { net_kg: kgm.qty } : {}) });
      const item = code ? { code, source: 'file', confidence: 1 } : { code: '' };
      if (`${cpc} ${add}` !== '4000 000') { item.cpc = cpc; item.add = add; }
      d.items.push(item);
      if (txt(it, 'Tarification/Preference_code', 'Tariff/Preference_code')) d.acks['pref' + i] = true;
    });
    // one procedure for every line goes on the entry; mixed procedures stay on their lines
    if (new Set(procs).size === 1 && procs[0] !== '4000 000') { const [cpc, add] = procs[0].split(' '); d.procedure = { cpc, add }; d.items.forEach(x => { delete x.cpc; delete x.add; }); }
    if (d.procedure || d.items.some(x => x.cpc)) notes.push(['check', 'Concession lines: add the approval reference again (the entry file doesn\'t carry it)']);
    if (pk) d.manifest.packages = pk; if (pkCode) d.manifest.package_code = pkCode;
    const totW = num(R, 'Valuation/Weight/Gross_weight', 'Valuation/Total/Total_weight');
    if (totW || grossAny) d.transport.gross_kg = r2(totW || gross);
    // vehicle details (ASYCUDA's Vehicle_List, one per vehicle line, by item number): year, engine size, fuel and the rest come back
    const VL = (at(R, 'Vehicle_List') || { kids: [] }).kids.filter(v => v.tag === 'Vehicle');
    VL.forEach((v, k) => {
      const n = (num(v, 'Item_number') || (k + 1)) - 1, l = d.invoice.lines[n]; if (!l) return;
      const fuel = { G: 'gasoline', D: 'diesel', H: 'hybrid', E: 'electric' }[txt(v, 'Fuel_code').toUpperCase()] || txt(v, 'Fuel_name').toLowerCase() || undefined;
      const yr = num(v, 'Manufacture_year'), cc = num(v, 'Engine_displacement');
      if (yr) l.year = yr; if (cc) l.engine_cc = cc; if (fuel) l.fuel = fuel;
      l.vehicle = { chassis: txt(v, 'Chassis_number') || undefined, vin: txt(v, 'Vin_number') || undefined, engineNo: txt(v, 'Engine_number') || undefined, make: txt(v, 'Make_name', 'Make_code') || undefined, model: txt(v, 'Model_name', 'Model_code') || undefined,
        colour: txt(v, 'Color') || undefined, used: txt(v, 'Used_flag') === 'true', seats: num(v, 'Seating_capacity') || undefined, doors: num(v, 'Doors_number') || undefined, odometer: num(v, 'Odometer_reading') || undefined,
        steering: txt(v, 'Seating_position_code') || undefined, fuelCode: txt(v, 'Fuel_code') || undefined, fuelName: txt(v, 'Fuel_name') || undefined, curbKg: num(v, 'Curb_weight') || undefined };
    });

    // ---- what ASYCUDA said about it, to compare with
    const reg = at(R, 'Identification/Registration');
    const regNo = reg && txt(reg, 'Number') ? `${txt(reg, 'Serial_number')} ${txt(reg, 'Number')}`.trim() : '';
    const asy = { registration: regNo || null, registered: reg ? isoDate(txt(reg, 'Date')) || null : null, totalTaxes: num(R, 'Financial/Amounts/Totals_taxes', 'Assessment_notice/Total_item_taxes') };
    d.openedFrom = { file: name || null, at: new Date().toISOString(), ...asy };
    if (regNo) notes.unshift(['ok', `ASYCUDA registration ${regNo}${asy.registered ? ' of ' + asy.registered : ''}${asy.totalTaxes !== null ? `: taxes EC$${asy.totalTaxes.toFixed(2)} in the file` : ''}. Green Lane works the duty out again below`]);
    if (!d.invoice.number) notes.push(['check', 'No invoice number in the file: add it from the invoice']);
    // tidy: no empty objects or undefined values
    const clean = o => { if (Array.isArray(o)) return o.map(clean); if (o && typeof o === 'object') { const r = {}; for (const [k, v] of Object.entries(o)) { if (v === undefined || v === '') continue; r[k] = clean(v); } return r; } return o; };
    const out = clean(d); for (const k of ['costCurrency', 'rates', 'rateFrom', 'overrides', 'manifest', 'transport']) out[k] = out[k] || {};
    out.invoice.charges = out.invoice.charges || {}; out.invoice.lines = out.invoice.lines || []; out.acks = out.acks || {};
    return { draft: out, notes, items: items.length, asycuda: asy };
  }

  const api = { open, parseXml };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.OpenEntry = api;
})(typeof window !== 'undefined' ? window : this);
