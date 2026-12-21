// Live streams: YouTube channel checks, hand-added links, "Nine Mornings" finds live + upcoming + replays, the admin API.
// Run: node tests/streams.js
process.env.SUPABASE_URL ||= 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'x';
let pass = 0, fail = 0;
const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${!c && i ? ' — ' + i : ''}`); };
const bcrypt = require('bcryptjs'); const hash = bcrypt.hashSync('pw', 4);

// ---- small in-memory database
const T = { admin_auth: [{ id: 1, password_hash: hash }], stream_channels: [], live_streams: [] };
let seq = 0;
function from(name) {
  const rows = () => (T[name] ||= []);
  const mk = (kind, patch) => {
    const f = []; let lim = 1e9, ord = null, one = false;
    const run = async () => {
      let hit = rows().filter((r) => f.every(([op, c, v]) => op === 'eq' ? r[c] === v : op === 'in' ? v.includes(r[c]) : op === 'gte' ? String(r[c]) >= String(v) : true));
      if (kind === 'select') {
        if (ord) hit = hit.slice().sort((a, b) => (String(a[ord[0]] || '') < String(b[ord[0]] || '') ? 1 : -1) * (ord[1] ? 1 : -1));
        hit = hit.slice(0, lim).map((r) => ({ ...r }));
        return one ? { data: hit[0] || null, error: null } : { data: hit, error: null };
      }
      if (kind === 'update') { hit.forEach((r) => Object.assign(r, patch)); return { error: null }; }
      if (kind === 'delete') { T[name] = rows().filter((r) => !hit.includes(r)); return { error: null }; }
    };
    const q = { eq: (c, v) => (f.push(['eq', c, v]), q), in: (c, v) => (f.push(['in', c, v]), q), gte: (c, v) => (f.push(['gte', c, v]), q), order: (c, o) => (ord = [c, !(o && o.ascending === false)], q), limit: (n) => (lim = n, q), maybeSingle: () => (one = true, run()), then: (res, rej) => run().then(res, rej) };
    return q;
  };
  return {
    select: () => mk('select'),
    update: (p) => mk('update', p),
    delete: () => mk('delete'),
    insert: async (r) => {
      if (name === 'live_streams' && rows().some((x) => x.url === r.url)) return { error: { code: '23505', message: 'dup' } };
      if (name === 'stream_channels' && rows().some((x) => (r.handle && x.handle === r.handle) || (r.channel_id && x.channel_id === r.channel_id))) return { error: { code: '23505', message: 'dup' } };
      rows().push({ id: 'id' + (++seq), created_at: new Date().toISOString(), ...r }); return { error: null };
    },
  };
}
const sp = require.resolve('@supabase/supabase-js');
require.cache[sp] = { id: sp, filename: sp, loaded: true, exports: { createClient: () => ({ from }) } };
const S = require('../netlify/functions/streams-core.js');
const db = { from };

// ---- fake YouTube
const NOW = Date.parse('2026-12-21T14:00:00Z');   // 10:00 in Saint Vincent
const yv = {
  live1: { snippet: { title: 'Nine Mornings 2026 LIVE from Richland Park', description: 'Pre-dawn celebration', thumbnails: { medium: { url: 'https://i/1.jpg' } } }, liveStreamingDetails: { actualStartTime: '2026-12-21T08:00:00Z' } },
  up1: { snippet: { title: 'Nine Mornings 2026: Barrouallie', description: 'Tomorrow morning' }, liveStreamingDetails: { scheduledStartTime: '2026-12-22T08:00:00Z' } },
  old1: { snippet: { title: 'Nine Mornings 2025 replay, Kingstown', description: 'Last year' }, liveStreamingDetails: { actualStartTime: '2025-12-20T08:00:00Z', actualEndTime: '2025-12-20T11:00:00Z' } },
  old2: { snippet: { title: 'Cricket: Windwards v Leewards', description: 'Match' }, liveStreamingDetails: { actualStartTime: '2026-11-10T14:00:00Z', actualEndTime: '2026-11-10T21:00:00Z' } },
  plain: { snippet: { title: 'Budget address' } },
};
const calls = [];
const ytFetch = async (url) => {
  calls.push(url); const u = new URL(url), p = u.searchParams, path = u.pathname.split('/').pop();
  const out = (d) => ({ ok: true, json: async () => d });
  if (p.get('key') === 'bad') return { ok: false, status: 403, json: async () => ({ error: { message: 'API key not valid' } }) };
  if (path === 'channels') return out({ items: p.get('forHandle') === '@NOPE' ? [] : [{ id: 'UCvc3tv0000000000000000', snippet: { title: 'VC3TV' }, contentDetails: { relatedPlaylists: { uploads: 'UUvc3tv0000000000000000' } } }] });
  if (path === 'playlistItems') return out({ items: Object.keys(yv).map((id) => ({ contentDetails: { videoId: id.padEnd(11, 'x') } })) });
  if (path === 'videos') return out({ items: p.get('id').split(',').map((id) => ({ id, ...yv[id.replace(/x+$/, '')] })) });
  return { ok: false, status: 404, json: async () => ({}) };
};

(async () => {
  // ---- link parsing
  ok('channel refs', JSON.stringify(S.channelRef('https://www.youtube.com/@APISVG')) === '{"handle":"@APISVG"}' && S.channelRef('@VC3TV').handle === '@VC3TV' && S.channelRef('https://www.youtube.com/channel/UCnSUlj13EVE449biHplmLlw').channel_id === 'UCnSUlj13EVE449biHplmLlw' && S.channelRef('???') === null);
  ok('youtube ids and platforms', S.youtubeId('https://youtu.be/abcdefghijk') === 'abcdefghijk' && S.youtubeId('https://www.youtube.com/watch?v=abcdefghijk&t=5') === 'abcdefghijk' && S.platformOf('https://fb.watch/x') === 'facebook' && S.platformOf('https://www.facebook.com/x/videos/1') === 'facebook' && S.platformOf('https://example.org') === 'other');

  // ---- watching a channel
  T.stream_channels.push({ id: 'c1', name: 'VC3TV', platform: 'youtube', handle: '@VC3TV', channel_id: null, auto_publish: true, active: true });
  T.stream_channels.push({ id: 'c2', name: 'Other', platform: 'youtube', handle: '@NOPE', channel_id: null, auto_publish: false, active: true });
  let r = await S.runStreamWatcher({ db, fetchFn: ytFetch, key: 'k', now: NOW });
  const c1 = T.stream_channels[0], c2 = T.stream_channels[1];
  ok('the handle is turned into a channel id', c1.channel_id === 'UCvc3tv0000000000000000' && c1.last_status === 'ok');
  ok('only streams are kept, ordinary uploads are not', T.live_streams.length === 4 && !T.live_streams.some((s) => /Budget/.test(s.title)), String(T.live_streams.length));
  ok('states are read from the stream details', ['live1', 'up1', 'old1'].every((id) => T.live_streams.find((s) => s.video_id === id.padEnd(11, 'x')).live_state === { live1: 'live', up1: 'upcoming', old1: 'ended' }[id]));
  ok('a trusted channel publishes straight away', T.live_streams.every((s) => s.status === 'published'));
  ok('a bad channel reports its error and does not stop the rest', c2.last_status === 'error' && /no channel/i.test(c2.last_error) && r.errors.length === 1 && r.checked === 1, JSON.stringify(r));
  const before = calls.length;
  r = await S.runStreamWatcher({ db, fetchFn: ytFetch, key: 'k', now: NOW });
  ok('running again adds nothing twice', T.live_streams.length === 4 && r.added === 0);
  ok('two cheap calls per known channel', calls.length - before === 2 + 1 /* the failing one tries channels once */ , String(calls.length - before));
  T.stream_channels[1].auto_publish = false; T.stream_channels[1].handle = '@VC3TV2'; T.stream_channels[1].channel_id = 'UCvc3tv0000000000000000';
  const saved = T.live_streams.splice(0); T.stream_channels[0].active = false;
  r = await S.runStreamWatcher({ db, fetchFn: ytFetch, key: 'k', now: NOW });
  ok('a channel that needs approval saves streams as pending', T.live_streams.length === 4 && T.live_streams.every((s) => s.status === 'pending'), JSON.stringify(T.live_streams.map((s) => s.status)));
  T.stream_channels.pop(); T.stream_channels[0].active = true; T.live_streams.splice(0, T.live_streams.length, ...saved);
  r = await S.runStreamWatcher({ db, fetchFn: ytFetch, key: 'bad', now: NOW });
  ok('a bad key is reported on the channel', T.stream_channels[0].last_status === 'error' && /not valid/.test(T.stream_channels[0].last_error));
  // ---- no key: the public feed lists recent videos, without live detection
  const FEED = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
    <entry><id>yt:video:feedvideo01</id><yt:videoId>feedvideo01</yt:videoId><title>Nine Mornings 2026 &amp; the Stubbs caravan</title><published>2026-12-20T09:00:00+00:00</published><media:group><media:thumbnail url="https://i.ytimg.com/vi/feedvideo01/hq.jpg" width="480"/><media:description>Pre-dawn &quot;fun&quot;</media:description></media:group></entry>
    <entry><yt:videoId>feedvideo02</yt:videoId><title>Budget address 2026</title><published>2026-12-10T09:00:00+00:00</published></entry>
    <entry><yt:videoId>bad</yt:videoId><title>ignored: not a video id</title></entry></feed>`;
  const feedCalls = [];
  const feedFetch = async (url) => { feedCalls.push(url); return url.includes('UCvc3tv') ? { ok: true, text: async () => FEED } : { ok: false, status: 404, text: async () => '' }; };
  // YouTube refusing the first address but serving the second, and refusing everything
  const seq503 = []; const flaky = async (url) => { seq503.push(url); return /playlist_id/.test(url) ? { ok: true, text: async () => FEED } : { ok: false, status: 503, text: async () => '' }; };
  const got = await S.feedChannel(flaky, 'UCvc3tv0000000000000000', async () => {});
  ok('a refused channel feed falls back to the playlist feed after one retry', got.length === 2 && seq503.length === 3 && /channel_id/.test(seq503[0]) && /channel_id/.test(seq503[1]) && /playlist_id=UUvc3tv/.test(seq503[2]), seq503.join(' | '));
  let refused = ''; try { await S.feedChannel(async () => ({ ok: false, status: 503, text: async () => '' }), 'UCvc3tv0000000000000000', async () => {}); } catch (e) { refused = e.message; }
  ok('when YouTube refuses everything the error says so and points at the key', /refused the channel feed \(HTTP 503\)/.test(refused) && /API key/.test(refused));
  const cut = S.clip('a'.repeat(199) + '\u{1F525} fire', 200);
  ok('cutting text never leaves half an emoji (the database refuses it as invalid JSON)', cut === 'a'.repeat(199) && JSON.stringify(cut).length === 201 && !/[\uD800-\uDFFF]/.test(cut), JSON.stringify(cut).slice(-12));
  ok('whole emoji are kept', S.clip('Nine Mornings \u{1F525}\u{1F33A}', 200) === 'Nine Mornings \u{1F525}\u{1F33A}');
  const p = S.parseFeed(FEED);
  ok('the feed is read: ids, titles with entities, dates, thumbnails; junk entries skipped', p.length === 2 && p[0].title === 'Nine Mornings 2026 & the Stubbs caravan' && p[0].description === 'Pre-dawn "fun"' && p[0].thumbnail.includes('hq.jpg') && p[1].url === 'https://www.youtube.com/watch?v=feedvideo02', JSON.stringify(p));
  const keep = T.live_streams.splice(0); T.stream_channels.push({ id: 'c3', name: 'NoId', platform: 'youtube', handle: '@NOID', channel_id: null, auto_publish: true, active: true });
  r = await S.runStreamWatcher({ db, fetchFn: feedFetch, key: '', now: NOW });
  ok('without a key the feed is used, no YouTube API call', r.no_key === true && r.mode === 'feed' && feedCalls.every((u) => u.includes('/feeds/videos.xml')) && r.added === 2, JSON.stringify(r));
  ok('feed videos are saved as plain videos, not as live', T.live_streams.length === 2 && T.live_streams.every((s) => s.live_state === 'ended' && s.source === 'youtube-feed' && s.status === 'published'));
  ok('a channel without an id says what it needs', T.stream_channels.find((c) => c.id === 'c3').last_error.includes('youtube.com/channel/UC'));
  r = await S.runStreamWatcher({ db, fetchFn: feedFetch, key: '', now: NOW });
  ok('running the feed again adds nothing twice', T.live_streams.length === 2 && r.added === 0);
  const vid = await S.lookup('nine mornings', { db, now: NOW });
  const vtext = S.describeForModel(vid);
  ok('a topic search finds the video and calls it a video, not a confirmed stream', vid.past.length === 1 && /- Video:/.test(vtext) && !/LIVE NOW/.test(vtext) && /not a confirmed stream/.test(vtext), vtext.slice(0, 300));
  ok('"what is live" does not list feed videos', (await S.lookup('', { db, now: NOW })).total === 0);
  T.stream_channels.pop(); T.live_streams.splice(0, T.live_streams.length, ...keep);

  // a live stream that vanished from the channel stops being live
  const gone = T.live_streams.find((s) => s.live_state === 'live'); const goneUrl = gone.url;
  delete yv.live1;
  await S.runStreamWatcher({ db, fetchFn: ytFetch, key: 'k', now: NOW });
  ok('a stream that vanished from the channel stops showing as live', T.live_streams.find((s) => s.url === goneUrl).live_state === 'ended');
  yv.live1 = { snippet: { title: 'Nine Mornings 2026 LIVE from Richland Park', description: 'Pre-dawn celebration' }, liveStreamingDetails: { actualStartTime: '2026-12-21T08:00:00Z' } };
  await S.runStreamWatcher({ db, fetchFn: ytFetch, key: 'k', now: NOW });
  ok('and comes back if it returns', T.live_streams.find((s) => s.url === goneUrl).live_state === 'live');

  // ---- a hand-added Facebook stream
  const h = require('../netlify/functions/admin-streams.js').handler;
  const call = (action, body, method = 'POST', pw = 'pw') => h({ httpMethod: method, headers: { 'x-admin-secret': pw }, queryStringParameters: { action }, body: JSON.stringify(body || {}) }).then((x) => ({ status: x.statusCode, ...JSON.parse(x.body) }));
  ok('admin needs the password', (await call('list', null, 'GET', 'nope')).status === 401);
  ok('a stream needs a title and a real link', (await call('add_stream', { title: '', url: 'https://x.org' })).status === 400 && (await call('add_stream', { title: 'X', url: 'javascript:1' })).status === 400);
  ok('end must be after start', (await call('add_stream', { title: 'X', url: 'https://x.org/1', starts_at: '2026-12-22T10:00:00Z', ends_at: '2026-12-22T09:00:00Z' })).status === 400);
  const realNow = Date.now(); const iso = (ms) => new Date(realNow + ms).toISOString();
  r = await call('add_stream', { title: 'Nine Mornings Stubbs (Facebook)', url: 'https://www.facebook.com/stubbs/videos/123', channel_name: 'Stubbs group', starts_at: iso(-3600e3), ends_at: iso(3600e3) });
  ok('a hand-added stream that has started is live', r.status === 200 && r.state === 'live', JSON.stringify(r));
  ok('the same link twice is refused', (await call('add_stream', { title: 'again', url: 'https://www.facebook.com/stubbs/videos/123' })).status === 409);
  r = await call('add_stream', { title: 'Nine Mornings Sandy Bay', url: 'https://youtu.be/zzzzzzzzzzz', starts_at: iso(86400e3) });
  ok('a future stream is coming up and a YouTube link is normalised', r.state === 'upcoming' && T.live_streams.some((s) => s.url === 'https://www.youtube.com/watch?v=zzzzzzzzzzz' && s.platform === 'youtube'));
  r = await call('add_stream', { title: 'Nine Mornings Troumaca', url: 'https://example.org/t', starts_at: iso(-10 * 3600e3), ends_at: iso(-8 * 3600e3) });
  ok('a stream whose end has passed is a replay', r.state === 'ended');
  const lst = await call('list', null, 'GET');
  ok('the list shows channels, streams and whether a key is set', lst.status === 200 && lst.channels.length === 1 && lst.streams.length >= 7 && lst.has_key === false);

  // ---- "Nine Mornings": live + upcoming + replays, in that order
  const res = await S.lookup('nine mornings', { db, now: realNow });
  ok('live streams come first, from YouTube and Facebook', res.live.some((s) => /Stubbs/.test(s.title)), JSON.stringify(res.live.map((s) => s.title)));
  ok('upcoming ones are listed', res.upcoming.some((s) => /Sandy Bay/.test(s.title)));
  ok('past streams are listed as replays', res.past.some((s) => /Troumaca/.test(s.title)) && res.past.some((s) => /2025 replay/.test(s.title)), JSON.stringify(res.past.map((s) => s.title)));
  ok('streams about something else are not mixed in', ![...res.live, ...res.upcoming, ...res.past].some((s) => /Cricket/.test(s.title)));
  const text = S.describeForModel(res);
  ok('the text for the model has the real links and the order', /LIVE NOW/.test(text) && text.indexOf('LIVE NOW') < text.indexOf('Coming up') && text.indexOf('Coming up') < text.indexOf('Replay') && text.includes('https://www.facebook.com/stubbs/videos/123') && /Never invent/.test(text));
  const gen = await S.lookup('what is live right now?', { db, now: realNow });
  ok('"what is live" lists live and upcoming only, no replays', gen.live.length >= 1 && gen.past.length === 0);
  const none = await S.lookup('moonwalk festival', { db, now: realNow });
  ok('nothing found says so and does not invent', none.total === 0 && /do not guess or invent/.test(S.describeForModel(none)));
  T.live_streams.find((s) => /Stubbs/.test(s.title)).status = 'hidden';
  ok('hidden streams are never shown', !(await S.lookup('stubbs', { db, now: realNow })).total);
  ok('a hand-added stream with a start but no end is live for 4 hours, then a replay', S.stateNow({ source: 'admin', live_state: 'upcoming', starts_at: iso(-1 * 3600e3) }, realNow) === 'live' && S.stateNow({ source: 'admin', live_state: 'upcoming', starts_at: iso(-5 * 3600e3) }, realNow) === 'ended');

  // ---- admin actions
  const s1 = T.live_streams.find((s) => /Sandy Bay/.test(s.title));
  await call('update_stream', { id: s1.id, live_state: 'ended' });
  ok('"End now" makes it a replay and stamps the end', s1.live_state === 'ended' && !!s1.ends_at);
  ok('bad status is refused', (await call('update_stream', { id: s1.id, status: 'zzz' })).status === 400);
  await call('delete_stream', { id: s1.id }); ok('delete works', !T.live_streams.includes(s1));
  ok('a channel can be added from an address', (await call('add_channel', { input: 'https://www.youtube.com/@APISVG', name: 'APIS' })).status === 200 && T.stream_channels.some((c) => c.handle === '@APISVG' && c.auto_publish === true));
  ok('the same channel twice is refused', (await call('add_channel', { input: '@APISVG' })).status === 409);
  ok('a nonsense channel is refused', (await call('add_channel', { input: '!!!' })).status === 400);
  const ch = T.stream_channels.find((c) => c.handle === '@APISVG');
  await call('update_channel', { id: ch.id, auto_publish: false, active: false }); ok('a channel can require approval and be paused', ch.auto_publish === false && ch.active === false);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed:', e.stack); process.exit(1); });
