// Finds (or creates) canonical products for a batch of item names, case-insensitively,
// looking up ONLY the names in the batch. The older "load every canonical product" approach
// silently stopped at Supabase's 1000-row cap, which breaks once a full supermarket catalogue
// (thousands of products) is imported: names past the cap looked "new" and got duplicated.

function quote(name) {
  // PostgREST or-filter value: double-quoted, with ilike wildcards and quotes escaped.
  return '"' + name.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '\\%').replace(/_/g, '\\_') + '"';
}

// items: [{ name, unit }]. Returns Map(lowercased name -> canonical id).
async function resolveCanonical(supabase, items) {
  const byKey = new Map();
  for (const it of items) {
    const key = String(it.name || '').trim().toLowerCase();
    if (key && !byKey.has(key)) byKey.set(key, it);
  }
  const map = new Map();
  const keys = [...byKey.keys()];
  for (let i = 0; i < keys.length; i += 40) {
    const chunk = keys.slice(i, i + 40);
    const { data, error } = await supabase.from('canonical_products').select('id, name')
      .or(chunk.map(k => `name.ilike.${quote(byKey.get(k).name.trim())}`).join(','));
    if (error) throw error;
    for (const p of data || []) {
      const k = p.name.toLowerCase();
      if (byKey.has(k) && !map.has(k)) map.set(k, p.id);
    }
  }
  const missing = keys.filter(k => !map.has(k));
  for (let i = 0; i < missing.length; i += 200) {
    const rows = missing.slice(i, i + 200).map(k => ({ name: byKey.get(k).name.trim(), standard_unit: byKey.get(k).unit || 'each' }));
    const { data, error } = await supabase.from('canonical_products').insert(rows).select('id, name');
    if (error) throw error;
    for (const p of data || []) map.set(p.name.toLowerCase(), p.id);
  }
  return map;
}

module.exports = { resolveCanonical };
