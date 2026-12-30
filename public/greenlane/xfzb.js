// Green Lane: build IATA Cargo-XML house air waybills (XFZB 3.00) from a forwarder's house list, and read Customs' XFNM replies.
// One XFZB per customer (house), linked to the airline's master air waybill. This is how ASYCUDA World takes house air
// waybills straight from forwarders in Aruba, Bangladesh and Angola (SOAP/REST "sendMessageXFZB"); SVG has not published
// whether it offers the same service yet, so Green Lane can also just download the files.
// Field rules (mandatory / optional, recommended lengths, element order) follow the XFZB 3.00 specification and sample that
// US CBP publishes in its Cargo-XML export manifest guide. IATA's own schema (XSD) is not public, so these checks stand in
// for it until Customs or IATA supplies it. Shared by the page (window.Xfzb) and the tests (require). No network, no storage.
(function (root) {
  const BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, LONE = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;
  const clean = v => String(v == null ? '' : v).replace(BAD, '').replace(LONE, m => (m.length === 2 ? m : ''));
  const esc = v => clean(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const s = v => clean(v).replace(/\s+/g, ' ').trim();
  const up = v => s(v).toUpperCase();
  const num = v => (v == null || v === '' || !isFinite(Number(v)) ? null : Number(v));
  const amt = v => (Math.round(Number(v) * 100) / 100).toFixed(2);
  const kg = v => (Math.round(Number(v) * 10) / 10).toFixed(1);

  // Namespaces: IATA's schema names. XFZB 3.00 samples published for ACAS use iata:housewaybill:1 / iata:datamodel:3
  // (HouseWaybill_1.xsd); the later 4.00 sample uses :4. Customs confirms which it wants; both are settable.
  const NS = {
    '3.00': { rsm: 'iata:housewaybill:1', ram: 'iata:datamodel:3', xsd: 'HouseWaybill_1.xsd' },
    '4.00': { rsm: 'iata:housewaybill:4', ram: 'iata:datamodel:4', xsd: 'HouseWaybill_4.xsd' },
  };

  // an airport code (IATA, 3 letters) from what Green Lane holds: USMIA -> MIA, VCAIA / VCSVD / SVD -> SVD
  function airport(v) {
    const c = up(v).replace(/[^A-Z]/g, '');
    if (/^VC(AIA|SVD)$/.test(c) || c === 'AIA') return 'SVD';
    if (c.length === 5) return c.slice(2);
    return c.length === 3 ? c : '';
  }
  // the 2-letter country of a UN/LOCODE (USMIA -> US)
  const countryOf = v => { const c = up(v).replace(/[^A-Z]/g, ''); return c.length === 5 ? c.slice(0, 2) : ''; };
  // the last comma part of an address, as the city, when no city was given ("12 Main St, Kingstown" -> KINGSTOWN)
  const cityOf = v => { const parts = s(v).split(',').map(x => x.trim()).filter(Boolean); return parts.length > 1 ? up(parts[parts.length - 1]).replace(/[^A-Z .'-]/g, '').trim() : ''; };
  const mawbOk = v => /^\d{3}-?\d{8}$/.test(s(v));
  const mawbFmt = v => { const d = s(v).replace(/\D/g, ''); return d.length === 11 ? `${d.slice(0, 3)}-${d.slice(3)}` : s(v); };
  // the MOD-7 check digit on a master air waybill serial (last digit = first seven digits mod 7)
  const mawbCheck = v => { const d = s(v).replace(/\D/g, ''); return d.length === 11 && Number(d.slice(3, 10)) % 7 === Number(d[10]); };

  // What one house becomes: everything the XFZB needs, worked out once, so checking and building agree.
  function shape(h, m) {
    h = h || {}; m = m || {};
    const origin = airport(h.departure_code || h.departure || m.origin || m.loading);
    const dest = airport(h.unloading_code || m.destination || m.unloading || 'SVD');
    const cur = up(h.value_currency || h.freight_currency || m.currency || 'USD').slice(0, 3);
    return {
      hawb: s(h.hawb || h.bol_reference),
      origin, dest,
      pieces: num(h.packages), kg: num(h.gross_kg), chargeKg: num(h.chargeable_kg) ?? num(h.gross_kg),
      description: s(h.description).slice(0, 70),
      shipper: { name: s(h.exporter), street: s(h.exporter_street || ''), city: up(h.exporter_city) || cityOf(h.exporter_address), country: up(h.exporter_country) || countryOf(h.departure_code || h.departure || m.loading), phone: s(h.exporter_phone), email: s(h.exporter_email) },
      consignee: { name: s(h.consignee), street: s(h.consignee_street || ''), city: up(h.consignee_city) || cityOf(h.consignee_address), country: up(h.consignee_country || m.destinationCountry || 'VC'), phone: s(h.consignee_phone), email: s(h.consignee_email), tin: s(h.consignee_code), account: s(h.account) },
      value: num(h.value), cur,
      freight: num(h.freight) ?? 0, freightCur: up(h.freight_currency || cur).slice(0, 3), collect: /^C/i.test(s(h.freight_terms)),
      hs: s(h.hs_code || h.tariff || '').replace(/\D/g, ''),
      originCountry: up(h.origin_country || ''),
    };
  }

  // What stops a house from being filed, in plain words. errors block; warnings are things Customs will likely want.
  function check(h, m, i) {
    m = m || {};
    const x = shape(h, m), who = x.hawb || `row ${(i || 0) + 1}`, errors = [], warnings = [];
    const need = (ok, msg) => { if (!ok) errors.push(`${who}: ${msg}`); };
    need(x.hawb, 'no house waybill number');
    need(x.hawb.length <= 35, `house waybill number is ${x.hawb.length} characters (IATA allows 35)`);
    if (x.hawb && x.hawb.length > 12) warnings.push(`${who}: house waybill number is over 12 characters; some customs systems cut it at 12`);
    need(x.origin, 'no airport of origin (e.g. MIA)');
    need(x.dest, 'no destination airport (SVD for Argyle)');
    need(x.pieces != null && x.pieces > 0, 'no number of pieces');
    need(x.pieces == null || String(Math.round(x.pieces)).length <= 4, 'more than 9,999 pieces on one house waybill');
    need(x.kg != null && x.kg > 0, 'no gross weight');
    need(x.description, 'no description of the goods');
    need(x.shipper.name, 'no shipper name');
    need(x.shipper.city, 'no shipper city');
    need(/^[A-Z]{2}$/.test(x.shipper.country), 'no shipper country (2 letters, e.g. US)');
    need(x.consignee.name, 'no consignee name');
    need(x.consignee.city, 'no consignee city or village');
    need(/^[A-Z]{2}$/.test(x.consignee.country), 'no consignee country (2 letters, e.g. VC)');
    need(x.shipper.name.length <= 70 && x.consignee.name.length <= 70, 'shipper or consignee name over 70 characters');
    need(/^[A-Z]{3}$/.test(x.cur), 'currency is not a 3-letter code');
    if (x.value == null) warnings.push(`${who}: no value for Customs (sent as "no value declared")`);
    if (/^(personal effects|general cargo|misc|various|goods|stc|said to contain)$/i.test(x.description)) warnings.push(`${who}: "${x.description}" is too vague for Customs; say what the goods are`);
    if (!x.consignee.phone && !x.consignee.email) warnings.push(`${who}: no consignee phone or email`);
    return { errors, warnings };
  }

  function problems(houses, master) {
    master = master || {};
    const errors = [], warnings = [];
    if (!s(master.mawb)) errors.push('Master: no master air waybill number');
    else if (!mawbOk(master.mawb)) errors.push(`Master: "${s(master.mawb)}" is not an air waybill number (3-digit airline prefix and 8 digits, e.g. 001-12345675)`);
    else if (!mawbCheck(master.mawb)) warnings.push(`Master: ${mawbFmt(master.mawb)} fails the air waybill check digit; check it against the airline's document`);
    if (!s(master.sender)) errors.push('Master: no sender ID (the forwarder\'s filer code from Customs)');
    const seen = {};
    (houses || []).forEach((h, i) => {
      const r = check(h, master, i); errors.push(...r.errors); warnings.push(...r.warnings);
      const k = up(h.hawb || h.bol_reference);
      if (k) { if (seen[k] != null) errors.push(`${k}: house waybill number used twice (rows ${seen[k] + 1} and ${i + 1})`); else seen[k] = i; }
    });
    if (!(houses || []).length) errors.push('No house waybills');
    return { errors, warnings };
  }

  // ---- building
  const T = (n, tag, v, attrs) => `${'  '.repeat(n)}<ram:${tag}${attrs ? ' ' + attrs : ''}>${esc(v)}</ram:${tag}>`;
  const O = (n, tag, p) => `${'  '.repeat(n)}<${p || 'ram'}:${tag}>`;
  const C = (n, tag, p) => `${'  '.repeat(n)}</${p || 'ram'}:${tag}>`;
  const iso = d => new Date(d || Date.now()).toISOString().replace(/\.\d{3}Z$/, '');

  function party(L, n, tag, p) {
    L.push(O(n, tag));
    if (p.tin && tag === 'ConsigneeParty') L.push(T(n + 1, 'PrimaryID', p.tin, 'schemeAgencyID="1"'));
    L.push(T(n + 1, 'Name', p.name.slice(0, 70)));
    if (p.account) L.push(T(n + 1, 'AccountID', p.account.slice(0, 14)));
    L.push(O(n + 1, 'PostalStructuredAddress'));
    if (p.street) L.push(T(n + 2, 'StreetName', p.street.slice(0, 70)));
    L.push(T(n + 2, 'CityName', p.city.slice(0, 70)));
    L.push(T(n + 2, 'CountryID', p.country));
    L.push(C(n + 1, 'PostalStructuredAddress'));
    if (p.phone || p.email) {   // contact information is optional, but when present it must carry a number or address
      L.push(O(n + 1, 'DefinedTradeContact'));
      if (p.phone) { L.push(O(n + 2, 'DirectTelephoneCommunication')); L.push(T(n + 3, 'CompleteNumber', p.phone.slice(0, 35))); L.push(C(n + 2, 'DirectTelephoneCommunication')); }
      if (p.email) { L.push(O(n + 2, 'URIEmailCommunication')); L.push(T(n + 3, 'URIID', p.email.slice(0, 70))); L.push(C(n + 2, 'URIEmailCommunication')); }
      L.push(C(n + 1, 'DefinedTradeContact'));
    }
    L.push(C(n, tag));
  }

  // master: { mawb, flight, carrier (2-letter airline), date (yyyy-mm-dd departure), arrival (optional), origin, destination,
  //           sender (filer code), recipient, forwarder: { name, city, country }, version ('3.00'), purpose ('Creation'|'Update'|'Deletion') }
  function build(h, master, opts) {
    master = master || {}; opts = opts || {};
    const r = check(h, master);
    if (r.errors.length) return { error: r.errors, warnings: r.warnings };
    const x = shape(h, master), ver = master.version || '3.00', ns = NS[ver] || NS['3.00'];
    const purpose = master.purpose || 'Creation', now = iso(opts.now);
    const L = [];
    L.push('<?xml version="1.0" encoding="UTF-8"?>');
    L.push(`<rsm:HouseWaybill xmlns:rsm="${ns.rsm}" xmlns:ram="${ns.ram}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${ns.rsm} ${ns.xsd}">`);
    // message header
    L.push(O(1, 'MessageHeaderDocument', 'rsm'));
    L.push(T(2, 'ID', `${x.hawb}-${now.replace(/\D/g, '')}`.slice(0, 70)));
    L.push(T(2, 'Name', 'House Waybill'));
    L.push(T(2, 'TypeCode', '703'));
    L.push(T(2, 'IssueDateTime', now));
    L.push(T(2, 'PurposeCode', purpose));
    L.push(T(2, 'VersionID', ver));
    L.push(O(2, 'SenderParty')); L.push(T(3, 'PrimaryID', s(master.sender).slice(0, 70), 'schemeID="C"')); L.push(C(2, 'SenderParty'));
    L.push(O(2, 'RecipientParty')); L.push(T(3, 'PrimaryID', s(master.recipient || 'ASYCUDA').slice(0, 70), 'schemeID="C"')); L.push(C(2, 'RecipientParty'));
    L.push(C(1, 'MessageHeaderDocument', 'rsm'));
    // business header: the house number and the carrier's declaration (the forwarder issues the house)
    const fwd = master.forwarder || {};
    L.push(O(1, 'BusinessHeaderDocument', 'rsm'));
    L.push(T(2, 'ID', x.hawb));
    L.push(O(2, 'SignatoryCarrierAuthentication'));
    L.push(T(3, 'ActualDateTime', master.date ? `${s(master.date)}T00:00:00` : now));
    L.push(T(3, 'Signatory', s(fwd.name || master.sender).slice(0, 35)));
    if (fwd.city) { L.push(O(3, 'IssueAuthenticationLocation')); L.push(T(4, 'Name', up(fwd.city).slice(0, 70))); L.push(C(3, 'IssueAuthenticationLocation')); }
    L.push(C(2, 'SignatoryCarrierAuthentication'));
    L.push(C(1, 'BusinessHeaderDocument', 'rsm'));
    // master consignment: the airline's master air waybill this house travels under
    L.push(O(1, 'MasterConsignment', 'rsm'));
    if (num(master.totalKg) != null) L.push(T(2, 'IncludedTareGrossWeightMeasure', kg(master.totalKg), 'unitCode="KGM"'));
    if (num(master.totalPieces) != null) L.push(T(2, 'TotalPieceQuantity', Math.round(master.totalPieces)));
    L.push(O(2, 'TransportContractDocument')); L.push(T(3, 'ID', mawbFmt(master.mawb))); L.push(C(2, 'TransportContractDocument'));
    L.push(O(2, 'OriginLocation')); L.push(T(3, 'ID', airport(master.origin || master.loading) || x.origin)); L.push(C(2, 'OriginLocation'));
    L.push(O(2, 'FinalDestinationLocation')); L.push(T(3, 'ID', airport(master.destination || master.unloading) || x.dest)); L.push(C(2, 'FinalDestinationLocation'));
    // the house itself
    L.push(O(2, 'IncludedHouseConsignment'));
    L.push(T(3, 'NilCarriageValueIndicator', 'true'));
    if (x.value != null && x.value > 0) L.push(T(3, 'DeclaredValueForCustomsAmount', amt(x.value), `currencyID="${x.cur}"`));
    else L.push(T(3, 'NilCustomsValueIndicator', 'true'));
    L.push(T(3, 'NilInsuranceValueIndicator', 'true'));
    L.push(T(3, 'TotalChargePrepaidIndicator', x.collect ? 'false' : 'true'));
    L.push(T(3, 'WeightTotalChargeAmount', amt(x.freight), `currencyID="${x.freightCur}"`));
    L.push(T(3, 'TotalDisbursementPrepaidIndicator', x.collect ? 'false' : 'true'));
    L.push(T(3, 'IncludedTareGrossWeightMeasure', kg(x.kg), 'unitCode="KGM"'));
    L.push(T(3, 'TotalPieceQuantity', Math.round(x.pieces)));
    L.push(T(3, 'SummaryDescription', x.description));
    party(L, 3, 'ConsignorParty', x.shipper);
    party(L, 3, 'ConsigneeParty', x.consignee);
    if (fwd.name && fwd.city && /^[A-Z]{2}$/i.test(s(fwd.country))) party(L, 3, 'FreightForwarderParty', { name: s(fwd.name), city: up(fwd.city), country: up(fwd.country), phone: s(fwd.phone), email: s(fwd.email) });
    L.push(O(3, 'OriginLocation')); L.push(T(4, 'ID', x.origin)); L.push(C(3, 'OriginLocation'));
    L.push(O(3, 'FinalDestinationLocation')); L.push(T(4, 'ID', x.dest)); L.push(C(3, 'FinalDestinationLocation'));
    if (s(master.flight)) {
      L.push(O(3, 'SpecifiedLogisticsTransportMovement'));
      L.push(T(4, 'StageCode', 'Main-Carriage'));
      L.push(T(4, 'ModeCode', '4'));
      L.push(T(4, 'ID', up(master.flight).replace(/\s+/g, '').slice(0, 35)));
      if (s(master.carrier)) { L.push(O(4, 'UsedLogisticsTransportMeans')); L.push(T(5, 'Name', up(master.carrier).slice(0, 70))); L.push(C(4, 'UsedLogisticsTransportMeans')); }
      if (s(master.arrival)) { L.push(O(4, 'ArrivalEvent')); L.push(T(5, 'ScheduledOccurrenceDateTime', s(master.arrival).length === 10 ? `${s(master.arrival)}T00:00:00` : s(master.arrival))); L.push(O(5, 'OccurrenceArrivalLocation')); L.push(T(6, 'ID', x.dest)); L.push(C(5, 'OccurrenceArrivalLocation')); L.push(C(4, 'ArrivalEvent')); }
      if (s(master.date)) { L.push(O(4, 'DepartureEvent')); L.push(T(5, 'ScheduledOccurrenceDateTime', `${s(master.date)}T00:00:00`)); L.push(O(5, 'OccurrenceDepartureLocation')); L.push(T(6, 'ID', x.origin)); L.push(C(5, 'OccurrenceDepartureLocation')); L.push(C(4, 'DepartureEvent')); }
      L.push(C(3, 'SpecifiedLogisticsTransportMovement'));
    }
    // the consignee's taxpayer number (TIN) for Customs, as the OCI line: country / party CNE / identifier T
    if (x.consignee.tin) { L.push(O(3, 'IncludedCustomsNote')); L.push(T(4, 'ContentCode', 'T')); L.push(T(4, 'Content', x.consignee.tin.slice(0, 70))); L.push(T(4, 'SubjectCode', 'CNE')); L.push(T(4, 'CountryID', x.consignee.country)); L.push(C(3, 'IncludedCustomsNote')); }
    L.push(O(3, 'ApplicableOriginCurrencyExchange')); L.push(T(4, 'SourceCurrencyCode', x.cur)); L.push(C(3, 'ApplicableOriginCurrencyExchange'));
    // one item line: description, pieces, weight, chargeable weight (and the tariff code when Green Lane has one)
    L.push(O(3, 'IncludedHouseConsignmentItem'));
    L.push(T(4, 'SequenceNumeric', 1));
    if (x.hs.length >= 6) L.push(T(4, 'TypeCode', x.hs.slice(0, 11), 'listAgencyID="1"'));
    L.push(T(4, 'GrossWeightMeasure', kg(x.kg), 'unitCode="KGM"'));
    L.push(T(4, 'PieceQuantity', Math.round(x.pieces)));
    L.push(O(4, 'NatureIdentificationTransportCargo')); L.push(T(5, 'Identification', x.description)); L.push(C(4, 'NatureIdentificationTransportCargo'));
    if (/^[A-Z]{2}$/.test(x.originCountry)) { L.push(O(4, 'OriginCountry')); L.push(T(5, 'ID', x.originCountry)); L.push(C(4, 'OriginCountry')); }
    L.push(O(4, 'ApplicableFreightRateServiceCharge')); L.push(T(5, 'ChargeableWeightMeasure', kg(Math.max(x.chargeKg || 0, x.kg)), 'unitCode="KGM"')); L.push(C(4, 'ApplicableFreightRateServiceCharge'));
    L.push(C(3, 'IncludedHouseConsignmentItem'));
    L.push(C(2, 'IncludedHouseConsignment'));
    L.push(C(1, 'MasterConsignment', 'rsm'));
    L.push('</rsm:HouseWaybill>');
    return { ok: true, xml: L.join('\n') + '\n', hawb: x.hawb, warnings: r.warnings };
  }

  // every house of a batch: { files: [{ name, xml }], errors, warnings }. Nothing is built if any house has an error.
  function buildAll(houses, master, opts) {
    const p = problems(houses, master);
    if (p.errors.length) return { error: p.errors, warnings: p.warnings };
    const files = houses.map(h => { const b = build(h, master, opts); return { name: `XFZB-${b.hawb.replace(/[^A-Za-z0-9-]/g, '_')}.xml`, xml: b.xml, hawb: b.hawb }; });
    return { ok: true, files, count: files.length, warnings: p.warnings };
  }

  // ---- Customs' answer (XFNM). Plain text matching, so it runs the same in the page and on the server.
  function parseXFNM(xml) {
    const t = String(xml || '');
    const get = (tag, scope) => { const src = scope || t; const m = new RegExp(`<(?:\\w+:)?${tag}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`).exec(src); return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : ''; };
    const block = tag => { const m = new RegExp(`<(?:\\w+:)?${tag}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`).exec(t); return m ? m[1] : ''; };
    if (!/<(?:\w+:)?Response[\s>]/.test(t)) return { error: 'Not an XFNM response' };
    const bh = block('BusinessHeaderDocument'), rs = block('ResponseStatus');
    const status = get('StatusCode', bh);                  // Processed | Received | Rejected
    const condition = get('ConditionCode', rs);            // Acknowledgement | Error
    return {
      ok: true, document: get('ID', bh), status, condition,
      reasonCode: get('ReasonCode', rs), reason: get('Reason', rs), information: get('Information', rs), detail: get('ResponseDetail'),
      accepted: /^processed$/i.test(status) && !/^error$/i.test(condition),
      waiting: /^received$/i.test(status),                 // held until the master air waybill or flight manifest arrives
      rejected: /^rejected$/i.test(status) || /^error$/i.test(condition),
    };
  }

  const api = { build, buildAll, problems, check, parseXFNM, airport, mawbCheck, NS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Xfzb = api;
})(typeof window !== 'undefined' ? window : this);
