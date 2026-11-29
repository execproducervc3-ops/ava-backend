// In stock / out of stock, kept apart from review. An out-of-stock item keeps its price and
// approval but carries the tag "out" (plus who switched it off and since when), and every public
// read (AVA's price search, the business page, the brain snapshot) leaves it out. Switching it
// back on just removes those tags, so it is live again with no new review.
//   out-by:site      a website import saw "out of stock" on the shop's site (the import switches it back)
//   out-by:list      the retailer's list marked it OUT
//   out-by:telegram  the retailer messaged "out: ..."
//   out-by:admin     switched off in the admin
const svgToday = () => new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);

const isOut = o => Array.isArray(o && o.tags) && o.tags.includes('out');
const outBy = o => ((o && o.tags || []).find(t => t.startsWith('out-by:')) || '').slice(7) || null;
const outSince = o => ((o && o.tags || []).find(t => t.startsWith('out-since:')) || '').slice(10) || null;

// The tags with the stock state set: out (by whom) or back in stock. Keeps the original date when already out.
function switchTags(tags, out, by) {
  const old = tags || [];
  const since = old.includes('out') ? (old.find(t => t.startsWith('out-since:')) || '').slice(10) : '';
  const rest = old.filter(t => t !== 'out' && !t.startsWith('out-by:') && !t.startsWith('out-since:'));
  return out ? [...rest, 'out', `out-by:${by || 'admin'}`, `out-since:${since || svgToday()}`] : rest;
}

// Switch whole rows (selected with '*') in one upsert. Returns how many changed.
async function switchRows(supabase, rows, out, by) {
  const changed = rows.filter(r => isOut(r) !== !!out).map(r => ({ ...r, tags: switchTags(r.tags, out, by) }));
  for (let i = 0; i < changed.length; i += 400) {
    const { error } = await supabase.from('retail_offers').upsert(changed.slice(i, i + 400), { onConflict: 'listing_id,canonical_product_id' });
    if (error) throw error;
  }
  return changed.length;
}

// Every item a business has that could be switched (not rejected), paged past the 1000-row cap.
async function listingItems(supabase, listingId) {
  const all = [];
  for (let from = 0; from < 60000; from += 1000) {
    const { data, error } = await supabase.from('retail_offers').select('*')
      .eq('listing_id', listingId).neq('review_status', 'rejected').order('item_name').range(from, from + 999);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return all;
}

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim();
const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Items whose name matches what someone typed: the exact name first, otherwise every typed word
// starting a word of the name ("sunset 750" finds "Sunset Very Strong Rum 750ml").
function matchItems(items, query) {
  const q = norm(query);
  if (!q) return [];
  const exact = items.filter(i => norm(i.item_name) === q);
  if (exact.length) return exact;
  const words = q.split(' ').filter(Boolean);
  return items.filter(i => { const n = ' ' + norm(i.item_name); return words.every(w => new RegExp(`\\s${esc(w)}`).test(n)); });
}

// Switch items by name for one business. Each name switches at most `max` items; a name matching
// more than that is reported back so the sender can be more specific.
async function switchByNames(supabase, listingId, names, out, by, max = 5) {
  const items = await listingItems(supabase, listingId);
  const res = { switched: [], already: [], notFound: [], tooMany: [] };
  const pick = new Map();
  for (const name of names) {
    const m = matchItems(items, name);
    if (!m.length) { res.notFound.push(name); continue; }
    if (m.length > max) { res.tooMany.push({ name, count: m.length, sample: m.slice(0, 4).map(i => i.item_name) }); continue; }
    for (const i of m) {
      if (isOut(i) === !!out) res.already.push(i.item_name); else pick.set(i.id, i);
    }
  }
  await switchRows(supabase, [...pick.values()], out, by);
  res.switched = [...pick.values()].map(i => i.item_name);
  res.already = [...new Set(res.already)];
  return res;
}

module.exports = { isOut, outBy, outSince, switchTags, switchRows, listingItems, matchItems, switchByNames, svgToday };
