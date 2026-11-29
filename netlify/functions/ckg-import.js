// C.K. Greaves stock import: reads the public department pages on ckgreaves.com and saves
// each product as a HELD retail offer (review_status 'pending_review') on the C.K. Greaves
// listing. Nothing goes public until approved on the admin page, one department at a time.
// Every imported offer is tagged so AVA can say the price came from the store's website.
// The scheduled runner is ckg-import-run.js; the admin actions are in admin-ckg.js.
const { resolveCanonical } = require('./canonical');
const { switchTags } = require('./stock-switch');

const SITE = 'https://www.ckgreaves.com';
// agent_drafts only accepts its existing agent names (a database check), so the cursor rides on 'gap_research'.
const AGENT = 'gap_research', CURSOR = '__ckg_cursor__';
const SOURCE_TAG = 'import:ckgreaves.com';
const UA = 'AVA-askvincy/1.0 (+https://askvincy.com; price listing import, a few pages a minute)';

const decode = s => String(s || '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#8217;|&rsquo;/g, "'").replace(/&#8211;|&ndash;/g, '-')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();

// Department links, from the site's menu: [{ slug: '170-baking', name: 'Baking' }]
function parseDepartments(html) {
  const out = new Map();
  const re = /href="https:\/\/www\.ckgreaves\.com\/departments\/(\d+-[a-z0-9-]+)\/"[^>]*>([^<]+)</gi;
  let m;
  while ((m = re.exec(html))) if (!out.has(m[1])) out.set(m[1], decode(m[2]));
  return [...out].map(([slug, name]) => ({ slug, name }));
}

// Highest page number linked from a department page (1 when there's no pagination).
function lastPage(html, slug) {
  let max = 1;
  const re = new RegExp(`/departments/${slug}/page/(\\d+)/`, 'g');
  let m;
  while ((m = re.exec(html))) max = Math.max(max, +m[1]);
  return max;
}

// Product cards: each carries data-id, data-url, data-plu (barcode) and data-price; the full
// name is the image's alt text (the visible title is cut short with "...").
function parseProducts(html) {
  const items = [];
  const re = /<div\b[^>]*\bclass="[^"]*\bproduct-card\b[^"]*"[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const attr = k => { const a = tag.match(new RegExp(`\\b${k}="([^"]*)"`)); return a ? a[1] : null; };
    const id = attr('data-id'), url = attr('data-url'), price = attr('data-price');
    if (!id || !url || price == null) continue;
    const rest = html.slice(re.lastIndex, re.lastIndex + 6000);
    const alt = rest.match(/<img\b[^>]*\balt="([^"]*)"/);
    items.push({ site_id: id, url: decode(url), barcode: attr('data-plu') || null, price: parseFloat(price), name: decode(alt ? alt[1] : '') });
  }
  return items;
}

const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec';
// Why an item is skipped, or null to keep it.
function junkReason(it) {
  if (!it.name) return 'no name';
  if (!isFinite(it.price) || it.price <= 0) return 'no price';
  if (it.price > 20000) return 'price too high to be real';
  if (it.in_stock === false) return 'out of stock';
  if (it.several_prices) return 'several sizes or options';
  if (/^[\d\s\-]+$/.test(it.name)) return 'name is a barcode';
  if (/^\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4}$/.test(it.name) || new RegExp(`^\\d{1,2}(st|nd|rd|th)?\\s+(${MONTHS})[a-z]*\\.?(\\s+\\d{2,4})?$|^(${MONTHS})[a-z]*\\.?\\s+\\d{1,2}(,?\\s+\\d{2,4})?$`, 'i').test(it.name)) return 'name is a date';
  if (it.name.length < 3) return 'name too short';
  return null;
}

// Pack size from the name ("Masterpan Dry Inst Yeast 500g" -> "500g"); "each" when none.
function unitFromName(name) {
  const m = name.match(/(\d+(?:\.\d+)?)\s*(kgs?|g|gm|grams?|lbs?|oz|fl\s?oz|ml|l|ltr|litres?|liters?|gal)\b/i);
  if (!m) return /\b(per\s+)?(lb|kg)\b/i.test(name) ? (/\bkg\b/i.test(name) ? '1kg' : '1lb') : 'each';
  const u = m[2].toLowerCase().replace(/\s/g, '');
  const unit = { gm: 'g', gram: 'g', grams: 'g', ltr: 'l', litre: 'l', litres: 'l', liter: 'l', liters: 'l', kgs: 'kg', lbs: 'lb' }[u] || u;
  return m[1] + unit;
}

async function fetchPage(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html' }, redirect: 'follow' });
  if (r.status === 404) return { status: 404, html: '' };
  if (!r.ok) throw new Error(`ckgreaves.com answered ${r.status} for ${url}`);
  return { status: r.status, html: await r.text() };
}

// The listing everything is saved to: the Kingstown C.K. Greaves supermarket entry.
async function findListing(supabase, forcedId) {
  if (forcedId) {
    const { data } = await supabase.from('directory_listings').select('id, name, island, subscribed_until').eq('id', forcedId).maybeSingle();
    return data ? { listing: data, candidates: [data] } : { listing: null, candidates: [] };
  }
  const { data } = await supabase.from('directory_listings').select('id, name, island, parish, address, category, subscribed_until').ilike('name', '%greaves%').limit(20);
  const all = (data || []).filter(l => /\bc\.?\s*k\.?\s*greaves\b|^greaves\b/i.test(l.name));
  const score = l => (/supermarket/i.test(l.name) ? 2 : 0) + (/kingstown/i.test(`${l.address || ''} ${l.parish || ''} ${l.name}`) ? 2 : 0)
    - (/wholesale|marketplace|sunrise|distribution/i.test(l.name) ? 3 : 0);
  all.sort((a, b) => score(b) - score(a));
  return { listing: all.length && score(all[0]) > 0 ? all[0] : (all.length === 1 ? all[0] : null), candidates: all };
}

// Saves one page of products. New items wait for review. On a re-check, every item seen gets its
// "as of" date refreshed; a price change on a live item goes live at once unless it jumps more than
// 30%, which is held for review; every change is logged to price_changes.
async function saveItems(supabase, listingId, dept, items, runTag, baseTags = [SOURCE_TAG]) {
  const keep = [], seen = new Set();
  const skipped = {};
  for (const it of items) {
    // Out of stock on the site: kept (and switched off) if AVA already has it, skipped if it's new.
    const why = junkReason(it.in_stock === false ? { ...it, in_stock: true } : it);
    if (why) { skipped[why] = (skipped[why] || 0) + 1; continue; }
    const key = it.name.toLowerCase();
    if (seen.has(key)) { skipped['duplicate name'] = (skipped['duplicate name'] || 0) + 1; continue; }
    seen.add(key);
    keep.push({ ...it, unit: it.unit || unitFromName(it.name) });
  }
  if (!keep.length) return { saved: 0, unchanged: 0, skipped };

  const canon = await resolveCanonical(supabase, keep);
  const ids = [...new Set(keep.map(k => canon.get(k.name.toLowerCase())).filter(Boolean))];
  const { data: existing } = await supabase.from('retail_offers').select('canonical_product_id, price, review_status, tags')
    .eq('listing_id', listingId).in('canonical_product_id', ids);
  const have = new Map((existing || []).map(e => [e.canonical_product_id, e]));

  const { computeNormalization } = module.exports;
  const now = new Date().toISOString().slice(0, 10);
  const LIVE = ['approved', 'auto_published'];
  let unchanged = 0, priceLive = 0, priceHeld = 0, wentOut = 0, backIn = 0;
  const rows = [], changes = [];
  for (const it of keep) {
    const pid = canon.get(it.name.toLowerCase());
    if (!pid) continue;
    const old = have.get(pid);
    const otags = (old && old.tags) || [];
    if (it.in_stock === false && !old) { skipped['out of stock'] = (skipped['out of stock'] || 0) + 1; continue; }
    // The site lists some products twice at different prices: the first one seen in this run wins.
    if (old && runTag && otags.includes(runTag)) { skipped['listed twice'] = (skipped['listed twice'] || 0) + 1; continue; }
    // An item hidden because it vanished from the site comes back as it was when it reappears.
    const goneWas = (otags.find(t => t.startsWith('gone-was:')) || '').slice(9);
    const oldStatus = old ? (otags.includes('gone') && goneWas ? goneWas : old.review_status) : null;
    let status = 'pending_review', extra = [];
    if (old) {
      const oldPrice = Number(old.price);
      if (Math.abs(oldPrice - it.price) < 0.005) { unchanged++; status = oldStatus; }
      else {
        const jump = oldPrice > 0 ? Math.abs(it.price - oldPrice) / oldPrice : 1;
        changes.push({ listing_id: listingId, canonical_product_id: pid, item_name: it.name, old_price: oldPrice, new_price: it.price,
          changed_on: now, source_key: baseTags[0] || null, held: LIVE.includes(oldStatus) && jump > 0.30 });
        if (LIVE.includes(oldStatus) && jump <= 0.30) { status = oldStatus; priceLive++; }        // ordinary change: goes live straight away
        else if (LIVE.includes(oldStatus)) { status = 'pending_review'; extra = [`was:${oldPrice}`]; priceHeld++; } // big jump: held for a look
        else status = oldStatus;                                                                    // still waiting, or rejected: stays so
      }
    }
    // In stock or out (stock-switch.js). A list says so line by line; a website switches back on only
    // what it switched off itself, so an item turned off in the admin or by the retailer stays off.
    const wasOut = otags.includes('out'), wasBy = (otags.find(t => t.startsWith('out-by:')) || '').slice(7);
    let out, by;
    if (typeof it.out === 'boolean') { out = it.out; by = 'list'; }
    else if (it.in_stock === false) { out = true; by = wasOut && wasBy !== 'site' ? wasBy : 'site'; }
    else { out = wasOut && wasBy !== 'site'; by = wasBy; }
    if (out && !wasOut) wentOut++; else if (!out && wasOut) backIn++;
    const outTags = out ? switchTags(otags.filter(t => t === 'out' || t.startsWith('out-since:')), true, by) : [];
    const n = computeNormalization(it.price, it.unit);
    rows.push({
      listing_id: listingId, canonical_product_id: pid, item_name: it.name, price: it.price, unit: it.unit,
      standard_unit_type: n.standard_unit_type, price_per_standard_unit: n.price_per_standard_unit,
      review_status: status, source_type: 'website_import',
      // seen: is the "as of" date AVA quotes, refreshed every check; the run tag marks it as still on the site.
      tags: [...baseTags, 'stockimport', `dept:${dept}`, ...(it.site_id ? [`item:${it.site_id}`] : []), `seen:${now}`, ...(runTag ? [runTag] : []), ...extra, ...outTags],
    });
  }
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400);
    // source_type only allows the values the Telegram flow saves (a database check). The
    // 'import:<host>' tag is what marks these as from the website, whichever type sticks.
    let error;
    for (const type of ['website_import', 'xls_bulk', 'caption']) {
      ({ error } = await supabase.from('retail_offers').upsert(chunk.map(r => ({ ...r, source_type: type })), { onConflict: 'listing_id,canonical_product_id' }));
      if (!error || !/source_type/i.test(error.message)) break;
    }
    if (error) throw error;
  }
  if (changes.length) {
    // Price history (the price_changes table). Missing table: the import carries on without it.
    const { error } = await supabase.from('price_changes').insert(changes);
    if (error && !/price_changes|does not exist|schema cache/i.test(error.message)) console.error('price_changes', error.message);
  }
  return { saved: rows.length - unchanged, unchanged, priceLive, priceHeld, wentOut, backIn, skipped };
}

// Same conversion as admin-retail.js / telegram-webhook.js (kept self-contained, as there).
const WEIGHT_TO_LB = { lb:1, lbs:1, kg:2.20462, kgs:2.20462, g:0.00220462, oz:0.0625 };
const VOLUME_TO_GALLON = { gal:1, l:0.264172, ml:0.000264172, floz:0.0078125 };
function computeNormalization(price, unit) {
  const m = String(unit || '').toLowerCase().match(/^(\d+(?:\.\d+)?)(lbs?|kgs?|g|oz|gal|l|ml|floz)$/);
  if (!m) return { standard_unit_type: null, price_per_standard_unit: null };
  const q = parseFloat(m[1]);
  if (!(q > 0)) return { standard_unit_type: null, price_per_standard_unit: null };
  if (WEIGHT_TO_LB[m[2]] !== undefined) return { standard_unit_type: 'weight_lb', price_per_standard_unit: +(price / (q * WEIGHT_TO_LB[m[2]])).toFixed(4) };
  return { standard_unit_type: 'volume_gallon', price_per_standard_unit: +(price / (q * VOLUME_TO_GALLON[m[2]])).toFixed(4) };
}

async function getState(supabase) {
  const { data } = await supabase.from('agent_drafts').select('payload').eq('agent', AGENT).eq('subject', CURSOR).maybeSingle();
  return (data && data.payload) || { status: 'idle' };
}
async function putState(supabase, state) {
  state.updated = new Date().toISOString();
  const { error } = await supabase.from('agent_drafts').upsert({ agent: AGENT, kind: 'finding', subject: CURSOR, status: 'rejected', payload: state }, { onConflict: 'agent,subject' });
  if (error) throw error;
}

module.exports = { SITE, SOURCE_TAG, parseDepartments, parseProducts, lastPage, junkReason, unitFromName, fetchPage, findListing, saveItems, computeNormalization, getState, putState, decode };
