// Green Lane: GENERATE an ASYCUDA degroupage (Awbolds) from a forwarder's house list, for the consolidator to lodge.
// The reverse of manifest-xml.js: takes a master reference + Green Lane houses and emits schema-valid Awbolds XML.
// Element order and the mandatory fields follow Customs' Awbolds-SVG.xsd (validated with xmllint in tests/manifest-build.js).
// Shared by the page (window.ManifestBuild) and the tests (require). No network, no storage.
(function (root) {
  // characters XML 1.0 cannot carry at all (a stray NUL or bell from a pasted spreadsheet would make the whole file unreadable)
  const BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, LONE = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;
  const esc = v => String(v == null ? '' : v).replace(BAD, '').replace(LONE, m => (m.length === 2 ? m : '')).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const clean = v => String(v == null ? '' : v).replace(BAD, '').replace(LONE, m => (m.length === 2 ? m : ''));   // unreadable characters out first, so 'empty' and 'too long' are judged on what will be written
  const up = v => clean(v).trim().toUpperCase();
  const s = v => clean(v).trim();
  const INT_MAX = 2147483647;   // xs:int in Customs' schema
  const numOr = (v, d) => { const n = Number(v); return isFinite(n) ? n : d; };
  // a real calendar date in yyyy-mm-dd (ASYCUDA's xs:date), not just the right shape
  const validDate = v => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s(v)); if (!m) return false; const [y, mo, d] = [+m[1], +m[2], +m[3]]; const dt = new Date(Date.UTC(y, mo - 1, d)); return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d; };

  // one XML element: el('Tag', 'text') or el('Tag', [childLines...]); indent is applied by the caller via join
  function line(indent, tag, value) { return `${'\t'.repeat(indent)}<${tag}>${esc(value)}</${tag}>`; }
  function open(indent, tag) { return `${'\t'.repeat(indent)}<${tag}>`; }
  function close(indent, tag) { return `${'\t'.repeat(indent)}</${tag}>`; }

  // Which houses can't be built, and why — checked before emitting so we never produce invalid XML.
  function problems(houses, master) {
    master = master || {};
    const out = [];
    houses.forEach((h, i) => {
      const who = s(h.bol_reference) || `row ${i + 1}`;
      if (!s(h.bol_reference)) out.push(`Row ${i + 1}: no waybill reference`);
      if (!s(h.exporter)) out.push(`${who}: no exporter/shipper name (mandatory on a house bill)`);
      if (!s(h.departure_code) && !s(h.departure)) out.push(`${who}: no place of loading (UN/LOCODE)`);
      if (!s(h.package_code)) out.push(`${who}: no package type code`);
      if (h.packages == null || !isFinite(Number(h.packages))) out.push(`${who}: no package count`);
      if (h.gross_kg == null || !isFinite(Number(h.gross_kg))) out.push(`${who}: no gross weight`);
      // what Customs' Awbolds-SVG.xsd allows: a file that breaks it is refused by ASYCUDA, so say so here, in plain words
      if (isFinite(Number(h.packages)) && h.packages != null && Number(h.packages) <= 0) out.push(`${who}: package count must be more than 0`);
      if (isFinite(Number(h.gross_kg)) && h.gross_kg != null && Number(h.gross_kg) < 0) out.push(`${who}: gross weight can't be negative`);
      const tooLong = (label, v, max) => { if (s(v).length > max) out.push(`${who}: ${label} is ${s(v).length} characters (Customs allows ${max})`); };
      tooLong('waybill reference', h.bol_reference, 17);
      tooLong('exporter code', h.exporter_code, 17);
      tooLong('consignee code', h.consignee_code, 17);
      tooLong('shipping agent code', s(h.shipping_agent_code) || s(master.shippingAgent) || s(h.consignee_code), 17);
      tooLong('place of loading', up(h.departure_code) || up(h.departure) || up(master.loading), 5);
      tooLong('place of unloading', up(h.unloading_code) || up(master.unloading) || 'VCKTN', 5);
      tooLong('package type code', h.package_code, 17);
      tooLong('location code', h.location_code, 17);
      tooLong('freight currency', h.freight_currency, 3);
      tooLong('freight terms', h.freight_terms, 3);
      if (h.line_number != null && h.line_number !== '' && !(Number.isInteger(Number(h.line_number)) && Number(h.line_number) > 0 && Number(h.line_number) <= INT_MAX)) out.push(`${who}: line number must be a whole number between 1 and ${INT_MAX}`);
      const given = x => x != null && x !== '';
      if (given(h.freight) && !(isFinite(Number(h.freight)) && Number(h.freight) >= 0)) out.push(`${who}: freight "${s(h.freight)}" is not an amount`);
      // a vehicle house: the schema wants a chassis, engine and make, and whole numbers for size, mileage and year
      if (h.vehicle) {
        const v = h.vehicle;
        if (!s(v.chassis)) out.push(`${who}: vehicle has no chassis number`);
        if (!s(v.engine)) out.push(`${who}: vehicle has no engine number`);
        if (!s(v.make) && !s(v.model)) out.push(`${who}: vehicle has no make`);
        tooLong('chassis number', v.chassis, 30); tooLong('engine number', v.engine, 30);
        for (const [label, x] of [['engine size (cc)', v.cc], ['mileage', v.odometer], ['year', v.year]])
          if (given(x) && !(Number.isInteger(Number(x)) && Number(x) >= 0 && Number(x) <= INT_MAX)) out.push(`${who}: vehicle ${label} "${s(x)}" must be a whole number`);
      }
    });
    // each waybill and each line number once in the file (a repeat would make two entries for one waybill)
    const seen = {}, seenLine = {};
    houses.forEach((h, i) => {
      const r = up(h.bol_reference), ln = numOr(h.line_number, i + 1);
      if (r) { if (seen[r] !== undefined) out.push(`${s(h.bol_reference)}: waybill reference used twice (rows ${seen[r] + 1} and ${i + 1})`); else seen[r] = i; }
      if (seenLine[ln] !== undefined) out.push(`Line number ${ln} used twice (rows ${seenLine[ln] + 1} and ${i + 1})`); else seenLine[ln] = i;
    });
    return out;
  }

  // air if the house or the master says so: an air waybill house, the airport office, or an 11-digit master air waybill (e.g. 001-12345675)
  function isAir(h, master) {
    h = h || {}; master = master || {};
    return h.kind === 'awb' || /^AWB$/i.test(s(h.bol_type_code)) || /^(VCAIA|VCSVD)$/i.test(s(master.office)) || /^\d{3}-?\d{8}$/.test(s(master.reference));
  }

  function bolSegment(h, i, master) {
    const L = [];
    L.push(open(2, 'Bol_segment'));
    // 1. Bol_id
    L.push(open(3, 'Bol_id'));
    L.push(line(4, 'Bol_reference', s(h.bol_reference)));
    L.push(line(4, 'Line_number', numOr(h.line_number, i + 1)));
    L.push(line(4, 'Bol_nature', s(h.bol_nature) || '23'));          // 23 = import
    // Caribbean ASYCUDA waybill types: 710 bill of lading (sea house), 711 master bill (sea), AWB air waybill (air house),
    // MAB master air waybill. A degroupage line is a house, so AWB by air and 710 by sea, unless the house says otherwise
    L.push(line(4, 'Bol_type_code', s(h.bol_type_code) || (isAir(h, master) ? 'AWB' : '710')));
    L.push(close(3, 'Bol_id'));
    // 2. Transport_information (shipping agent — the consolidator's code, may be blank)
    L.push(open(3, 'Transport_information'));
    L.push(open(4, 'Shipping_Agent'));
    L.push(line(5, 'Shipping_Agent_code', s(h.shipping_agent_code) || s(master.shippingAgent) || s(h.consignee_code) || ''));
    L.push(line(5, 'Shipping_Agent_name', ''));
    L.push(close(4, 'Shipping_Agent'));
    L.push(close(3, 'Transport_information'));
    // 3. Load_unload_place
    L.push(open(3, 'Load_unload_place'));
    L.push(line(4, 'Place_of_loading_code', up(h.departure_code) || up(h.departure) || up(master.loading)));
    L.push(line(4, 'Place_of_unloading_code', up(h.unloading_code) || up(master.unloading) || 'VCKTN'));
    L.push(close(3, 'Load_unload_place'));
    // 4. Traders_segment: Exporter, [Notify], Consignee
    L.push(open(3, 'Traders_segment'));
    L.push(open(4, 'Exporter'));
    L.push(line(5, 'Exporter_code', s(h.exporter_code) || ''));
    L.push(line(5, 'Exporter_name', s(h.exporter).slice(0, 70)));
    L.push(line(5, 'Exporter_address', s(h.exporter_address).slice(0, 70)));
    L.push(close(4, 'Exporter'));
    L.push(open(4, 'Consignee'));
    L.push(line(5, 'Consignee_code', s(h.consignee_code) || ''));
    L.push(line(5, 'Consignee_name', s(h.consignee).slice(0, 70)));
    L.push(line(5, 'Consignee_address', s(h.consignee_address)));
    L.push(close(4, 'Consignee'));
    L.push(close(3, 'Traders_segment'));
    // 5. Vehicles_segment (before Goods_segment in the schema) — only if this house is a vehicle
    const v = h.vehicle;
    if (v) {
      L.push(open(3, 'Vehicles_segment'));
      L.push(line(4, 'Chassis_number', s(v.chassis)));
      L.push(line(4, 'Engine_number', s(v.engine)));
      L.push(line(4, 'Engine_capacity', numOr(v.cc, 0)));
      L.push(line(4, 'Odometer_reading', numOr(v.odometer, 0)));
      L.push(line(4, 'Make_code', (up(v.make) || up(v.model)).slice(0, 20)));
      L.push(line(4, 'Make_name', (up(v.model) || up(v.make)).slice(0, 40)));
      L.push(line(4, 'Manufacturing_year', numOr(v.year, 0)));
      L.push(line(4, 'Color', (up(v.color) || 'UNKNOWN').slice(0, 30)));
      L.push(line(4, 'Condition', (up(v.condition) || 'USED').slice(0, 20)));
      L.push(close(3, 'Vehicles_segment'));
    }
    // 6. Goods_segment
    L.push(open(3, 'Goods_segment'));
    L.push(line(4, 'Number_of_packages', numOr(h.packages, 0)));
    L.push(line(4, 'Package_type_code', up(h.package_code) || 'PK'));
    L.push(line(4, 'Gross_mass', numOr(h.gross_kg, 0)));
    L.push(line(4, 'Shipping_marks', s(h.marks)));
    L.push(line(4, 'Goods_description', s(h.description)));
    L.push(line(4, 'Volume_in_cubic_meters', numOr(h.volume, 0)));
    L.push(line(4, 'Num_of_ctn_for_this_bol', 0));
    L.push(line(4, 'Num_of_vehicles_for_this_bol', v ? 1 : 0));
    L.push(close(3, 'Goods_segment'));
    // 7. Value_segment (freight)
    L.push(open(3, 'Value_segment'));
    L.push(open(4, 'Freight_segment'));
    L.push(line(5, 'PC_indicator', up(h.freight_terms) || 'PP'));
    L.push(line(5, 'Freight_value', numOr(h.freight, 0)));
    L.push(line(5, 'Freight_currency', up(h.freight_currency) || 'USD'));
    L.push(close(4, 'Freight_segment'));
    L.push(close(3, 'Value_segment'));
    // 8. Location (where the goods sit)
    L.push(open(3, 'Location'));
    L.push(line(4, 'Location_code', up(h.location_code) || up(master.location)));
    L.push(close(3, 'Location'));
    // 9. Authorize (optional in Customs' schema): the company and declarant codes, when the company has set them
    if (s(master.company) || s(master.declarant)) {
      L.push(open(3, 'Authorize'));
      if (s(master.company)) L.push(line(4, 'Company_code', up(master.company).slice(0, 17)));
      if (s(master.declarant)) L.push(line(4, 'Declarant_code', up(master.declarant).slice(0, 17)));
      L.push(close(3, 'Authorize'));
    }
    L.push(close(2, 'Bol_segment'));
    return L.join('\n');
  }

  // master: { office, voyage, date (yyyy-mm-dd), reference, loading, unloading, shippingAgent }
  // houses: Green Lane house objects (same shape manifest-xml.js produces)
  function buildDegroupage(master, houses) {
    master = master || {}; houses = houses || [];
    const errs = [];
    if (!s(master.office)) errs.push('Master: no customs office code');
    if (!s(master.voyage)) errs.push('Master: no voyage/flight number');
    if (!s(master.date)) errs.push('Master: no date of departure (yyyy-mm-dd)');
    else if (!validDate(master.date)) errs.push(`Master: date of departure "${s(master.date)}" is not a real yyyy-mm-dd date`);
    if (!s(master.reference)) errs.push('Master: no master bill reference');
    const mlong = (label, v, max) => { if (s(v).length > max) errs.push(`Master: ${label} is ${s(v).length} characters (Customs allows ${max})`); };
    mlong('customs office code', master.office, 5); mlong('voyage/flight number', master.voyage, 17); mlong('master bill reference', master.reference, 17);
    if (!houses.length) errs.push('No house waybills to degroupage');
    errs.push(...problems(houses, master));
    if (errs.length) return { error: errs };

    const L = [];
    L.push('<?xml version="1.0" encoding="UTF-8"?>');
    L.push('<Awbolds xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="Awbolds-SVG.xsd">');
    L.push(open(1, 'Master_bol'));
    L.push(line(2, 'Customs_office_code', up(master.office)));
    L.push(line(2, 'Voyage_number', up(master.voyage)));
    L.push(line(2, 'Date_of_departure', s(master.date)));
    L.push(line(2, 'Reference_number', s(master.reference)));
    L.push(close(1, 'Master_bol'));
    houses.forEach((h, i) => L.push(bolSegment(h, i, master)));
    L.push('</Awbolds>');
    return { ok: true, xml: L.join('\n') + '\n', count: houses.length };
  }

  const api = { buildDegroupage, problems, isAir };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ManifestBuild = api;
})(typeof window !== 'undefined' ? window : this);
