// Admin actions for Stock imports (see stock-core.js): the list of sources, adding one
// (website with a sample first, or a spreadsheet), pause/resume/check now/remove, and
// review by department (approve or reject a group, look through its items).
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const stock = require('./stock-core');
const sw = require('./stock-switch');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (code, body) => ({ statusCode: code, headers: CORS, body: JSON.stringify(body) });
const NO_TABLE = "The stock_sources table isn't in the database yet. Run the setup SQL in Supabase first.";

// Every offer from a source (paged past the 1000-row cap).
async function sourceOffers(src, cols) {
  const out = [];
  for (let from = 0; from < 60000; from += 1000) {
    const { data, error } = await supabase.from('retail_offers').select(cols)
      .eq('listing_id', src.listing_id).filter('tags', 'cs', pgArr([stock.keyTag(src)])).range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}
// Tag lists sent as a quoted Postgres array, so names with commas, braces or quotes ("Jams, Syrups, Honey & Spreads") match whole.
const pgArr = tags => '{' + tags.map(t => '"' + String(t).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"').join(',') + '}';
const deptOf = o => ((o.tags || []).find(t => t.startsWith('dept:')) || 'dept:Other').slice(5);

async function getSource(id) {
  const { data, error } = await supabase.from('stock_sources').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const { data: authRow } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const pw = event.headers['x-admin-secret'] || event.headers['X-Admin-Secret'];
  if (!(authRow && authRow.password_hash && pw && await bcrypt.compare(pw, authRow.password_hash))) return json(401, { error: 'Unauthorized' });

  try {
    const p = event.queryStringParameters || {};
    const action = p.action;
    const body = event.httpMethod === 'POST' ? JSON.parse(event.body || '{}') : {};

    if (action === 'list') {
      const { data: rows, error } = await supabase.from('stock_sources').select('*').order('created_at');
      if (error) return json(200, { sources: [], setup_needed: NO_TABLE });
      const ids = [...new Set((rows || []).map(r => r.listing_id))];
      const { data: ls } = ids.length ? await supabase.from('directory_listings').select('id, name, island, subscribed_until').in('id', ids) : { data: [] };
      const lmap = Object.fromEntries((ls || []).map(l => [l.id, l]));
      const sources = [];
      for (const r of rows || []) {
        const n = { held: 0, live: 0, rejected: 0 };
        if (r.kind !== 'restaurant_pal') for (const o of await sourceOffers(r, 'review_status')) {
          if (o.review_status === 'pending_review') n.held++; else if (o.review_status === 'rejected') n.rejected++; else n.live++;
        }
        const { depts, lock, ...st } = r.state || {};
        sources.push({ ...r, state: st, listing: lmap[r.listing_id] || null, counts: n });
      }
      return json(200, { sources });
    }

    if (action === 'find_business') {
      const q = String(p.q || '').trim();
      if (q.length < 2) return json(200, { results: [] });
      const { data, error } = await supabase.from('directory_listings').select('id, name, category, island').ilike('name', `%${q}%`).eq('status', 'active').order('name').limit(12);
      if (error) throw error;
      return json(200, { results: data || [] });
    }

    // Reads the first page of a website and says what it found, before anything is saved.
    if (event.httpMethod === 'POST' && action === 'check_website') {
      if (!body.url) return json(400, { error: 'Paste the shop\'s web address.' });
      let found;
      try { found = await stock.detect(body.url); } catch (e) { return json(200, { ok: false, error: `Couldn't read that site: ${e.message}` }); }
      if (!found) return json(200, { ok: false, error: "AVA can't read this shop's products yet: it isn't a WooCommerce or Shopify shop, or its product list is private. Ask the business for a spreadsheet instead, or tell Claude the address so a reader can be added." });
      // A catalogue with "request a quote" instead of prices has nothing to import.
      if (found.sample.length && !found.sample.some(i => Number(i.price) > 0)) return json(200, { ok: false, error: `${found.label} shows ${found.total ? 'about ' + found.total + ' ' : ''}products but no prices: customers ask for a quote instead. There's nothing for AVA to import from the website. Ask the business for a price list and add it with "A file or list it sent".` });
      // Shop software often keeps "USD" as its setting even when the shop prices in EC$, so the admin says which it is.
      return json(200, { ok: true, ...found, ask_currency: !!(found.currency && found.currency !== 'XCD'), sample: found.sample.map(i => ({ ...i, skip: stockSkip(i) })) });
    }

    if (event.httpMethod === 'POST' && action === 'add_website') {
      if (!body.listing_id || !body.url) return json(400, { error: 'Pick the business and paste its web address.' });
      const found = await stock.detect(body.url);
      if (!found) return json(400, { error: "AVA can't read this shop's products yet." });
      if (found.currency && found.currency !== 'XCD' && !['XCD', 'USD'].includes(body.money)) return json(400, { error: `The site's settings say ${found.currency}. Say whether its prices are really EC$ or US$ first.` });
      const { data: dup } = await supabase.from('stock_sources').select('id').eq('listing_id', body.listing_id).eq('url', found.base).maybeSingle();
      if (dup) return json(409, { error: 'That website is already a source for this business.' });
      const { data, error } = await supabase.from('stock_sources').insert({
        listing_id: body.listing_id, kind: found.kind, url: found.base, label: found.label, status: 'running',
        recheck_days: Number.isFinite(+body.recheck_days) ? +body.recheck_days : 7,
        state: { started: new Date().toISOString(), ...(['XCD', 'USD'].includes(body.money) ? { money: body.money } : {}) },
      }).select().single();
      if (error) return json(500, { error: /stock_sources/.test(error.message) ? NO_TABLE : error.message });
      return json(200, { ok: true, source: data });
    }

    // Restaurant Pal: a restaurant's own till menu becomes its AVA menu, kept in step daily.
    if (action === 'rp_list') {
      try { return json(200, { businesses: await stock.rp.list() }); } catch (e) { return json(200, { businesses: [], error: e.message }); }
    }
    if (event.httpMethod === 'POST' && action === 'check_rp') {
      if (!body.business_id) return json(400, { error: 'Pick the restaurant.' });
      try { const m = await stock.rp.menu(body.business_id, !!body.include_bar); return json(200, { ok: true, ...m }); }
      catch (e) { return json(200, { ok: false, error: e.message }); }
    }
    if (event.httpMethod === 'POST' && action === 'add_rp') {
      if (!body.listing_id || !body.business_id) return json(400, { error: 'Pick the business and the restaurant.' });
      const url = `${stock.RP_FEED}?business=${body.business_id}`;
      const { data: dup } = await supabase.from('stock_sources').select('id').eq('listing_id', body.listing_id).eq('kind', 'restaurant_pal').maybeSingle();
      if (dup) return json(409, { error: 'This business already gets its menu from Restaurant Pal.' });
      const { data: src, error } = await supabase.from('stock_sources').insert({
        listing_id: body.listing_id, kind: 'restaurant_pal', url, label: `Restaurant Pal: ${String(body.business_name || 'menu').slice(0, 80)}`,
        status: 'done', recheck_days: 1, state: { include_bar: !!body.include_bar },
      }).select().single();
      if (error) return json(500, { error: /stock_sources/.test(error.message) ? NO_TABLE : error.message });
      try {
        await stock.syncMenu(supabase, src);
        await supabase.from('stock_sources').update({ state: src.state, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', src.id);
      } catch (e) {
        await supabase.from('stock_sources').update({ status: 'paused', last_error: e.message.slice(0, 400) }).eq('id', src.id);
        return json(500, { error: `Saved the source, but publishing the menu failed: ${e.message}` });
      }
      return json(200, { ok: true, counts: src.state.counts });
    }

    // A spreadsheet: read it, keep a source row for the record, and hold every row for review.
    if (event.httpMethod === 'POST' && action === 'upload_sheet') {
      if (!body.listing_id || (!body.data && !body.text)) return json(400, { error: 'Pick the business, then choose a file or paste a list.' });
      // A spreadsheet (.xlsx/.csv) is read by its columns; a text file, Word document, PDF or pasted list line by line.
      const ext = body.text ? 'paste' : String(body.filename || '').toLowerCase().split('.').pop();
      const buf = body.text ? Buffer.from(String(body.text), 'utf8') : Buffer.from(String(body.data), 'base64');
      if (!buf.length || buf.length > 4.5 * 1024 * 1024) return json(400, { error: 'That file is too large (4.5 MB at most). Split it into smaller files.' });
      let items, unread = [], outNames = [], backNames = [];
      try {
        if (['xlsx', 'xls', 'csv', 'ods'].includes(ext)) items = stock.readSheet(buf);
        else ({ items, unread, outNames = [], backNames = [] } = await stock.readList(buf, ext === 'paste' ? 'list.txt' : body.filename));
      } catch { return json(400, { error: "Couldn't read that file. Send a spreadsheet (.xlsx, .csv), a Word document (.docx), a PDF, a text file, or paste the list." }); }
      // Names under "Out of stock:" / "Back in stock:" (no price) switch items the business already has.
      const switches = {};
      if (outNames.length || backNames.length) {
        if (outNames.length) switches.out = await sw.switchByNames(supabase, body.listing_id, outNames, true, 'list');
        if (backNames.length) switches.back = await sw.switchByNames(supabase, body.listing_id, backNames, false, 'list');
        if (!items.length) return json(200, { ok: true, counts: { saved: 0, unchanged: 0, skipped: {} }, switches, unread: unread.slice(0, 15) });
      }
      if (!items.length) return json(400, { error: ['xlsx', 'xls', 'csv', 'ods'].includes(ext)
        ? 'No rows found. The sheet needs columns for item and price (unit and category are optional).'
        : 'No products found. Put one product on each line with its price at the end, like: Sunset Very Strong Rum 750ml - 44.25', unread: unread.slice(0, 15) });
      if (body.text && !body.filename) body.filename = 'Pasted list';
      const { data: src, error } = await supabase.from('stock_sources').insert({
        listing_id: body.listing_id, kind: 'spreadsheet', url: null, label: String(body.filename || 'Spreadsheet').slice(0, 120),
        status: 'done', recheck_days: 0, state: {}, finished_at: new Date().toISOString(),
      }).select().single();
      if (error) return json(500, { error: /stock_sources/.test(error.message) ? NO_TABLE : error.message });
      const counts = await stock.saveSheet(supabase, src, items);
      if (unread.length) counts.skipped["line couldn't be read"] = unread.length;
      await supabase.from('stock_sources').update({ state: { counts } }).eq('id', src.id);
      return json(200, { ok: true, counts, switches, unread: unread.slice(0, 15) });
    }

    if (event.httpMethod === 'POST' && ['pause', 'resume', 'check_now', 'remove', 'set_recheck'].includes(action)) {
      const src = await getSource(body.id);
      if (!src) return json(404, { error: 'Source not found.' });
      if (action === 'remove') {
        const { error } = await supabase.from('stock_sources').delete().eq('id', src.id);
        if (error) throw error;
        return json(200, { ok: true });
      }
      const fields = { updated_at: new Date().toISOString() };
      if (action === 'pause') fields.status = 'paused';
      if (action === 'resume') { fields.status = 'running'; fields.state = { ...(src.state || {}), fails: 0, lock: null }; }
      if (action === 'check_now') { fields.status = 'running'; fields.last_error = null; fields.state = { started: new Date().toISOString(), money: src.state && src.state.money }; }
      if (action === 'set_recheck') fields.recheck_days = Math.max(0, Math.min(90, +body.recheck_days || 0));
      if (src.kind === 'restaurant_pal' && action === 'check_now') fields.state = { include_bar: !!(src.state && src.state.include_bar) };
      if (src.kind === 'spreadsheet' && action !== 'set_recheck') return json(400, { error: 'A spreadsheet is loaded once. Upload a new file to update it.' });
      const { error } = await supabase.from('stock_sources').update(fields).eq('id', src.id);
      if (error) throw error;
      return json(200, { ok: true });
    }

    if (action === 'departments') {
      const src = await getSource(p.id);
      if (!src) return json(404, { error: 'Source not found.' });
      const by = new Map();
      for (const o of await sourceOffers(src, 'tags, review_status')) {
        const d = deptOf(o);
        if (!by.has(d)) by.set(d, { dept: d, held: 0, live: 0, rejected: 0, out: 0 });
        const row = by.get(d);
        if (o.review_status !== 'rejected' && sw.isOut(o)) row.out++;
        if (o.review_status === 'pending_review') row.held++; else if (o.review_status === 'rejected') row.rejected++; else row.live++;
      }
      return json(200, { departments: [...by.values()].sort((a, b) => (b.held - a.held) || a.dept.localeCompare(b.dept)) });
    }

    if (action === 'changes') {
      const src = await getSource(p.id);
      if (!src) return json(400, { error: 'Source is required.' });
      const since = new Date(Date.now() - (Math.min(+p.days || 7, 90)) * 86400e3).toISOString().slice(0, 10);
      const { data, error } = await supabase.from('price_changes').select('item_name, old_price, new_price, changed_on, held')
        .eq('listing_id', src.listing_id).gte('changed_on', since).order('changed_on', { ascending: false }).limit(300);
      if (error) return json(200, { changes: [], note: /price_changes|does not exist|schema cache/i.test(error.message) ? 'The price history table is not set up yet.' : error.message });
      return json(200, { changes: data || [] });
    }

    if (action === 'items') {
      const src = await getSource(p.id);
      if (!src || !p.dept) return json(400, { error: 'Source and department are required.' });
      let q = supabase.from('retail_offers').select('id, item_name, price, unit, review_status, tags')
        .eq('listing_id', src.listing_id).filter('tags', 'cs', pgArr([stock.keyTag(src), `dept:${p.dept}`]));
      if (p.status === 'live') q = q.in('review_status', ['approved', 'auto_published']);
      else if (p.status) q = q.eq('review_status', p.status);
      const from = Math.max(0, +p.offset || 0);
      const { data, error } = await q.order('item_name').range(from, from + 99);
      if (error) throw error;
      return json(200, { items: data || [] });
    }

    // In stock / out of stock for a whole department (stock-switch.js). Approval is left as it is.
    if (event.httpMethod === 'POST' && action === 'stock_dept') {
      const src = await getSource(body.id);
      if (!src || !body.dept) return json(400, { error: 'Source and department are required.' });
      const rows = (await sourceOffers(src, '*')).filter(o => deptOf(o) === body.dept && o.review_status !== 'rejected');
      const changed = await sw.switchRows(supabase, rows, !!body.out, 'admin');
      return json(200, { ok: true, items: changed });
    }

    if (event.httpMethod === 'POST' && (action === 'approve_dept' || action === 'reject_dept' || action === 'approve_all')) {
      const src = await getSource(body.id);
      const all = action === 'approve_all';
      if (!src || (!all && !body.dept)) return json(400, { error: 'Source and department are required.' });
      const approve = action !== 'reject_dept';
      if (approve && body.subscribed_until) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(body.subscribed_until)) return json(400, { error: 'The date must look like 2026-12-31.' });
        const { error } = await supabase.from('directory_listings').update({ subscribed_until: body.subscribed_until }).eq('id', src.listing_id);
        if (error) throw error;
      }
      const { data, error } = await supabase.from('retail_offers').update({ review_status: approve ? 'approved' : 'rejected' })
        .eq('listing_id', src.listing_id).eq('review_status', 'pending_review')
        .filter('tags', 'cs', pgArr(all ? [stock.keyTag(src)] : [stock.keyTag(src), `dept:${body.dept}`])).select('id');
      if (error) throw error;
      return json(200, { ok: true, items: (data || []).length });
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-stock error:', err);
    return json(500, { error: err.message });
  }
};

function stockSkip(i) {
  return require('./ckg-import').junkReason(i);
}
