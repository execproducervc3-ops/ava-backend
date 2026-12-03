// Green Lane: putting a manifest back together after its pages were read one by one.
// Shared by the page (window.ManifestMerge) and the tests (require). No network, no storage.
//
// Each page's reading looks like:
//   { header: { manifest_ref, voyage_or_flight, office, departure },
//     totals: { waybills, packages, gross_kg } | null,      // only where the page prints them
//     rows: [{ n, b, m, c, cc, p, pc, kg, f, fc, d, from, loc, u: ['field', ...] }],
//     first_continues: bool, last_continues: bool }         // a row cut by the page break
// Row keys: n line number, b waybill, m master waybill, c consignee, cc consignee code (TIN), p packages,
// pc package code, kg gross kg, f freight, fc freight currency, d goods, from place of loading, loc location code,
// u fields the reader wasn't sure of.
(function (root) {
  const num = v => { if (v === null || v === undefined || v === '') return null; const x = Number(String(v).replace(/[^\d.\-]/g, '')); return isFinite(x) ? x : null; };
  const str = v => (v === null || v === undefined) ? '' : String(v).trim();
  const key = b => str(b).toUpperCase().replace(/[\s\-\/.]/g, '');
  const LABEL = { b: 'waybill number', m: 'master waybill', c: 'consignee', cc: 'consignee code', p: 'packages', pc: 'package type', kg: 'weight', f: 'freight', fc: 'freight currency', d: 'goods', from: 'place of loading', loc: 'location' };

  function toHouse(r, header) {
    return {
      line_number: num(r.n), bol_reference: str(r.b), master_bol: str(r.m) || undefined, consignee: str(r.c), consignee_code: str(r.cc) || undefined, account: str(r.acct) || undefined,
      packages: num(r.p), package_code: str(r.pc), gross_kg: num(r.kg), freight: num(r.f), freight_currency: str(r.fc).toUpperCase() || undefined,
      description: str(r.d), departure: str(r.from) || header.departure || undefined, location_code: str(r.loc) || undefined,
      manifest_ref: header.manifest_ref || undefined, voyage_or_flight: header.voyage_or_flight || undefined, office: header.office || undefined,
      _unsure: [...new Set((r.u || []).map(String))], _pages: [r._page],
    };
  }
  // a row split by a page break: the part on the next page fills what the first part left blank
  function join(a, b) {
    const out = { ...a };
    for (const k of Object.keys(b)) {
      if (k === 'd') out.d = [str(a.d), str(b.d)].filter(Boolean).join(' ');
      else if (k === 'u') out.u = [...(a.u || []), ...(b.u || [])];
      else if ((out[k] === undefined || out[k] === null || out[k] === '') && b[k] !== undefined) out[k] = b[k];
    }
    return out;
  }

  function merge(pages) {
    const header = {}, notes = [];
    let totals = null;
    for (const pg of pages) {
      for (const k of ['manifest_ref', 'voyage_or_flight', 'office', 'departure']) if (!header[k] && pg && pg.header && str(pg.header[k])) header[k] = str(pg.header[k]);
      // the grand total is usually on the last page; a page total ("carried forward") is smaller, so keep the largest
      const t = pg && pg.totals; if (t && (num(t.waybills) || num(t.packages) || num(t.gross_kg))) {
        totals = totals || {}; for (const k of ['waybills', 'packages', 'gross_kg']) { const v = num(t[k]); if (v !== null && (totals[k] == null || v > totals[k])) totals[k] = v; }
      }
    }
    // 1. rows in page order, joining a row the page break cut in two
    const rows = [];
    pages.forEach((pg, i) => {
      const list = ((pg && pg.rows) || []).map(r => ({ ...r, _page: i + 1 }));
      if (!list.length) return;
      const prev = pages[i - 1];
      if (rows.length && pg.first_continues && prev && prev.last_continues) { rows[rows.length - 1] = join(rows[rows.length - 1], list.shift()); }
      rows.push(...list);
    });
    // 2. one house per waybill; the same waybill twice (a repeated page, an overlapping photo) is kept once
    const houses = [], seen = new Map();
    for (const r of rows) {
      const h = toHouse(r, header), k = key(h.bol_reference);
      if (k && seen.has(k)) {
        const o = seen.get(k); o._pages = [...new Set([...o._pages, ...h._pages])];
        const differ = ['packages', 'gross_kg', 'freight'].filter(f => o[f] != null && h[f] != null && Math.abs(o[f] - h[f]) > 0.005);
        const sameLine = o.line_number != null && h.line_number != null && o.line_number === h.line_number;
        if (differ.length) o._doubt = (o._doubt ? o._doubt + '; ' : '') + `appears twice (pages ${o._pages.join(', ')}) with different ${differ.map(f => ({ packages: 'packages', gross_kg: 'weight', freight: 'freight' })[f]).join(' and ')}`;
        else if (!sameLine && o.line_number != null && h.line_number != null) o._doubt = (o._doubt ? o._doubt + '; ' : '') + `appears twice, on lines ${o.line_number} and ${h.line_number}`;
        for (const f of Object.keys(h)) if ((o[f] === undefined || o[f] === null || o[f] === '') && h[f] !== undefined) o[f] = h[f];
        continue;
      }
      if (k) seen.set(k, h);
      houses.push(h);
    }
    // 3. what the broker should look at before making entries
    for (const h of houses) {
      const why = h._doubt ? [h._doubt] : [];
      if (!h.bol_reference) why.push('no waybill number read');
      else if (key(h.bol_reference).length < 4) why.push(`waybill number "${h.bol_reference}" looks too short`);
      if (!h.consignee && !h.consignee_code) why.push('no consignee read');
      const uns = h._unsure.filter(f => LABEL[f]).map(f => LABEL[f]);
      if (uns.length) why.push(`not sure of the ${uns.join(', ')}`);
      if (why.length) h.doubt = why.join('; ');
      delete h._doubt; delete h._unsure;
      h.pages = h._pages; delete h._pages;
    }
    // line numbers that jump (…, 7, 9, …) point at a row the reading missed
    const ln = houses.map(h => h.line_number).filter(x => Number.isInteger(x)).sort((a, b) => a - b);
    const missing = []; for (let i = 1; i < ln.length; i++) for (let x = ln[i - 1] + 1; x < ln[i] && missing.length < 20; x++) missing.push(x);
    if (missing.length) notes.push(`Manifest line${missing.length > 1 ? 's' : ''} ${missing.join(', ')} not read: check ${missing.length > 1 ? 'those rows' : 'that row'} on the manifest and add ${missing.length > 1 ? 'them' : 'it'} if needed`);
    // 4. against the totals the manifest prints
    const sum = f => Math.round(houses.reduce((s, h) => s + (h[f] || 0), 0) * 100) / 100;
    const check = { waybills: houses.length, packages: sum('packages'), gross_kg: sum('gross_kg') };
    let agrees = null;
    if (totals) {
      agrees = true;
      if (totals.waybills != null && totals.waybills !== check.waybills) { agrees = false; notes.push(`Read ${check.waybills} waybill${check.waybills === 1 ? '' : 's'}; the manifest's total says ${totals.waybills}`); }
      if (totals.packages != null && Math.abs(totals.packages - check.packages) > 0.5) { agrees = false; notes.push(`Packages add up to ${check.packages}; the manifest's total says ${totals.packages}`); }
      if (totals.gross_kg != null && Math.abs(totals.gross_kg - check.gross_kg) > Math.max(1, totals.gross_kg * 0.005)) { agrees = false; notes.push(`Weights add up to ${check.gross_kg} kg; the manifest's total says ${totals.gross_kg} kg`); }
    }
    return { header, houses, totals, read: check, agrees, notes, doubtful: houses.filter(h => h.doubt).length };
  }

  const api = { merge, key };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ManifestMerge = api;
})(typeof window !== 'undefined' ? window : this);
