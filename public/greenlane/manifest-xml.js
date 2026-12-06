// Green Lane: import an ASYCUDA World manifest XML and turn its house BOLs into batch entries.
// Handles the two SVG formats published by Customs:
//   Awmds   — full-cargo manifest (General_segment + Bol_segment[])
//   Awbolds — degroupage / consolidated (Master_bol + house Bol_segment[])
// Each Bol_segment becomes one Green Lane "house" (one entry), with the same keys manifest-merge.js produces,
// so the batch flow consumes it identically. Shared by the page (window.ManifestXml) and the tests (require).
// No network, no storage. Depends on OpenEntry.parseXml (window.OpenEntry in the page, ../public/greenlane/open-entry in node).
(function (root) {
  const OE = (root && root.OpenEntry) || (typeof require !== 'undefined' ? require('./open-entry') : null);
  const parseXml = OE && OE.parseXml;

  const kids = (n, t) => (n ? n.kids.filter(k => k.tag === t) : []);
  const first = (n, t) => kids(n, t)[0] || null;
  const txt = (n, ...path) => { let x = n; for (const t of path) { x = first(x, t); if (!x) return ''; } return (x.text || '').trim(); };
  const num = v => { if (v === null || v === undefined || v === '') return null; const x = Number(String(v).replace(/[^\d.\-]/g, '')); return isFinite(x) ? x : null; };
  const up = v => (v || '').trim().toUpperCase();

  function detect(xmlText) {
    const r = parseXml(xmlText); if (!r) return null;
    const tag = String(r.tag || '').toLowerCase();
    if (tag === 'awmds') return 'full';
    if (tag === 'awbolds') return 'degroupage';
    return null;
  }

  // one Bol_segment -> a Green Lane house (same shape manifest-merge.toHouse returns)
  function toHouse(b, hdr) {
    const id = first(b, 'Bol_id');
    const tr = first(b, 'Traders_segment'), cons = first(tr, 'Consignee'), notify = first(tr, 'Notify'), exp = first(tr, 'Exporter');
    const goods = first(b, 'Goods_segment'), val = first(b, 'Value_segment'), fr = first(val, 'Freight_segment');
    let consignee = txt(cons, 'Consignee_name');
    const unsure = [];
    if (!consignee) { consignee = txt(notify, 'Notify_name'); if (!consignee) unsure.push('consignee'); }   // a master/own BOL may carry no consignee name
    const vehNode = first(b, 'Vehicles_segment');
    const nature = txt(id, 'Bol_nature');   // 22 export, 23 import, 24 transit, 28 transhipment
    const h = {
      line_number: num(txt(id, 'Line_number')),
      bol_reference: txt(id, 'Bol_reference'),
      // degroupage carries the master ref in the header; a consolidated house in a full manifest carries its own
      master_bol: hdr.master_ref || txt(id, 'Master_bol_ref_number') || undefined,
      bol_nature: nature || undefined,
      consignee,
      consignee_code: txt(cons, 'Consignee_code') || undefined,
      account: undefined,
      packages: num(txt(goods, 'Number_of_packages')),
      package_code: txt(goods, 'Package_type_code') || undefined,
      gross_kg: num(txt(goods, 'Gross_mass')),
      freight: num(txt(fr, 'Freight_value')),
      freight_currency: up(txt(fr, 'Freight_currency')) || undefined,
      freight_terms: txt(fr, 'PC_indicator') || undefined,
      description: txt(goods, 'Goods_description') || txt(first(b, 'ctn_segment'), 'Ctn_goods_description'),
      marks: txt(goods, 'Shipping_marks') || undefined,
      // place of loading (box 18 / UN-LOCODE): the rest of Green Lane reads departure_code; keep departure too for the merge shape
      departure: txt(first(b, 'Load_unload_place'), 'Place_of_loading_code') || hdr.departure || undefined,
      departure_code: txt(first(b, 'Load_unload_place'), 'Place_of_loading_code') || hdr.departure || undefined,
      location_code: txt(first(b, 'Location'), 'Location_code') || undefined,
      exporter: txt(exp, 'Exporter_name') || undefined,
      kind: hdr.kind,
      manifest_ref: hdr.manifest_ref || undefined,
      voyage_or_flight: hdr.voyage_or_flight || undefined,
      office: hdr.office || undefined,
      _unsure: unsure,
      _pages: [],
    };
    if (vehNode) h.vehicle = {
      chassis: txt(vehNode, 'Chassis_number') || undefined,
      engine: txt(vehNode, 'Engine_number') || undefined,
      cc: num(txt(vehNode, 'Engine_capacity')),
      odometer: num(txt(vehNode, 'Odometer_reading')),
      make: txt(vehNode, 'Make_code') || undefined,
      model: txt(vehNode, 'Make_name') || undefined,
      year: num(txt(vehNode, 'Manufacturing_year')),
      color: txt(vehNode, 'Color') || undefined,
      condition: up(txt(vehNode, 'Condition')) || undefined,
    };
    return h;
  }

  // ASYCUDA mode of transport -> Green Lane transport kind (1 sea, 4 air are the common SVG codes)
  const kindFromMode = m => (m === '4' || m === '40' ? 'awb' : 'bl');

  // known ASYCUDA roots we don't import, with a message that says what to send instead
  const UNSUPPORTED = {
    awamend: 'This is a manifest amendment (Awamend) — changes to a registered manifest, not a manifest itself. Import the Awmds (full cargo) or Awbolds (degroupage) file, or a photo of the ASYCUDA waybill.',
    awmcds: 'This is a co-loader consolidation manifest (Awmcds), not a cargo manifest or degroupage. Import the Awmds (full cargo) or Awbolds (degroupage) file instead.',
  };

  function parse(xmlText) {
    const r0 = parseXml(xmlText);
    const root = r0 ? String(r0.tag || '').toLowerCase() : '';
    if (UNSUPPORTED[root]) return { error: UNSUPPORTED[root], root };
    const kind = detect(xmlText);
    if (!kind) return { error: 'This file is not an ASYCUDA manifest (expected an Awmds full-cargo or Awbolds degroupage file).' };
    // a file cut off part-way (an interrupted download, a half-copied attachment) would import only the waybills before the cut,
    // and nobody would know — refuse it. Checked on the text: the root must be closed and every Bol_segment must close.
    const body = String(xmlText || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
    const opens = (body.match(/<Bol_segment[\s>]/g) || []).length, closes = (body.match(/<\/Bol_segment\s*>/g) || []).length;
    if (!new RegExp('</' + r0.tag + '\\s*>\\s*$').test(body) || opens !== closes)
      return { error: 'This manifest file looks cut off — it ends before the file is complete, so some waybills could be missing. Download or export it again and import the new file.', incomplete: true, root: r0.tag };
    const r = parseXml(xmlText);
    let hdr;
    if (kind === 'full') {
      const gen = first(r, 'General_segment'), gid = first(gen, 'General_segment_id'), ti = first(gen, 'Transport_information');
      const voyage = txt(gid, 'Voyage_number');
      hdr = {
        office: txt(gid, 'Customs_office_code'),
        voyage_or_flight: voyage, manifest_ref: voyage,
        date: txt(gid, 'Date_of_arrival') || txt(gid, 'Date_of_departure'),
        carrier: up(txt(ti, 'Identity_of_transporter')),
        nationality: up(txt(ti, 'Nationality_of_transporter_code')),
        departure: txt(first(gen, 'Load_unload_place'), 'Place_of_departure_code'),
        kind: kindFromMode(txt(ti, 'Mode_of_transport_code')),
      };
    } else {
      const mb = first(r, 'Master_bol');
      const voyage = txt(mb, 'Voyage_number');
      hdr = {
        office: txt(mb, 'Customs_office_code'),
        voyage_or_flight: voyage, manifest_ref: voyage,
        date: txt(mb, 'Date_of_departure'),
        master_ref: txt(mb, 'Reference_number') || undefined,
        carrier: '', nationality: '',
        kind: 'bl',
      };
    }
    const houses = kids(r, 'Bol_segment').map(b => toHouse(b, hdr)).filter(h => h.bol_reference);
    const notes = [];
    if (!houses.length) notes.push('No house waybills (Bol_segment) were found in this manifest.');
    const noConsignee = houses.filter(h => !h.consignee).length;
    if (noConsignee) notes.push(`${noConsignee} waybill${noConsignee === 1 ? '' : 's'} had no consignee name — fill it before lodging.`);
    // Green Lane makes import entries (Bol_nature 23); flag any export/transit/transhipment BOL rather than silently treat it as an import
    const NATURE = { '22': 'export', '24': 'transit', '28': 'transhipment' };
    const notImport = houses.filter(h => h.bol_nature && h.bol_nature !== '23');
    if (notImport.length) notes.push(`${notImport.length} waybill${notImport.length === 1 ? '' : 's'} not marked as an import (${[...new Set(notImport.map(h => NATURE[h.bol_nature] || `nature ${h.bol_nature}`))].join(', ')}) — check before making an entry.`);
    return {
      ok: true,
      kind,                       // 'full' | 'degroupage'
      header: {
        office: hdr.office || undefined,
        voyage_or_flight: hdr.voyage_or_flight || undefined,
        manifest_ref: hdr.manifest_ref || undefined,
        date: hdr.date || undefined,
        carrier: hdr.carrier || undefined,
        nationality: hdr.nationality || undefined,
        master_ref: hdr.master_ref || undefined,
      },
      houses,
      notes,
    };
  }

  const api = { detect, parse };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ManifestXml = api;
})(typeof window !== 'undefined' ? window : this);
