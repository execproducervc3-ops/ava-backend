// Compares Green Lane's tariff (the published PDF, greenlane-data/svg-tariff-hs2022.json) with Customs' online
// Integrated Tariff Search (customs.gov.vc/integrated-tariff-search), read for all 1,227 headings on 2 Dec 2026.
// 1,193 headings matched line for line; search-differing.txt holds the search's rows for the 34 that didn't
// (heading=line suffix:duty:excise:csc:vat,...). Run: node tools/tariff-check/compare.js
const fs = require('fs'), path = require('path');
const T = JSON.parse(fs.readFileSync(path.join(__dirname, '../../netlify/functions/greenlane-data/svg-tariff-hs2022.json'), 'utf8')).lines;
const n = (x) => x === '' || x == null ? null : Number(x);
const out = { rate: [], onlySearch: [], onlyPdf: [] };
for (const row of fs.readFileSync(path.join(__dirname, 'search-differing.txt'), 'utf8').trim().split('\n')) {
  const [h, rest] = row.split('='); const S = {};
  for (const r of (rest ? rest.split(',') : [])) { const [suf, duty, exc, csc, vat] = r.split(':'); S[h + suf] = { duty: n(duty), excise: n(exc), csc: n(csc), vat: n(vat) }; }
  const P = Object.fromEntries(Object.entries(T).filter(([c]) => c.startsWith(h)).map(([c, l]) => [c, { duty: n(l.import_duty), excise: n(l.excise), csc: n(l.csc), vat: n(l.vat), desc: l.desc }]));
  for (const [c, s] of Object.entries(S)) {
    const p = P[c]; if (!p) { out.onlySearch.push({ code: c, ...s }); continue; }
    const diffs = ['duty', 'excise', 'csc', 'vat'].filter(k => s[k] !== p[k]);
    if (diffs.length) out.rate.push({ code: c, desc: (p.desc || '').slice(0, 60), search: s, pdf: { duty: p.duty, excise: p.excise, csc: p.csc, vat: p.vat }, diffs });
  }
  if (Object.keys(S).length > 2) for (const c of Object.keys(P)) if (!S[c]) out.onlyPdf.push({ code: c, desc: (P[c].desc || '').slice(0, 60) });
}
fs.writeFileSync(path.join(__dirname, 'differences.json'), JSON.stringify(out, null, 1));
console.log(`rates differ: ${out.rate.length}; lines only in the search: ${out.onlySearch.length}; lines only in the PDF (headings the search listed fully): ${out.onlyPdf.length}`);
for (const r of out.rate) console.log(`RATE ${r.code} ${r.desc} | ${r.diffs.map(k => `${k}: PDF ${r.pdf[k]} → search ${r.search[k]}`).join('; ')}`);
for (const r of out.onlySearch) console.log(`NEW  ${r.code} duty ${r.duty} excise ${r.excise} vat ${r.vat}`);
for (const r of out.onlyPdf) console.log(`GONE ${r.code} ${r.desc}`);
