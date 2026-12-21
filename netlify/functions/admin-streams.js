// Admin API for live streams (see tools/sql/live-streams.sql): the channels AVA watches, and the streams themselves.
// Needs the admin password. Streams added here (a Facebook link, a one-off event) show in AVA while live, while coming up, and afterwards as replays.
const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const core = require('./streams-core.js');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (statusCode, obj) => ({ statusCode, headers: CORS, body: JSON.stringify(obj) });
const SETUP_MSG = 'The live streams tables are not set up yet. Run tools/sql/live-streams.sql in Supabase first.';
const notReady = (e) => /stream_channels|live_streams|relation .* does not exist|schema cache/i.test((e && e.message) || '');
const fail = (error) => json(notReady(error) ? 409 : 500, { error: notReady(error) ? SETUP_MSG : error.message });
const isoOrNull = (v) => { if (!v) return null; const d = new Date(v); return isNaN(d.getTime()) ? undefined : d.toISOString(); };

async function checkAuth(pw) {
  const { data } = await supabase.from('admin_auth').select('password_hash').eq('id', 1).maybeSingle();
  const hash = data ? data.password_hash : null;
  return !!(hash && pw && await bcrypt.compare(pw, hash));
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: CORS, body: '' };
  const h = event.headers || {};
  if (!(await checkAuth(h['x-admin-secret'] || h['X-Admin-Secret']))) return json(401, { error: 'Unauthorized' });
  try {
    const action = (event.queryStringParameters || {}).action;

    if (event.httpMethod === 'GET' && action === 'list') {
      const [c, s] = await Promise.all([
        supabase.from('stream_channels').select('*').order('name', { ascending: true }),
        supabase.from('live_streams').select('*').order('starts_at', { ascending: false, nullsFirst: true }).limit(300),
      ]);
      if (c.error) return fail(c.error);
      if (s.error) return fail(s.error);
      const nowMs = Date.now();
      return json(200, { channels: c.data || [], streams: (s.data || []).map((r) => Object.assign({}, r, { state: core.stateNow(r, nowMs) })), has_key: !!process.env.YOUTUBE_API_KEY });
    }

    if (event.httpMethod !== 'POST') return json(400, { error: 'Unknown action' });
    const body = JSON.parse(event.body || '{}');

    if (action === 'add_channel') {
      const ref = core.channelRef(body.input);
      if (!ref) return json(400, { error: 'Paste a YouTube channel address like https://www.youtube.com/@APISVG, or just @APISVG.' });
      const name = String(body.name || '').trim().slice(0, 120) || (ref.handle ? ref.handle.replace(/^@/, '') : 'YouTube channel');
      const row = { name, platform: 'youtube', handle: ref.handle || null, channel_id: ref.channel_id || null, auto_publish: body.auto_publish !== false, active: true };
      const { error } = await supabase.from('stream_channels').insert(row);
      if (error) { if (error.code === '23505') return json(409, { error: 'That channel is already on the list.' }); return fail(error); }
      return json(200, { ok: true });
    }
    if (action === 'update_channel' || action === 'delete_channel') {
      if (!body.id) return json(400, { error: 'Missing id' });
      if (action === 'delete_channel') {
        const { error } = await supabase.from('stream_channels').delete().eq('id', body.id);
        return error ? fail(error) : json(200, { ok: true });
      }
      const patch = {};
      if (body.active !== undefined) patch.active = !!body.active;
      if (body.auto_publish !== undefined) patch.auto_publish = !!body.auto_publish;
      if (body.name !== undefined) { const n = String(body.name).trim().slice(0, 120); if (!n) return json(400, { error: 'Name cannot be empty.' }); patch.name = n; }
      const { error } = await supabase.from('stream_channels').update(patch).eq('id', body.id);
      return error ? fail(error) : json(200, { ok: true });
    }

    if (action === 'add_stream') {
      const title = core.clip(body.title, 200), url = core.safeUrl(body.url);
      if (!title) return json(400, { error: 'A title is needed.' });
      if (!url) return json(400, { error: 'A link starting with http is needed.' });
      const starts = isoOrNull(body.starts_at), ends = isoOrNull(body.ends_at);
      if (starts === undefined || ends === undefined) return json(400, { error: 'That date or time is not valid.' });
      if (starts && ends && new Date(ends) <= new Date(starts)) return json(400, { error: 'The end must be after the start.' });
      const platform = core.platformOf(url), vid = platform === 'youtube' ? core.youtubeId(url) : null;
      const finalUrl = vid ? core.watchUrl(vid) : url;      // one address per YouTube video, so the channel checker and a hand entry never double up
      const now = Date.now();
      let state = body.live_state === 'ended' ? 'ended' : 'upcoming';
      if (state !== 'ended') { if (starts && new Date(starts).getTime() <= now && !(ends && new Date(ends).getTime() <= now)) state = 'live'; else if (!starts) state = 'live'; }
      if (ends && new Date(ends).getTime() <= now) state = 'ended';
      const { error } = await supabase.from('live_streams').insert({
        title, description: core.clip(body.description, 1200) || null, url: finalUrl, platform, channel_name: core.clip(body.channel_name, 120) || null, video_id: vid,
        live_state: state, starts_at: starts, ends_at: ends, status: 'published', source: 'admin',
      });
      if (error) { if (error.code === '23505') return json(409, { error: 'That link is already in the list.' }); return fail(error); }
      return json(200, { ok: true, state });
    }
    if (action === 'update_stream' || action === 'delete_stream') {
      if (!body.id) return json(400, { error: 'Missing id' });
      if (action === 'delete_stream') {
        const { error } = await supabase.from('live_streams').delete().eq('id', body.id);
        return error ? fail(error) : json(200, { ok: true });
      }
      const patch = { updated_at: new Date().toISOString() };
      if (body.status !== undefined) { if (!['published', 'pending', 'hidden'].includes(body.status)) return json(400, { error: 'Bad status.' }); patch.status = body.status; }
      if (body.live_state !== undefined) { if (!['live', 'upcoming', 'ended'].includes(body.live_state)) return json(400, { error: 'Bad state.' }); patch.live_state = body.live_state; if (body.live_state === 'ended' && body.ends_at === undefined) patch.ends_at = new Date().toISOString(); }
      if (body.title !== undefined) { const t = core.clip(body.title, 200); if (!t) return json(400, { error: 'Title cannot be empty.' }); patch.title = t; }
      if (body.description !== undefined) patch.description = core.clip(body.description, 1200) || null;
      if (body.starts_at !== undefined) { const v = isoOrNull(body.starts_at); if (v === undefined) return json(400, { error: 'That date or time is not valid.' }); patch.starts_at = v; }
      if (body.ends_at !== undefined) { const v = isoOrNull(body.ends_at); if (v === undefined) return json(400, { error: 'That date or time is not valid.' }); patch.ends_at = v; }
      const { error } = await supabase.from('live_streams').update(patch).eq('id', body.id);
      return error ? fail(error) : json(200, { ok: true });
    }

    if (action === 'run') {
      const r = await core.runStreamWatcher({ db: supabase });
      return json(200, Object.assign({ ok: true }, r));
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-streams error:', err);
    return json(500, { error: err.message });
  }
};
