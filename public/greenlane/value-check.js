// Green Lane value sense-check: does a package's declared value make sense for what it is and what it weighs?
// Used at Miami receiving (the page and the server) and when a package becomes a house waybill.
// It never blocks: it says "check" or "no value", and a person decides. Floors are deliberately low (a cheap
// version of the thing), so a flag means "this is unusually low", not "this is wrong".
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ValueCheck = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // the lowest believable price in US$ for one of these, new or used
  const FLOORS = [
    [/\b(laptop|notebook computer|macbook|chromebook)\b/i, 120, 'a laptop'],
    [/\b(iphone|smartphone|cell ?phone|mobile phone|galaxy s\d+|pixel \d+)\b/i, 60, 'a phone'],
    [/\b(ipad|tablet)\b/i, 50, 'a tablet'],
    [/\b(tv|television|smart tv)\b/i, 80, 'a television'],
    [/\b(playstation|ps5|ps4|xbox|nintendo switch|game console)\b/i, 120, 'a games console'],
    [/\b(drone)\b/i, 60, 'a drone'],
    [/\b(smart ?watch|apple watch)\b/i, 30, 'a smartwatch'],
    [/\b(camera|dslr|gopro)\b/i, 50, 'a camera'],
    [/\b(printer)\b/i, 35, 'a printer'],
    [/\b(monitor)\b/i, 50, 'a monitor'],
    [/\b(generator)\b/i, 150, 'a generator'],
    [/\b(tyres?|tires?)\b/i, 30, 'a tyre'],
    [/\b(rims?|wheels?)\b/i, 30, 'a wheel'],
    [/\b(outboard|engine|motor)\b/i, 100, 'an engine or motor'],
    [/\b(air ?condition|ac unit)\w*/i, 120, 'an air conditioner'],
    [/\b(refrigerator|fridge|washer|washing machine|dryer)\b/i, 150, 'a large appliance'],
  ];
  const num = v => { const x = Number(v); return Number.isFinite(x) ? x : null; };
  // lines: [{ desc, qty, value }] (value = the line total); kg: gross weight; total: the declared value if there are no lines
  function check({ lines = [], total = null, kg = null, currency = 'USD' } = {}) {
    const notes = [];
    const L = (lines || []).filter(l => l && (l.desc || l.value != null));
    const sum = L.length ? L.reduce((s, l) => s + (num(l.value) || 0), 0) : num(total);
    if (sum == null || (!L.length && total == null)) return { level: 'none', value: null, notes: ['No value declared yet'] };
    if (sum <= 0) return { level: 'check', value: sum, notes: ['The declared value is zero'] };
    for (const l of L) {
      const d = String(l.desc || ''); const v = num(l.value); if (v == null) { notes.push(`No value for "${d.slice(0, 40)}"`); continue; }
      for (const [re, floor, what] of FLOORS) if (re.test(d)) { const q = Math.max(1, num(l.qty) || 1);
        if (v < floor * q) notes.push(`"${d.slice(0, 40)}" at ${currency} ${v.toFixed(2)} is low for ${q > 1 ? q + ' × ' : ''}${what} (usually ${currency} ${floor * q}+)`); break; }
    }
    // heavy and cheap: under US$1 a kg for anything over 5 kg is unusual for bought goods
    const k = num(kg); if (k && k > 5 && sum / k < 1) notes.push(`${currency} ${sum.toFixed(2)} for ${k} kg is under ${currency} 1 a kg`);
    return { level: notes.length ? 'check' : 'ok', value: Math.round(sum * 100) / 100, notes };
  }
  return { check, FLOORS };
});
