// Stock imports for any business: one list of sources (table stock_sources), one runner, one review.
// A source is a business plus where its stock comes from:
//   woocommerce - a WooCommerce shop's public product feed (/wp-json/wc/store/v1/products), e.g. budgmart.com
//   shopify     - a Shopify shop's public product feed (/products.json)
//   ckgreaves   - C.K. Greaves's department pages (custom reader in ckg-import.js)
//   spreadsheet - an Excel/CSV stock list uploaded on the admin page (saved in one go)
// Everything is saved HELD (review_status 'pending_review') and only goes public when approved.
// Website items carry the tag "import:<host>" so AVA says the price came from the store's website.
const ck = require('./ckg-import');

const UA = 'AVA-askvincy/1.0 (+https://askvincy.com; price listing import, a few pages a minute)';
const MAX_PAGES = 400;

function baseUrl(url) {
  const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
  return `${u.protocol}//${u.host}`;
}
const hostOf = url => new URL(baseUrl(url)).host.replace(/^www\./, '');

// The tag that marks a source's items (used for counts, review and AVA's attribution).
const keyTag = src => src.kind === 'spreadsheet' ? `src:${src.id}` : `import:${hostOf(src.url)}`;

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, redirect: 'follow' });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, headers: r.headers, data };
}

// ---- WooCommerce ------------------------------------------------------------------
const woo = {
  async page(base, n) {
    const { status, headers, data } = await getJson(`${base}/wp-json/wc/store/v1/products?per_page=100&page=${n}&orderby=id&order=asc`);
    if (status === 400 && n > 1) return { items: [], pages: n - 1 };             // past the last page
    if (status !== 200 || !Array.isArray(data)) throw new Error(`The shop's product feed answered ${status}.`);
    const items = data.map(p => {
      const pr = p.prices || {};
      const minor = Number(pr.currency_minor_unit != null ? pr.currency_minor_unit : 2);
      return {
        site_id: String(p.id), name: ck.decode(p.name), price: Number(pr.price) / Math.pow(10, minor),
        currency: pr.currency_code || null, dept: ck.decode((p.categories || []).map(c => c.name).find(c => !/^sale$/i.test(c)) || 'Other'),
        in_stock: p.is_in_stock !== false, several_prices: !!(pr.price_range && pr.price_range.min_amount !== pr.price_range.max_amount),
      };
    });
    return { items, pages: Number(headers.get('x-wp-totalpages')) || null, total: Number(headers.get('x-wp-total')) || null };
  },
};

// ---- Shopify ----------------------------------------------------------------------
const shopify = {
  async currency(base) { const { data } = await getJson(`${base}/cart.js`); return (data && data.currency) || null; },
  async page(base, n, state) {
    const { status, data } = await getJson(`${base}/products.json?limit=250&page=${n}`);
    if (status !== 200 || !data || !Array.isArray(data.products)) throw new Error(`The shop's product feed answered ${status}.`);
    const cur = (state && state.currency) || null;
    const items = data.products.map(p => {
      const vs = p.variants || [];
      const prices = [...new Set(vs.map(v => Number(v.price)))];
      return {
        site_id: String(p.id), name: ck.decode(p.title), price: prices[0], currency: cur, dept: ck.decode(p.product_type || 'Other'),
        in_stock: vs.some(v => v.available !== false), several_prices: prices.length > 1,
      };
    });
    return { items, pages: null };
  },
};

// ---- Find out what kind of shop a website is, and show a sample -------------------
async function detect(url) {
  const base = baseUrl(url);
  if (/(^|\.)ckgreaves\.com$/i.test(new URL(base).host)) {
    const { html } = await ck.fetchPage(`${base}/departments/170-baking/`);
    const items = ck.parseProducts(html).map(i => ({ ...i, dept: 'Baking', currency: 'XCD' }));
    return { kind: 'ckgreaves', base, label: hostOf(base), currency: 'XCD', sample: items.slice(0, 10), total: null };
  }
  try {
    const r = await woo.page(base, 1);
    if (r.items.length) return { kind: 'woocommerce', base, label: hostOf(base), currency: r.items[0].currency, sample: r.items.slice(0, 10), total: r.total };
  } catch { /* not WooCommerce */ }
  try {
    const currency = await shopify.currency(base);
    const r = await shopify.page(base, 1, { currency });
    if (r.items.length) return { kind: 'shopify', base, label: hostOf(base), currency, sample: r.items.slice(0, 10), total: null };
  } catch { /* not Shopify */ }
  return null;
}

// ---- One step of a website source: reads one page and saves it --------------------
async function step(supabase, src) {
  const st = src.state || (src.state = {});
  const runTag = `run:${String(st.started || src.created_at || '').slice(0, 16)}`;
  const c = st.counts || (st.counts = { pages: 0, found: 0, saved: 0, unchanged: 0, skipped: {} });
  c.priceLive = c.priceLive || 0; c.priceHeld = c.priceHeld || 0;
  const tally = (items, r) => {
    c.pages++; c.found += items.length; c.saved += r.saved; c.unchanged += r.unchanged; c.priceLive += r.priceLive || 0; c.priceHeld += r.priceHeld || 0; c.wentOut = (c.wentOut || 0) + (r.wentOut || 0); c.backIn = (c.backIn || 0) + (r.backIn || 0);
    for (const [k, v] of Object.entries(r.skipped)) c.skipped[k] = (c.skipped[k] || 0) + v;
  };
  const saveByDept = async (items) => {
    const total = { saved: 0, unchanged: 0, priceLive: 0, priceHeld: 0, wentOut: 0, backIn: 0, skipped: {} };
    const groups = new Map();
    for (const it of items) { const d = it.dept || 'Other'; if (!groups.has(d)) groups.set(d, []); groups.get(d).push(it); }
    for (const [d, list] of groups) {
      const r = await ck.saveItems(supabase, src.listing_id, d, list, runTag, [keyTag(src)]);
      total.saved += r.saved; total.unchanged += r.unchanged; total.priceLive += r.priceLive || 0; total.priceHeld += r.priceHeld || 0; total.wentOut += r.wentOut || 0; total.backIn += r.backIn || 0;
      for (const [k, v] of Object.entries(r.skipped)) total.skipped[k] = (total.skipped[k] || 0) + v;
    }
    return total;
  };

  if (src.kind === 'restaurant_pal') return syncMenu(supabase, src);
  if (st.sweep) return sweepGone(supabase, src, runTag, c);
  // After the last page of a website, look for items that weren't on the site this time.
  const finish = (r) => { if (!r.done) return r; st.sweep = true; return { done: false, where: 'Checking for items no longer on the site' }; };

  if (src.kind === 'ckgreaves') {
    const base = baseUrl(src.url);
    if (!st.depts || !st.depts.length) {
      const { html } = await ck.fetchPage(`${base}/departments/170-baking/`);
      st.depts = ck.parseDepartments(html);
      if (!st.depts.length) throw new Error("Couldn't find the department list (the site's layout may have changed).");
      st.d = 0; st.page = 1; st.last = null;
      return { done: false };
    }
    const dept = st.depts[st.d];
    const { status, html } = await ck.fetchPage(`${base}/departments/${dept.slug}/${st.page > 1 ? `page/${st.page}/` : ''}`);
    const items = status === 404 ? [] : ck.parseProducts(html);
    if (st.page === 1) st.last = ck.lastPage(html, dept.slug);
    tally(items, await ck.saveItems(supabase, src.listing_id, dept.name, items, runTag, [keyTag(src)]));
    if (!items.length || st.page >= (st.last || 1)) { st.d++; st.page = 1; st.last = null; } else st.page++;
    return finish({ done: st.d >= st.depts.length, where: st.depts[st.d] ? `${st.depts[st.d].name} (department ${st.d + 1} of ${st.depts.length})` : null });
  }

  if (src.kind === 'woocommerce' || src.kind === 'shopify') {
    const base = baseUrl(src.url);
    const n = st.page || 1;
    if (src.kind === 'shopify' && n === 1) st.currency = await shopify.currency(base);
    const r = src.kind === 'woocommerce' ? await woo.page(base, n) : await shopify.page(base, n, st);
    const cur = (r.items.find(i => i.currency) || {}).currency || st.currency;
    // A non-EC$ setting needs the admin's word: the prices are really EC$ (a leftover setting), or US$,
    // converted at the fixed rate of EC$2.70 to US$1.
    if (cur && cur !== 'XCD') {
      if (st.money === 'USD' && cur === 'USD') r.items.forEach(i => { i.price = Math.round(i.price * 270) / 100; });
      else if (st.money !== 'XCD') throw new Error(`The site's settings say ${cur}. Remove this source and add it again, saying whether its prices are EC$ or US$.`);
    }
    tally(r.items, await saveByDept(r.items));
    if (r.pages) st.last = r.pages;
    st.page = n + 1;
    const done = !r.items.length || (r.pages && n >= r.pages) || n >= MAX_PAGES;
    return finish({ done, where: st.last ? `page ${Math.min(st.page, st.last)} of ${st.last}` : `page ${st.page}` });
  }
  return { done: true };
}

// Tag lists as a quoted Postgres array, so values with commas match whole.
const pgArr = tags => '{' + tags.map(t => '"' + String(t).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"').join(',') + '}';

// ---- End of a run: items this source has that weren't on the site this time --------
// Each gets a miss mark. Two re-checks in a row without it (out of stock or dropped) and a live
// item is hidden from AVA; it comes back as it was if it reappears (saveItems).
async function sweepGone(supabase, src, runTag, c) {
  const stamp = `miss:${runTag.slice(4)}`;
  const { data, error } = await supabase.from('retail_offers').select('*')
    .eq('listing_id', src.listing_id)
    .filter('tags', 'cs', pgArr([keyTag(src)]))
    .not('tags', 'cs', pgArr([runTag]))
    .not('tags', 'cs', pgArr([stamp]))
    .neq('review_status', 'rejected')
    .limit(300);
  if (error) throw error;
  const rows = (data || []).map(o => {
    const tags = [...(o.tags || []), stamp];
    const misses = tags.filter(t => t.startsWith('miss:')).length;
    if (misses >= 2 && ['approved', 'auto_published'].includes(o.review_status)) {
      c.gone = (c.gone || 0) + 1;
      return { ...o, review_status: 'rejected', tags: [...tags, 'gone', `gone-was:${o.review_status}`] };
    }
    c.missing = (c.missing || 0) + 1;
    return { ...o, tags };
  });
  if (rows.length) {
    const { error: e2 } = await supabase.from('retail_offers').upsert(rows, { onConflict: 'listing_id,canonical_product_id' });
    if (e2) throw e2;
  }
  if (rows.length < 300) { src.state.sweep = null; return { done: true }; }
  return { done: false, where: 'Checking for items no longer on the site' };
}

// ---- Spreadsheets -------------------------------------------------------------------
// Rows with item/name/product, price, and optionally unit/size and category/department.
function readSheet(buffer) {
  const XLSX = require('xlsx');
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const find = (row, keys) => { const k = Object.keys(row).find(h => keys.includes(h.trim().toLowerCase())); return k ? row[k] : ''; };
  const items = [];
  for (const name of wb.SheetNames) {
    for (const row of XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '' })) {
      const raw = find(row, ['price', 'cost', 'amount', 'retail price', 'selling price']);
      const priceStr = String(raw);
      const price = /\d\s*-\s*\d|\d\s+to\s+\d/i.test(priceStr) ? NaN : (typeof raw === 'number' ? raw : parseFloat(priceStr.replace(/[^0-9.]/g, '')));
      const unit = String(find(row, ['unit', 'units', 'size']) || '').trim();
      items.push({
        name: String(find(row, ['item', 'item_name', 'item name', 'name', 'product', 'description']) || '').trim(),
        price, unit: unit ? unit.toLowerCase().replace(/\s+/g, '') : null,
        dept: String(find(row, ['category', 'department', 'dept', 'section']) || '').trim() || (wb.SheetNames.length > 1 ? name : 'Stock list'),
      });
    }
  }
  return items;
}

// ---- Plain lists: a text file, a Word document, a PDF, or a list pasted in ----------
// One product per line, price at the end ("Sunset Very Strong Rum 750ml - 44.25", "Coca-Cola 355ml $2.50").
// A line ending in ":" (or a short line with no price) starts a department. The size comes from the name.
const PRICE_AT_END = /^(.*?)[\s\-–—:|,.…_]*?(?:EC\s?\$|XCD|\$|EC)?\s*(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:EC|XCD|dollars?|each|ea\.?|per\s+(lb|kg|pound))?\s*$/i;
// OUT markers: a line starting "OUT:" / "Sold out -", or ending "- OUT", "(sold out)", "out of stock",
// switches that item off; a heading "Out of stock:" or "Back in stock:" covers the lines under it.
const OUT_HEAD = /^(out of stock|sold out|not available|unavailable|finished|none in stock)\s*:?\s*$/i;
const BACK_HEAD = /^(back in stock|in stock again|in stock|back|restocked)\s*:?\s*$/i;
const OUT_PRE = /^(?:out of stock|sold out|out)\s*[:\-–—]\s*/i;
const BACK_PRE = /^(?:back in stock|back|in stock)\s*[:\-–—]\s*/i;
const OUT_POST = /(?:\s*[-–—:,(\[]\s*(?:out of stock|sold out|out)\s*[)\]]?|\s+(?:out of stock|sold out)|\s+OUT)\s*$/;
const OUT_POST_CI = /(?:\s*[-–—:,(\[]\s*(?:out of stock|sold out|out)\s*[)\]]?|\s+(?:out of stock|sold out))\s*$/i;
function parseList(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.replace(/\t+/g, '  ').trim());
  const items = [], unread = [], outNames = [], backNames = [];
  let dept = 'Stock list', mode = '';
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/^(?:[-•*▪●◦]|\d{1,3}[.)])\s+/, '').trim();
    if (!line) continue;
    if (OUT_HEAD.test(line)) { mode = 'out'; continue; }
    if (BACK_HEAD.test(line)) { mode = 'back'; continue; }
    let flag = mode;
    if (OUT_PRE.test(line)) { flag = 'out'; line = line.replace(OUT_PRE, ''); }
    else if (BACK_PRE.test(line)) { flag = 'back'; line = line.replace(BACK_PRE, ''); }
    else if (OUT_POST.test(line) || OUT_POST_CI.test(line)) { flag = 'out'; line = line.replace(OUT_POST, '').replace(OUT_POST_CI, ''); }
    line = line.trim();
    if (!line) continue;
    // A PDF table can put the price on the next line on its own: join them.
    if (!/\d\s*$/.test(line) && i + 1 < lines.length && /^(?:EC\s?\$|\$)?\s*\d{1,5}(?:\.\d{1,2})?\s*$/i.test(lines[i + 1].trim())) { line += ' ' + lines[++i].trim(); }
    // A range of prices ("$40-$45", "40-45", "40 to 45") can't be one price. Years in a name ("2014-2019 - 145") are fine.
    if (/\$\s?\d+(\.\d+)?\s*[-–]\s*\$?\d+(\.\d+)?\s*$|(^|\s)\d+(\.\d{1,2})?[-–]\d+(\.\d{1,2})?\s*$|\d\s+to\s+\$?\d+(\.\d+)?\s*$/i.test(line)) { unread.push(lines[i]); continue; }
    const m = line.match(PRICE_AT_END);
    // The number must be a price, not a size ("Rum 750ml" ends in a size, not a price).
    if (m && m[1].trim().length >= 3 && !/(\d)\s*(ml|l|g|kg|lb|lbs|oz|gal|in|cm|mm|v|ah|w)$/i.test(line.replace(/\s+(each|ea\.?)$/i, ''))) {
      const name = m[1].replace(/[\s\-–—:|,.…_]+$/, '').trim();
      const price = parseFloat(m[2].replace(/,/g, ''));
      const per = m[3] ? (/kg/i.test(m[3]) ? '1kg' : '1lb') : null;
      // On a list every line says whether it's in stock: OUT ones are switched off, the rest on.
      items.push({ name, price, unit: per, dept, out: flag === 'out' });
      continue;
    }
    // A table's own column headings ("Item  Price") are not a department.
    if (/^(item|items|product|products|name|description)s?\b.*\b(price|prices|cost|amount)\b/i.test(line)) continue;
    // Under an "Out of stock:" or "Back in stock:" heading, or marked on the line: a name with no price
    // switches an item AVA already has. A new heading ending in ":" ends that section.
    if (flag && !(flag === mode && /:\s*$/.test(line))) {
      const name = line.replace(/[\s\-–—:|,.…_]+$/, '').trim();
      if (name.length >= 2) (flag === 'out' ? outNames : backNames).push(name);
      continue;
    }
    // A heading: ends with ":", or a few words with no digits.
    if (/:\s*$/.test(line) || (line.split(/\s+/).length <= 4 && !/\d/.test(line))) { mode = ''; dept = line.replace(/:\s*$/, '').trim().slice(0, 60) || dept; continue; }
    unread.push(line);
  }
  return { items, unread, outNames, backNames };
}

async function readList(buffer, filename) {
  const ext = String(filename || '').toLowerCase().split('.').pop();
  let text;
  if (ext === 'docx') {
    const XLSX = require('xlsx');
    const zip = XLSX.CFB.read(buffer, { type: 'buffer' });
    const doc = XLSX.CFB.find(zip, '/word/document.xml');
    if (!doc) throw new Error('not a Word document');
    text = Buffer.from(doc.content).toString('utf8')
      .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  } else if (ext === 'pdf') {
    const { getDocumentProxy } = await import('unpdf');
    const doc = await getDocumentProxy(new Uint8Array(buffer));
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      // Rebuild the lines from the text positions, so each product line stays one line.
      const items = (await (await doc.getPage(n)).getTextContent()).items.filter(t => t.str !== undefined);
      const rows = [];
      for (const t of items) {
        const y = Math.round(t.transform[5]), x = t.transform[4];
        let row = rows.find(r => Math.abs(r.y - y) <= 2);
        if (!row) rows.push(row = { y, parts: [] });
        row.parts.push({ x, s: t.str });
      }
      rows.sort((a, b) => b.y - a.y);
      pages.push(rows.map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.s).join(' ').replace(/\s+/g, ' ').trim()).join('\n'));
    }
    text = pages.join('\n');
  } else {
    text = buffer.toString('utf8');
  }
  return parseList(text);
}

async function saveSheet(supabase, src, items) {
  const groups = new Map();
  for (const it of items) { if (!groups.has(it.dept)) groups.set(it.dept, []); groups.get(it.dept).push(it); }
  const c = { pages: 1, found: items.length, saved: 0, unchanged: 0, skipped: {} };
  for (const [d, list] of groups) {
    const r = await ck.saveItems(supabase, src.listing_id, d, list, `run:${src.id}`, [keyTag(src)]);
    c.saved += r.saved; c.unchanged += r.unchanged; c.wentOut = (c.wentOut || 0) + (r.wentOut || 0); c.backIn = (c.backIn || 0) + (r.backIn || 0);
    for (const [k, v] of Object.entries(r.skipped)) c.skipped[k] = (c.skipped[k] || 0) + v;
  }
  return c;
}

// ---- Restaurant Pal menus ------------------------------------------------------------
// A restaurant on Restaurant Pal: its till's available menu becomes its AVA menu (board + items),
// kept in step when it changes. It is the restaurant's own data, so it goes live directly.
const RP_FEED = process.env.RP_MENU_FEED || 'https://qpctzuwveswsstzhjrfn.supabase.co/functions/v1/public-menu';
const rp = {
  async list() {
    const { status, data } = await getJson(`${RP_FEED}?list=1`);
    if (status !== 200 || !data || !Array.isArray(data.businesses)) throw new Error(`Restaurant Pal answered ${status}.`);
    return data.businesses.filter(b => !/\b(demo|test|training|practice)\b/i.test(b.name || ''));   // practice restaurants never go on AVA
  },
  async menu(businessId, includeBar) {
    const { status, data } = await getJson(`${RP_FEED}?business=${encodeURIComponent(businessId)}`);
    if (status !== 200 || !data || !Array.isArray(data.items)) throw new Error(`Restaurant Pal answered ${status}.`);
    const bySection = new Map();
    for (const i of data.items) {
      if (!includeBar && i.station === 'bar') continue;
      if (!bySection.has(i.section)) bySection.set(i.section, []);
      // Menu notes hold 90 characters: shorten at a word, not mid-word ("With fr").
      let note = i.description && i.description !== i.name ? String(i.description).trim() : '';
      if (note.length > 90) note = note.slice(0, 88).replace(/[\s,.;]+\S*$/, '') + '…';
      bySection.get(i.section).push({ name: i.name, price: String(Number(i.price).toFixed(2)), note });
    }
    // Extras sections sit after the main ones.
    const sections = [...bySection].map(([title, items]) => ({ title, items }))
      .sort((a, b) => (/extra/i.test(a.title) - /extra/i.test(b.title)));
    return { business: data.business, sections, count: sections.reduce((n, s) => n + s.items.length, 0) };
  },
};
const rpBusinessOf = src => (String(src.url || '').match(/business=([0-9a-f-]{36})/i) || [])[1];

async function syncMenu(supabase, src) {
  const st = src.state || (src.state = {});
  const m = await rp.menu(rpBusinessOf(src), !!st.include_bar);
  if (!m.count) throw new Error('Restaurant Pal has no available items for this restaurant.');
  const hash = JSON.stringify(m.sections);
  const changed = hash !== st.hash;
  if (changed) {
    await require('./menu-core').publishMenu(supabase, src.listing_id, m.sections);
    st.hash = hash;
    st.published = new Date().toISOString();
  }
  st.counts = { pages: 1, found: m.count, saved: changed ? m.count : 0, unchanged: 0, skipped: {}, menu_items: m.count, sections: m.sections.length };
  return { done: true };
}

module.exports = { pgArr, sweepGone, parseList, readList, baseUrl, hostOf, keyTag, detect, step, readSheet, saveSheet, woo, shopify, rp, RP_FEED, syncMenu };
