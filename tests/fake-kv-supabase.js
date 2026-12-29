// A stand-in for the Supabase client, just enough for the dialect_kv table: select / eq / like / upsert / delete.
module.exports = function fakeSupabase(rows = new Map(), opts = {}) {
  const table = () => {
    let mode = 'select', col = 'value', eqKey = null, likePat = null, payload = null;
    const run = async () => {
      if (opts.fail) return { data: null, error: { message: opts.fail } };
      if (mode === 'upsert') { rows.set(payload.key, JSON.parse(JSON.stringify(payload.value))); return { data: null, error: null }; }
      if (mode === 'delete') { rows.delete(eqKey); return { data: null, error: null }; }
      if (likePat !== null) {
        const prefix = likePat.replace(/%$/, '').replace(/\\(.)/g, '$1');
        return { data: [...rows.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })), error: null };
      }
      return { data: rows.has(eqKey) ? [{ [col]: col === 'key' ? eqKey : JSON.parse(JSON.stringify(rows.get(eqKey))) }] : [], error: null };
    };
    const q = {
      select(c) { mode = 'select'; col = c; return q; }, eq(c, v) { eqKey = v; return q; }, like(c, p) { likePat = p; return q; },
      upsert(row) { mode = 'upsert'; payload = row; return q; }, delete() { mode = 'delete'; return q; },
      async maybeSingle() { const r = await run(); return r.error ? r : { data: r.data[0] || null, error: null }; },
      then(res, rej) { return run().then(res, rej); },
    };
    return q;
  };
  return { from: name => { if (name !== 'dialect_kv') throw new Error('unexpected table ' + name); return table(); }, _rows: rows };
};
