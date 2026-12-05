// Reads a link for the Pull Check, safely. It never opens private or internal addresses.
// What it can read: a direct photo link, the public caption/poster/thumbnail of a YouTube, TikTok or Vimeo post, and the public headline and summary of an ordinary web page.
// What it cannot do: watch or hear a video or audio recording, or open posts that need a login.
const dns = require('dns').promises;
const https = require('https');
const net = require('net');

const MAX_URL = 500;
const UA = 'Mozilla/5.0 (compatible; AVA-PullCheck/1.0; +https://askvincy.com)';

// ---- which addresses are never allowed
function isPrivateIp(ip) {
  if (typeof ip !== 'string') return true;
  const v4mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4mapped) ip = v4mapped[1];
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff') || x.startsWith('2001:db8');
  }
  return true; // not an address at all
}

// ---- which links are allowed
function parseUrl(raw) {
  if (typeof raw !== 'string') return { error: 'That is not a link.' };
  const s = raw.trim();
  if (!s || s.length > MAX_URL) return { error: 'That link is empty or too long.' };
  let u; try { u = new URL(s); } catch { return { error: 'That does not look like a web link.' }; }
  if (u.protocol !== 'https:') return { error: 'Only https links can be checked.' };
  if (u.username || u.password) return { error: 'That link cannot be used.' };
  if (u.port && u.port !== '443') return { error: 'That link cannot be used.' };
  const h = u.hostname.toLowerCase();
  if (net.isIP(h) || net.isIP(h.replace(/^\[|\]$/g, ''))) return { error: 'Links to numeric addresses cannot be checked.' };
  if (!h.includes('.') || /\.(local|localhost|internal|lan|home|corp|intranet)$/.test(h)) return { error: 'That link cannot be used.' };
  return { url: u };
}

// ---- one safe GET: validates the address before connecting, pins the connection to it, re-checks every redirect
const realIo = {
  lookup: async host => dns.lookup(host, { all: true }),
  request: (opts, cb) => https.request(opts, cb),
};

async function safeGet(rawUrl, { maxBytesFor, timeoutMs = 6000, hops = 0, io = realIo } = {}) {
  const p = parseUrl(rawUrl); if (p.error) throw new Error(p.error);
  const u = p.url;
  let addrs; try { addrs = await io.lookup(u.hostname); } catch { throw new Error('That site could not be found.'); }
  if (!addrs || !addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('That link cannot be used.');
  const pin = addrs[0];
  return new Promise((resolve, reject) => {
    let done = false; const fin = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
    const req = io.request({
      protocol: 'https:', host: u.hostname, servername: u.hostname, port: 443, method: 'GET', path: u.pathname + u.search,
      headers: { 'User-Agent': UA, 'Accept': '*/*', 'Accept-Language': 'en' },
      lookup: (h, o, cb) => (o && o.all ? cb(null, [{ address: pin.address, family: pin.family }]) : cb(null, pin.address, pin.family)),
    }, res => {
      const status = res.statusCode, headers = res.headers || {};
      if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
        res.resume();
        if (hops >= 3) return fin(reject, new Error('That link goes through too many redirects.'));
        let next; try { next = new URL(headers.location, u).toString(); } catch { return fin(reject, new Error('That link could not be followed.')); }
        return safeGet(next, { maxBytesFor, timeoutMs, hops: hops + 1, io }).then(r => fin(resolve, r), e => fin(reject, e));
      }
      const max = Math.max(0, maxBytesFor ? maxBytesFor(status, headers) : 300000);
      if (!max) { res.destroy(); return fin(resolve, { status, headers, body: Buffer.alloc(0), finalUrl: u.toString(), skipped: true }); }
      const chunks = []; let n = 0;
      res.on('data', c => { n += c.length; if (n > max) { res.destroy(); return fin(resolve, { status, headers, body: Buffer.concat(chunks), finalUrl: u.toString(), truncated: true }); } chunks.push(c); });
      res.on('end', () => fin(resolve, { status, headers, body: Buffer.concat(chunks), finalUrl: u.toString() }));
      res.on('error', () => fin(reject, new Error('That link stopped answering.')));
    });
    const timer = setTimeout(() => { req.destroy(); fin(reject, new Error('That link took too long to answer.')); }, timeoutMs);
    req.on('error', () => fin(reject, new Error('That link could not be opened.')));
    req.end();
  });
}

// ---- reading what came back
const decode = s => String(s || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|#39);/gi, (m, e) => {
  const t = e.toLowerCase();
  if (t === 'amp') return '&'; if (t === 'lt') return '<'; if (t === 'gt') return '>'; if (t === 'quot') return '"'; if (t === 'apos' || t === '#39') return "'";
  const code = t[1] === 'x' ? parseInt(t.slice(2), 16) : parseInt(t.slice(1), 10);
  return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
});
const clip = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);

function metaTags(html) {
  const out = {};
  const re = /<meta\s+[^>]*>/gi; let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const k = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag), c = /content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i.exec(tag);
    if (k && c) { const key = k[1].toLowerCase(); if (!(key in out)) out[key] = decode(c[1] !== undefined ? c[1] : c[2]); }
  }
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html); if (t) out._title = decode(t[1]);
  return out;
}

const LOGIN_WALL = /^(log in|login|sign in|facebook|instagram|tiktok - make your day|just a moment|access denied|attention required)/i;

const OEMBED = [
  { re: /(^|\.)youtube\.com$|^youtu\.be$/, site: 'YouTube', url: u => 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(u) },
  { re: /(^|\.)tiktok\.com$/, site: 'TikTok', url: u => 'https://www.tiktok.com/oembed?url=' + encodeURIComponent(u) },
  { re: /(^|\.)vimeo\.com$/, site: 'Vimeo', url: u => 'https://vimeo.com/api/oembed.json?url=' + encodeURIComponent(u) },
];
const SOCIAL = /(^|\.)(facebook\.com|fb\.watch|fb\.com|instagram\.com|x\.com|twitter\.com|threads\.net)$/;

async function thumb(url, get) {
  if (!url) return null;
  try {
    const r = await get(url, { maxBytesFor: (s, h) => (s === 200 && /^image\/(jpeg|png|webp|gif)/i.test(h['content-type'] || '') ? 2 * 1024 * 1024 : 0), timeoutMs: 5000 });
    const ct = ((r.headers['content-type'] || '').match(/^image\/(jpeg|png|webp|gif)/i) || [])[0];
    if (r.status !== 200 || !ct || !r.body.length || r.truncated) return null;
    return { media_type: ct.toLowerCase(), data: r.body.toString('base64') };
  } catch { return null; }
}

// Returns { ok:true, kind, site, title, author, description, image, limits } or { ok:false, reason }
async function resolveLink(raw, get = safeGet) {
  const p = parseUrl(raw); if (p.error) return { ok: false, reason: p.error };
  const u = p.url, host = u.hostname.toLowerCase(), link = u.toString();
  try {
    // 1. known video sites that publish public details
    const known = OEMBED.find(o => o.re.test(host));
    if (known) {
      const r = await get(known.url(link), { maxBytesFor: s => (s === 200 ? 100000 : 0), timeoutMs: 5000 });
      let j = null; if (r.status === 200) { try { j = JSON.parse(r.body.toString('utf8')); } catch {} }
      if (!j) return { ok: false, reason: `AVA couldn't read that ${known.site} link. It may be private, removed or not a post.` };
      const image = await thumb(j.thumbnail_url, get);
      return { ok: true, kind: 'video-post', site: known.site, title: clip(decode(j.title), 400), author: clip(decode(j.author_name), 120), description: '', image,
        limits: `Based on the public title and thumbnail only. AVA has not watched or heard this ${known.site} video.` };
    }
    // 2. anything else: look at what comes back
    const r = await get(link, { maxBytesFor: (s, h) => {
      const ct = String(h['content-type'] || '').toLowerCase();
      if (s !== 200) return 0;
      if (/^image\/(jpeg|png|webp|gif)/.test(ct)) return 4 * 1024 * 1024;
      if (/^text\/html|^application\/xhtml/.test(ct)) return 300000;
      return 0;
    }, timeoutMs: 6000 });
    const ct = String(r.headers['content-type'] || '').toLowerCase();
    if (r.status !== 200) return { ok: false, reason: SOCIAL.test(host) ? "AVA couldn't open that post. Posts on Facebook, Instagram and X are often private or need a login." : `AVA couldn't open that link (the site answered ${r.status}).` };
    if (/^image\/(jpeg|png|webp|gif)/.test(ct)) {
      if (r.truncated || !r.body.length) return { ok: false, reason: 'That picture is too big to check. Try a smaller one, or add a screenshot.' };
      return { ok: true, kind: 'image', site: host.replace(/^www\./, ''), title: '', author: '', description: '', image: { media_type: ct.match(/^image\/(jpeg|png|webp|gif)/)[0], data: r.body.toString('base64') }, limits: '' };
    }
    if (/^video\/|^audio\//.test(ct) || /\.(mp4|mov|webm|mkv|mp3|m4a|wav|ogg|aac)$/i.test(u.pathname)) {
      return { ok: false, media: true, reason: "That link is an audio or video file. AVA can't play audio or video yet. Add a screenshot or paste the caption instead." };
    }
    if (!/^text\/html|^application\/xhtml/.test(ct)) return { ok: false, reason: "AVA can't read that kind of link. Try a photo link or a web page." };
    const meta = metaTags(r.body.toString('utf8'));
    const title = clip(meta['og:title'] || meta['twitter:title'] || meta._title, 400), description = clip(meta['og:description'] || meta['twitter:description'] || meta.description, 1200);
    if (!title || LOGIN_WALL.test(title)) return { ok: false, reason: SOCIAL.test(host) ? "AVA couldn't open that post. Posts on Facebook, Instagram and X are often private or need a login. Paste the text or add a screenshot." : "AVA couldn't find anything to read on that page." };
    const image = await thumb(meta['og:image'] || meta['twitter:image'], get);
    const video = /video/.test(String(meta['og:type'] || '')) || SOCIAL.test(host);
    return { ok: true, kind: video ? 'video-post' : 'page', site: clip(meta['og:site_name'], 80) || host.replace(/^www\./, ''), title, author: clip(meta['article:author'] || meta.author, 120), description, image,
      limits: video ? 'Based on the public caption and thumbnail only. AVA has not watched or heard the video.' : "Based on the page's public headline and summary only. AVA has not read the whole article." };
  } catch (e) { return { ok: false, reason: e && e.message ? e.message : "AVA couldn't open that link." }; }
}

module.exports = { isPrivateIp, parseUrl, safeGet, metaTags, resolveLink };
