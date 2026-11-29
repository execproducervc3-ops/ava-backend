// Admin actions for the C.K. Greaves website import (see ckg-import.js):
// status, start / pause, browse held items per department, approve or reject a department.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const ck = require('./ckg-import');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (code, body) => ({ statusCode: code, headers: CORS, body: JSON.stringify(body) });

// Every imported offer on the listing (paged past the 1000-row cap).
async function importedOffers(listingId, cols) {
  const out = [];
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await supabase.from('retail_offers').select(cols)
      .eq('listing_id', listingId).contains('tags', [ck.SOURCE_TAG]).range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}
const deptOf = o => ((o.tags || []).find(t => t.startsWith('dept:')) || 'dept:Other').slice(5);

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const { data: authRow } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const pw = event.headers['x-admin-secret'] || event.headers['X-Admin-Secret'];
  if (!(authRow && authRow.password_hash && pw && await bcrypt.compare(pw, authRow.password_hash))) return json(401, { error: 'Unauthorized' });

  try {
    const action = (event.queryStringParameters || {}).action;
    const body = event.httpMethod === 'POST' ? JSON.parse(event.body || '{}') : {};
    const state = await ck.getState(supabase);

    if (action === 'status') {
      const found = state.listing_id ? null : await ck.findListing(supabase);
      const listingId = state.listing_id || (found && found.listing && found.listing.id);
      let listing = null, depts = [];
      if (listingId) {
        const { data } = await supabase.from('directory_listings').select('id, name, island, subscribed_until').eq('id', listingId).maybeSingle();
        listing = data;
        const by = new Map();
        for (const o of await importedOffers(listingId, 'tags, review_status')) {
          const d = deptOf(o);
          if (!by.has(d)) by.set(d, { dept: d, held: 0, approved: 0, rejected: 0 });
          const row = by.get(d);
          if (o.review_status === 'pending_review') row.held++;
          else if (o.review_status === 'rejected') row.rejected++;
          else row.approved++;
        }
        depts = [...by.values()].sort((a, b) => a.dept.localeCompare(b.dept));
      }
      const { depts: _omit, ...lite } = state;
      return json(200, {
        state: { ...lite, dept_total: (state.depts || []).length, dept_now: state.depts && state.depts[state.d] ? state.depts[state.d].name : null },
        listing, candidates: found ? found.candidates : undefined, departments: depts,
      });
    }

    if (event.httpMethod === 'POST' && (action === 'start' || action === 'restart')) {
      if (action === 'start' && state.status === 'paused' && state.listing_id) {
        state.status = 'running'; state.fails = 0; state.lock = null;
        await ck.putState(supabase, state);
        return json(200, { ok: true, resumed: true });
      }
      const { listing, candidates } = await ck.findListing(supabase, body.listing_id);
      if (!listing) return json(409, { error: candidates.length ? 'More than one C.K. Greaves listing matched. Pick one.' : "There's no C.K. Greaves listing in the directory yet. Use the 'Add C.K. Greaves Supermarket' button.", candidates });
      await ck.putState(supabase, { status: 'running', listing_id: listing.id, started: new Date().toISOString(), counts: { pages: 0, found: 0, saved: 0, unchanged: 0, skipped: {} } });
      return json(200, { ok: true, listing });
    }

    // No C.K. Greaves entry in the directory yet: add the Kingstown supermarket (details from its website), then start.
    if (event.httpMethod === 'POST' && action === 'add_listing_and_start') {
      const { listing: existing } = await ck.findListing(supabase);
      let listing = existing;
      if (!listing) {
        const row = {
          category: 'supermarket', name: 'C.K. Greaves Supermarket', island: 'Saint Vincent', address: 'Kingstown',
          phone: '(784) 457-1074', website: 'https://www.ckgreaves.com',
          source: 'curated', status: 'active', verified_by: 'human', last_verified_at: new Date().toISOString(),
        };
        let { data, error } = await supabase.from('directory_listings').insert(row).select('id, name, island, subscribed_until').single();
        if (error && /category/i.test(error.message)) ({ data, error } = await supabase.from('directory_listings').insert({ ...row, category: 'retailer' }).select('id, name, island, subscribed_until').single());
        if (error) throw error;
        listing = data;
      }
      await ck.putState(supabase, { status: 'running', listing_id: listing.id, started: new Date().toISOString(), counts: { pages: 0, found: 0, saved: 0, unchanged: 0, skipped: {} } });
      return json(200, { ok: true, listing, added: !existing });
    }

    if (event.httpMethod === 'POST' && action === 'pause') {
      if (state.status === 'running') { state.status = 'paused'; await ck.putState(supabase, state); }
      return json(200, { ok: true });
    }

    if (action === 'items') {
      const p = event.queryStringParameters;
      if (!state.listing_id || !p.dept) return json(400, { error: 'dept is required' });
      let q = supabase.from('retail_offers').select('id, item_name, price, unit, review_status')
        .eq('listing_id', state.listing_id).contains('tags', [ck.SOURCE_TAG, `dept:${p.dept}`]);
      if (p.status) q = q.eq('review_status', p.status);
      if (p.q) q = q.ilike('item_name', `%${p.q}%`);
      const from = Math.max(0, +p.offset || 0);
      const { data, error } = await q.order('item_name').range(from, from + 99);
      if (error) throw error;
      return json(200, { items: data || [] });
    }

    if (event.httpMethod === 'POST' && (action === 'approve_dept' || action === 'reject_dept')) {
      if (!state.listing_id || !body.dept) return json(400, { error: 'dept is required' });
      const approve = action === 'approve_dept';
      if (approve && body.subscribed_until) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(body.subscribed_until)) return json(400, { error: 'subscribed_until must be a date like 2026-12-31' });
        const { error } = await supabase.from('directory_listings').update({ subscribed_until: body.subscribed_until }).eq('id', state.listing_id);
        if (error) throw error;
      }
      const { data, error } = await supabase.from('retail_offers').update({ review_status: approve ? 'approved' : 'rejected' })
        .eq('listing_id', state.listing_id).eq('review_status', 'pending_review')
        .contains('tags', [ck.SOURCE_TAG, `dept:${body.dept}`]).select('id');
      if (error) throw error;
      return json(200, { ok: true, items: (data || []).length });
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-ckg error:', err);
    return json(500, { error: err.message });
  }
};
