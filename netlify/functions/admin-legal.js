// Admin API for the Legal tab: lists AVA's legal guides and procedures with their review state, and records the decision
// (approve, hold for lawyer review, take offline, or clear back to the file's own flag). See tools/sql/legal-review.sql.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const legal = require('./legal-core.js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });
const SETUP_MSG = 'The legal review table is not set up yet. Run tools/sql/legal-review.sql in Supabase first.';
const notReady = e => /legal_review|relation .* does not exist|schema cache/i.test((e && e.message) || '');
const STATUSES = ['approved', 'held', 'suspended'];
const REVIEWABLE = e => e.kind === 'guide' || e.kind === 'procedure';

async function checkAuth(pw) {
  const { data } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const hash = data ? data.password_hash : null;
  return !!(hash && pw && await bcrypt.compare(pw, hash));
}

async function loadOverrides() {
  const { data, error } = await supabase.from('legal_review').select('entry_id, status, note, reviewed_at');
  if (error) return { error };
  const map = {}, notes = {};
  for (const r of (data || [])) { map[r.entry_id] = r.status; notes[r.entry_id] = { note: r.note, at: r.reviewed_at }; }
  return { map, notes };
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const h = event.headers || {};
  if (!(await checkAuth(h['x-admin-secret'] || h['X-Admin-Secret']))) return json(401, { error: 'Unauthorized' });
  try {
    const action = (event.queryStringParameters || {}).action;
    const file = legal.load();
    const entries = (file.entries || []).filter(REVIEWABLE);

    if (event.httpMethod === 'GET' && action === 'list') {
      const ov = await loadOverrides();
      // A missing table is not fatal: the list still shows each guide's own flag, and the tab explains the setup step.
      const missing = !!ov.error;
      if (missing && !notReady(ov.error)) return json(500, { error: ov.error.message });
      legal.setOverrides(missing ? {} : ov.map);
      const rows = entries.map(e => ({
        id: e.id, kind: e.kind, title: e.title, summary: e.summary, keywords: e.keywords || [], cap: e.cap || null,
        source_label: e.source_label || '', source_url: e.source_url || '',
        state: legal.reviewState(e), file_reviewed: e.reviewed === true,
        note: missing ? null : ((ov.notes[e.id] || {}).note || null), decided_at: missing ? null : ((ov.notes[e.id] || {}).at || null),
      }));
      return json(200, { rows, updated: file.updated || null, setup_needed: missing, setup_message: missing ? SETUP_MSG : null });
    }

    if (event.httpMethod !== 'POST' || action !== 'decide') return json(400, { error: 'Unknown action' });
    const body = JSON.parse(event.body || '{}');
    const entry = entries.find(e => e.id === body.id);
    if (!entry) return json(404, { error: 'No such guide.' });
    const status = body.status;

    if (status === 'clear') {
      const { error } = await supabase.from('legal_review').delete().eq('entry_id', entry.id);
      if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
      return json(200, { ok: true });
    }
    if (!STATUSES.includes(status)) return json(400, { error: 'Bad status.' });
    if (status === 'approved' && !entry.source_url) return json(400, { error: 'This guide has no source link, so it cannot be approved.' });
    const note = String(body.note == null ? '' : body.note).replace(/\s+/g, ' ').trim().slice(0, 300) || null;
    const { error } = await supabase.from('legal_review').upsert({ entry_id: entry.id, status, note, reviewed_at: new Date().toISOString() }, { onConflict: 'entry_id' });
    if (error) return json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
    return json(200, { ok: true });
  } catch (err) {
    console.error('admin-legal error:', err);
    return json(500, { error: err.message });
  }
};
