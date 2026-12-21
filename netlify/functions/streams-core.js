// Live streams: channels AVA watches (YouTube) and streams added by hand (Facebook, anywhere).
// A stream is live now, coming up, or ended; ended ones stay as replays, so asking about "Nine Mornings" finds
// the live stream, the upcoming ones and the past ones, each with its link. AVA never invents a link.
// Tables: see tools/sql/live-streams.sql.
const TZ = 'America/St_Vincent';
const PAST_DAYS = 365;          // how far back replays are searched
const DEFAULT_WINDOW_H = 4;     // a hand-added stream with a start time but no end is treated as live for this long
const STOP = new Set(['what', 'whats', 'is', 'the', 'a', 'an', 'for', 'of', 'on', 'in', 'to', 'at', 'and', 'any', 'there', 'are', 'can', 'i', 'we', 'you', 'me', 'my', 'watch', 'watching', 'see', 'stream', 'streams', 'streaming', 'live', 'livestream', 'livestreams', 'video', 'videos', 'replay', 'replays', 'recording', 'recordings', 'today', 'tonight', 'now', 'right', 'showing', 'show', 'svg', 'st', 'vincent', 'ava', 'please', 'online', 'link', 'links', 'where', 'how', 'happening', 'channel', 'tv']);

const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = (q) => norm(q).split(' ').filter((t) => t && !STOP.has(t));
// Cutting text at a length can split an emoji in half (a lone surrogate), which the database rejects as invalid JSON. Clean after cutting.
const wellFormed = (s) => String(s).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').replace(/\u0000/g, '');
const clip = (s, n) => wellFormed(String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n));

let _db = null;
function getDb() {
  if (_db) return _db;
  const { createClient } = require('@supabase/supabase-js');
  _db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return _db;
}

// ---------------------------------------------------------------- links ---
function youtubeId(url) {
  const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|live\/|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}
function platformOf(url) {
  const h = (String(url || '').match(/^https?:\/\/([^/]+)/i) || [])[1] || '';
  if (/(^|\.)(youtube\.com|youtu\.be)$/i.test(h)) return 'youtube';
  if (/(^|\.)(facebook\.com|fb\.watch|fb\.com)$/i.test(h)) return 'facebook';
  return 'other';
}
const safeUrl = (u) => { const s = String(u || '').trim(); return /^https?:\/\/[^\s]+$/i.test(s) && s.length <= 600 ? s : null; };
const watchUrl = (id) => 'https://www.youtube.com/watch?v=' + id;
// "@VC3TV", "https://www.youtube.com/@APISVG", "https://www.youtube.com/channel/UC..." -> { handle } or { channel_id }
function channelRef(input) {
  const s = String(input || '').trim();
  let m = s.match(/youtube\.com\/channel\/(UC[A-Za-z0-9_-]{20,})/i); if (m) return { channel_id: m[1] };
  m = s.match(/^(UC[A-Za-z0-9_-]{20,})$/); if (m) return { channel_id: m[1] };
  m = s.match(/youtube\.com\/(@[A-Za-z0-9._-]+)/i) || s.match(/^(@[A-Za-z0-9._-]+)$/); if (m) return { handle: m[1] };
  m = s.match(/^([A-Za-z0-9._-]{3,40})$/); if (m) return { handle: '@' + m[1] };
  return null;
}

// ------------------------------------------------------------- YouTube ---
async function yt(fetchFn, key, path, params) {
  const qs = new URLSearchParams(Object.assign({ key }, params)).toString();
  const res = await fetchFn('https://www.googleapis.com/youtube/v3/' + path + '?' + qs);
  const d = await res.json().catch(() => ({}));
  if (!res.ok || d.error) throw new Error('YouTube: ' + ((d.error && d.error.message) || ('HTTP ' + res.status)).slice(0, 160));
  return d;
}
async function resolveChannel(fetchFn, key, ref) {
  const p = ref.channel_id ? { id: ref.channel_id } : { forHandle: ref.handle };
  const d = await yt(fetchFn, key, 'channels', Object.assign({ part: 'snippet,contentDetails' }, p));
  const c = (d.items || [])[0];
  if (!c) throw new Error('YouTube has no channel for ' + (ref.handle || ref.channel_id));
  return { channel_id: c.id, name: c.snippet && c.snippet.title, uploads: c.contentDetails && c.contentDetails.relatedPlaylists && c.contentDetails.relatedPlaylists.uploads };
}
// Recent uploads of a channel that are (or were) live streams, with their state.
async function scanChannel(fetchFn, key, channelId, uploads) {
  const list = await yt(fetchFn, key, 'playlistItems', { part: 'contentDetails', playlistId: uploads || ('UU' + String(channelId).slice(2)), maxResults: '25' });
  const ids = (list.items || []).map((i) => i.contentDetails && i.contentDetails.videoId).filter(Boolean);
  if (!ids.length) return [];
  const v = await yt(fetchFn, key, 'videos', { part: 'snippet,liveStreamingDetails', id: ids.join(',') });
  const out = [];
  for (const it of v.items || []) {
    const d = it.liveStreamingDetails; if (!d) continue;             // an ordinary upload, not a stream
    const state = d.actualEndTime ? 'ended' : (d.actualStartTime ? 'live' : 'upcoming');
    const th = it.snippet && it.snippet.thumbnails;
    out.push({
      video_id: it.id, title: clip(it.snippet && it.snippet.title, 200), description: clip(it.snippet && it.snippet.description, 1200),
      url: watchUrl(it.id), live_state: state,
      starts_at: d.actualStartTime || d.scheduledStartTime || null, ends_at: d.actualEndTime || null,
      thumbnail: th ? ((th.medium || th.default || {}).url || null) : null,
    });
  }
  return out;
}

// Without a YouTube key: the channel's public feed lists its recent videos (title, link, date), but it does not say
// whether one is live, coming up or finished, so these are kept as plain videos (live_state 'ended', source 'youtube-feed').
const unxml = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
function parseFeed(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1], pick = (re) => { const x = e.match(re); return x ? unxml(x[1]).trim() : ''; };
    const id = pick(/<yt:videoId>([^<]+)<\/yt:videoId>/);
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    out.push({
      video_id: id, title: clip(pick(/<title>([\s\S]*?)<\/title>/), 200), description: clip(pick(/<media:description>([\s\S]*?)<\/media:description>/), 1200),
      url: watchUrl(id), live_state: 'ended', starts_at: pick(/<published>([^<]+)<\/published>/) || null, ends_at: null,
      thumbnail: (e.match(/<media:thumbnail[^>]*url="([^"]+)"/) || [])[1] || null,
    });
  }
  return out.filter((v) => v.title).slice(0, 15);
}
// Tries the channel feed, then the same channel's uploads-playlist feed (both are YouTube's public feeds), one retry each,
// with an honest user agent. YouTube sometimes refuses server addresses: then the error says so.
async function feedChannel(fetchFn, channelId, sleep) {
  const id = encodeURIComponent(channelId);
  const urls = ['https://www.youtube.com/feeds/videos.xml?channel_id=' + id, 'https://www.youtube.com/feeds/videos.xml?playlist_id=UU' + id.slice(2)];
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let last = 0;
  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await wait(1500);
      const res = await fetchFn(url, { headers: { 'User-Agent': 'AVA-StreamWatcher/1.0 (+https://askvincy.com)', Accept: 'application/atom+xml, application/xml, text/xml' } });
      if (res.ok) return parseFeed(await res.text());
      last = res.status;
      if (res.status === 404) break;          // a wrong address: retrying will not help
    }
  }
  throw new Error('YouTube refused the channel feed (HTTP ' + last + '). It sometimes blocks requests from servers. A YouTube API key avoids this.');
}

// Saves what a scan found. Existing rows keep their title and status (so a hidden or edited stream stays that way); their state and times update.
async function syncChannel(db, ch, found, now, source) {
  const stamp = new Date(now || Date.now()).toISOString();
  const { data: have } = await db.from('live_streams').select('id, url, status').eq('channel_ref', ch.id);
  const byUrl = new Map((have || []).map((r) => [r.url, r]));
  let added = 0, updated = 0;
  for (const s of found) {
    const row = byUrl.get(s.url);
    if (row) {
      if (source === 'youtube-feed') continue;     // the feed knows nothing new about a video already saved (and must not undo a live/ended state the API found)
      const { error } = await db.from('live_streams').update({ live_state: s.live_state, starts_at: s.starts_at, ends_at: s.ends_at, thumbnail: s.thumbnail, updated_at: stamp }).eq('id', row.id);
      if (error) throw error; updated++;
    } else {
      const { error } = await db.from('live_streams').insert({
        title: s.title, description: s.description || null, url: s.url, platform: 'youtube', channel_name: ch.name, channel_ref: ch.id, video_id: s.video_id,
        thumbnail: s.thumbnail, live_state: s.live_state, starts_at: s.starts_at, ends_at: s.ends_at,
        status: ch.auto_publish === false ? 'pending' : 'published', source: source || 'youtube-watch', created_at: stamp, updated_at: stamp,
      });
      if (error) { if (error.code === '23505') continue; throw error; } added++;
    }
  }
  // A stream that was live or coming up but is no longer on the channel (deleted, made private) stops being shown as live.
  const seen = new Set(found.map((s) => s.url));
  for (const r of source === 'youtube-feed' ? [] : (have || [])) {
    if (!seen.has(r.url)) await db.from('live_streams').update({ live_state: 'ended', updated_at: stamp }).eq('id', r.id).in('live_state', ['live', 'upcoming']);
  }
  return { added, updated };
}

// Checks every active YouTube channel once. Two cheap API calls per channel.
async function runStreamWatcher(opts) {
  opts = opts || {};
  const db = opts.db || getDb(), fetchFn = opts.fetchFn || fetch, key = opts.key !== undefined ? opts.key : process.env.YOUTUBE_API_KEY;
  const { data: chans, error } = await db.from('stream_channels').select('*').eq('active', true).eq('platform', 'youtube');
  if (error) throw error;
  const summary = { checked: 0, added: 0, updated: 0, errors: [], no_key: false };
  if (!key) {
    summary.no_key = true; summary.mode = 'feed';
    for (const c of chans || []) {
      const patch = { last_checked_at: new Date().toISOString() };
      try {
        if (!c.channel_id) throw new Error('Needs the channel address in the form youtube.com/channel/UC... (without a key a @handle cannot be looked up)');
        const found = await feedChannel(fetchFn, c.channel_id, opts.sleep);
        const r = await syncChannel(db, c, found, opts.now, 'youtube-feed');
        patch.last_status = 'ok'; patch.last_error = null; summary.checked++; summary.added += r.added;
      } catch (e) {
        patch.last_status = 'error'; patch.last_error = String(e.message).slice(0, 300); summary.errors.push(c.name + ': ' + patch.last_error);
      }
      await db.from('stream_channels').update(patch).eq('id', c.id);
    }
    return summary;
  }
  for (const c of (chans || []).slice(0, opts.limit || 40)) {
    const patch = { last_checked_at: new Date().toISOString() };
    try {
      let ch = c;
      if (!c.channel_id) {
        const r = await resolveChannel(fetchFn, key, { handle: c.handle });
        patch.channel_id = r.channel_id; ch = Object.assign({}, c, { channel_id: r.channel_id });
      }
      const found = await scanChannel(fetchFn, key, ch.channel_id, null);
      const r = await syncChannel(db, ch, found, opts.now);
      patch.last_status = 'ok'; patch.last_error = null;
      summary.checked++; summary.added += r.added; summary.updated += r.updated;
    } catch (e) {
      patch.last_status = 'error'; patch.last_error = String(e.message).slice(0, 300); summary.errors.push(c.name + ': ' + patch.last_error);
    }
    await db.from('stream_channels').update(patch).eq('id', c.id);
  }
  return summary;
}

// -------------------------------------------------------------- lookup ---
// The state to show right now. A stream added by hand has no feed telling us it ended, so its times decide.
function stateNow(r, nowMs) {
  const start = r.starts_at ? new Date(r.starts_at).getTime() : null;
  const end = r.ends_at ? new Date(r.ends_at).getTime() : null;
  if (r.source !== 'youtube-watch') {
    if (r.live_state === 'ended') return 'ended';
    if (end && nowMs > end) return 'ended';
    if (!end && start && nowMs > start + DEFAULT_WINDOW_H * 3600000) return 'ended';
    if (start && nowMs >= start) return 'live';
    return r.live_state === 'live' ? 'live' : 'upcoming';
  }
  if (r.live_state === 'upcoming' && start && nowMs > start + 12 * 3600000) return 'ended';   // never went live and the feed has not caught up
  return r.live_state;
}
const when = (iso) => iso ? new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso)) : '';
const ymd = (iso) => iso ? new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)) : '';

function score(r, toks) {
  const title = norm(r.title), desc = norm(r.description), chan = norm(r.channel_name);
  let s = 0;
  for (const t of toks) {
    const re = new RegExp('(^| )' + t);
    if (re.test(title)) s += 5; else if (re.test(chan)) s += 3; else if (re.test(desc)) s += 1; else return 0;   // every word has to match somewhere
  }
  return s;
}

// query empty or generic ("what's live?") -> what is live and coming up. A topic ("nine mornings") -> everything about it, live first, replays last.
async function lookup(query, opts) {
  opts = opts || {};
  const db = opts.db || getDb(), nowMs = opts.now || Date.now(), toks = tokens(query);
  const since = new Date(nowMs - PAST_DAYS * 86400000).toISOString();
  const { data, error } = await db.from('live_streams').select('*').eq('status', 'published').gte('updated_at', since).order('starts_at', { ascending: false, nullsFirst: false }).limit(400);
  if (error) return { live: [], upcoming: [], past: [], total: 0, topic: toks.length > 0, error: error.message };
  const rows = (data || []).map((r) => Object.assign({}, r, { state: stateNow(r, nowMs) }));
  const matched = toks.length ? rows.map((r) => [r, score(r, toks)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).map((x) => x[0]) : rows;
  const byTime = (a, b) => (new Date(a.starts_at || 0)) - (new Date(b.starts_at || 0));
  const live = matched.filter((r) => r.state === 'live').slice(0, 6);
  const upcoming = matched.filter((r) => r.state === 'upcoming').sort(byTime).slice(0, 6);
  // Past streams only for a topic search: "what's live?" should not list last month.
  const past = toks.length ? matched.filter((r) => r.state === 'ended').sort((a, b) => byTime(b, a)).slice(0, 8) : [];
  return { live, upcoming, past, total: live.length + upcoming.length + past.length, topic: toks.length > 0 };
}

function describeForModel(res) {
  const line = (r, kind) => {
    const where = r.platform === 'facebook' ? ' (Facebook)' : (r.platform === 'youtube' ? ' (YouTube)' : '');
    const by = r.channel_name ? ' by ' + r.channel_name : '';
    if (kind === 'live') return `- LIVE NOW: "${r.title}"${by}${where}: ${r.url}`;
    if (kind === 'upcoming') return `- Coming up: "${r.title}"${by}${where}, ${when(r.starts_at)} (Saint Vincent time): ${r.url}`;
    if (r.source === 'youtube-feed') return `- Video: "${r.title}"${by}${where}, ${ymd(r.starts_at)}: ${r.url}`;
    return `- Replay: "${r.title}"${by}${where}, ${ymd(r.starts_at)}: ${r.url}`;
  };
  const parts = [];
  if (res.live.length) parts.push('Live right now:\n' + res.live.map((r) => line(r, 'live')).join('\n'));
  if (res.upcoming.length) parts.push('Scheduled:\n' + res.upcoming.map((r) => line(r, 'upcoming')).join('\n'));
  if (res.past.length) parts.push('Past streams and videos:\n' + res.past.map((r) => line(r, 'past')).join('\n'));
  if (!parts.length) {
    return res.topic
      ? 'AVA has no live, scheduled or past streams listed for that. Say so plainly and do not guess or invent a link. Streams only appear here if AVA was told about them or a watched YouTube channel streamed them, so it may still exist elsewhere.'
      : 'Nothing is live or scheduled in AVA right now. Say so plainly and do not guess or invent a link. AVA only knows streams from channels it watches and ones it was told about.';
  }
  return parts.join('\n\n') + '\n\nGive the person these links exactly as written, with live ones first, then upcoming, then replays. Never invent, shorten or change a link, and do not add streams that are not listed. A "Replay" link opens the recording of a stream that has ended. A "Video" is a video from a watched channel: it may be a recording of a stream or an ordinary video, so call it a video, not a confirmed stream. AVA lists only streams it knows about.';
}

module.exports = {
  parseFeed, feedChannel, tokens, norm, youtubeId, platformOf, safeUrl, watchUrl, channelRef, resolveChannel, scanChannel, syncChannel, runStreamWatcher,
  stateNow, lookup, describeForModel, when, clip, getDb, PAST_DAYS, DEFAULT_WINDOW_H,
};
