// Merges the pending finds from local AVA that are already waiting in Agent drafts: the ones that share a topic become
// one fuller draft, and the drafts folded in are marked so they leave the pending list but still stop the same find
// being sent again. Works on whole drafts: a draft is either folded in completely or left alone.
const { consolidate } = require('./brain-consolidate.js');
const CHUNK = 30;                                     // drafts the model is asked about at a time

const quoteOf = (items) => items.map((i) => i.quote).filter(Boolean).join(' ');
function unitOf(d) {
  const p = d.payload || {};
  const items = Array.isArray(p.items) && p.items.length ? p.items : [{ fact: p.fact, quote: p.quote, source: (p.sources || [])[0], title: p.article_title }];
  return { category: p.category, subject: d.subject, fact: p.fact, quote: quoteOf(items), url: (p.sources || [])[0], title: p.article_title, draft: d, items };
}

async function loadPending(db) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('agent_drafts').select('*').eq('agent', 'local_ava').eq('status', 'pending').eq('kind', 'finding').order('created_at', { ascending: true }).range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out.filter((d) => d.payload && d.payload.type === 'news_fact' && !d.payload.merged_into && d.payload.category && d.payload.fact);
}

async function mergePending({ db, ask, check, now }) {
  const nowMs = now == null ? Date.now() : now, nowIso = new Date(nowMs).toISOString();
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const units = (await loadPending(db)).map(unitOf);
  const summary = { pending_before: units.length, merged_drafts: 0, folded_in: 0, errors: [] };
  const byCat = new Map();
  units.forEach((u) => { if (!byCat.has(u.category)) byCat.set(u.category, []); byCat.get(u.category).push(u); });
  for (const [category, list] of byCat) {
    for (let i = 0; i < list.length; i += CHUNK) {
      const chunk = list.slice(i, i + CHUNK);
      if (chunk.length < 2) continue;
      // with no usable model answer, folding a whole category together would mix unrelated topics: leave these drafts alone
      let usable = true;
      const guarded = async (sys, user) => {
        const r = await ask(sys, user);
        try { JSON.parse(String(r).slice(String(r).indexOf('{'), String(r).lastIndexOf('}') + 1)); } catch (e) { usable = false; }
        return r;
      };
      let groups;
      try { groups = await consolidate(chunk, guarded, check); } catch (e) { summary.errors.push(category + ': ' + e.message); continue; }
      if (!usable) { summary.errors.push(category + ': the model gave no usable answer, left as they are'); continue; }
      for (const g of groups) {
        if (g.items.length < 2) continue;                     // a draft with no partner stays as it is
        const items = g.items.flatMap((u) => u.items);
        const sources = [...new Set(items.map((x) => x.source).filter(Boolean))];
        const payload = { type: 'news_fact', origin: 'local_ava', category, fact: g.paragraph, subject: g.topic, quote: '', sources, article_title: `${items.length} finds on one topic`,
          one_source: sources.length < 2, found_at: nowIso, model: (g.items[0].draft.payload || {}).model || '', items };
        let placed = null;
        for (let n = 1; n <= 6 && !placed; n++) {
          const subject = `${g.topic} \u00b7 ${day}${n > 1 ? ' (' + n + ')' : ''}`;
          const { data, error } = await db.from('agent_drafts').upsert({ agent: 'local_ava', kind: 'finding', subject, payload, status: 'pending' }, { onConflict: 'agent,subject', ignoreDuplicates: true }).select('id');
          if (error) { summary.errors.push(g.topic + ': ' + error.message); break; }
          if (data && data.length) placed = subject;
        }
        if (!placed) continue;
        for (const u of g.items) {                              // fold the old drafts in: out of the pending list, but kept as records
          const { error } = await db.from('agent_drafts').update({ status: 'rejected', reviewed_at: nowIso, payload: Object.assign({}, u.draft.payload, { merged_into: placed }) }).eq('id', u.draft.id);
          if (error) summary.errors.push(u.subject + ': ' + error.message);
        }
        summary.merged_drafts++; summary.folded_in += g.items.length;
      }
    }
  }
  summary.pending_after = summary.pending_before - summary.folded_in + summary.merged_drafts;
  return summary;
}

module.exports = { mergePending, loadPending, unitOf };
