// Pull Check link reader: private addresses, allowed links, redirects, size caps, what it reads from each kind of link. No network.
const L = require('../netlify/functions/pull-check-link.js');
const { EventEmitter } = require('events');
let pass = 0, fail = 0; const fails = [];
const ok = (n, c, info = '') => { c ? pass++ : (fail++, fails.push(n + (info ? ' — ' + info : ''))); };

// ---- addresses
for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', 'not-an-ip', undefined])
  ok('blocked address ' + ip, L.isPrivateIp(ip) === true);
for (const ip of ['8.8.8.8', '142.250.80.46', '172.32.0.1', '172.15.0.1', '100.63.0.1', '2606:4700::6810:85e5', '::ffff:8.8.8.8'])
  ok('public address ' + ip, L.isPrivateIp(ip) === false);

// ---- links
const bad = ['http://example.com/x', 'ftp://example.com', 'https://127.0.0.1/', 'https://[::1]/', 'https://10.0.0.1/a', 'https://2130706433/', 'https://user:pw@example.com/', 'https://example.com:8080/', 'https://localhost/', 'https://intranet/', 'https://printer.local/', 'https://metadata.google.internal/', 'javascript:alert(1)', 'not a link', '', 'https://example.com/' + 'a'.repeat(600)];
for (const b of bad) ok('refused link ' + b.slice(0, 40), !!L.parseUrl(b).error);
ok('normal https link accepted', !!L.parseUrl('https://www.youtube.com/watch?v=abc').url);
ok('explicit 443 accepted', !!L.parseUrl('https://example.com:443/x').url);

// ---- a fake network for safeGet
function fakeIo(sites, log = []) {
  return {
    lookup: async h => { if (!(h in sites)) throw new Error('nx'); return sites[h].ips.map(a => ({ address: a, family: a.includes(':') ? 6 : 4 })); },
    request: (opts, cb) => {
      log.push(opts.host + opts.path); const req = new EventEmitter();
      req.destroy = () => {}; req.end = () => {
        const site = sites[opts.host], r = (site.routes || {})[opts.path] || { status: 404, headers: {}, body: '' };
        const res = new EventEmitter(); res.statusCode = r.status; res.headers = r.headers || {}; res.resume = () => {}; res.destroy = () => { res.destroyed = true; };
        setImmediate(() => { cb(res); setImmediate(() => { const b = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body || ''); const step = 1000; for (let i = 0; i < b.length && !res.destroyed; i += step) res.emit('data', b.subarray(i, i + step)); if (!res.destroyed) res.emit('end'); }); });
      };
      req.pinned = opts.lookup; return req;
    },
  };
}
const html = (title, extra = '') => `<html><head><title>${title}</title>${extra}</head><body>x</body></html>`;
const PNG = Buffer.from('89504e470d0a1a0a' + '00'.repeat(300), 'hex');

(async () => {
  const log = [];
  const io = fakeIo({
    'good.example': { ips: ['93.184.216.34'], routes: { '/page': { status: 200, headers: { 'content-type': 'text/html' }, body: html('Fallback', '<meta property="og:title" content="Big &amp; bold headline"><meta content="A short summary" property="og:description"><meta property="og:site_name" content="Example News"><meta property="og:image" content="https://img.example/pic.png">') },
      '/photo.png': { status: 200, headers: { 'content-type': 'image/png' }, body: PNG }, '/clip.mp4': { status: 200, headers: { 'content-type': 'video/mp4' }, body: 'x'.repeat(5000) },
      '/clip': { status: 200, headers: { 'content-type': 'application/octet-stream' }, body: 'x' }, '/go': { status: 302, headers: { location: '/page' } }, '/loop': { status: 302, headers: { location: '/loop2' } }, '/loop2': { status: 302, headers: { location: '/loop3' } }, '/loop3': { status: 302, headers: { location: '/loop4' } }, '/loop4': { status: 302, headers: { location: '/loop5' } },
      '/huge.png': { status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.alloc(5 * 1024 * 1024) }, '/hugehtml': { status: 200, headers: { 'content-type': 'text/html' }, body: html('Big') + 'x'.repeat(400000) },
      '/to-private': { status: 302, headers: { location: 'https://internal.example/secret' } }, '/to-http': { status: 302, headers: { location: 'http://good.example/page' } } } },
    'img.example': { ips: ['93.184.216.35'], routes: { '/pic.png': { status: 200, headers: { 'content-type': 'image/png' }, body: PNG } } },
    'internal.example': { ips: ['10.0.0.5'], routes: { '/secret': { status: 200, headers: { 'content-type': 'text/html' }, body: html('SECRET') } } },
    'mixed.example': { ips: ['93.184.216.40', '192.168.0.9'], routes: {} },
    'www.youtube.com': { ips: ['142.250.80.46'], routes: {} }, 'www.tiktok.com': { ips: ['23.45.67.89'], routes: {} },
    'www.facebook.com': { ips: ['157.240.1.35'], routes: { '/some/post': { status: 200, headers: { 'content-type': 'text/html' }, body: html('Log in to Facebook') } } },
  }, log);
  const get = (u, o = {}) => L.safeGet(u, { ...o, io });
  const err = async p => { try { await p; return null; } catch (e) { return e.message; } };

  // safeGet
  ok('plain page fetched', (await get('https://good.example/page')).status === 200);
  ok('redirect followed', (await get('https://good.example/go')).finalUrl === 'https://good.example/page');
  ok('too many redirects stopped', /redirects/.test(await err(get('https://good.example/loop'))));
  ok('redirect to a private address refused', /cannot be used/.test(await err(get('https://good.example/to-private'))));
  ok('redirect to http refused', /https/.test(await err(get('https://good.example/to-http'))));
  ok('private address refused before any request', /cannot be used/.test(await err(get('https://internal.example/secret'))) && !log.some(x => x.startsWith('internal.example')));
  ok('mixed public+private answers refused', /cannot be used/.test(await err(get('https://mixed.example/'))));
  ok('unknown site refused', /could not be found/.test(await err(get('https://nowhere.example/'))));
  const big = await get('https://good.example/huge.png', { maxBytesFor: () => 4 * 1024 * 1024 }); ok('size cap stops the download', big.truncated === true && big.body.length <= 4 * 1024 * 1024);
  const skip = await get('https://good.example/clip.mp4', { maxBytesFor: () => 0 }); ok('skipped body not read', skip.skipped === true && skip.body.length === 0);

  // meta tags
  const m = L.metaTags('<meta property="og:title" content="A &amp; B"><meta content=\'it&#39;s\' name="description"><title> T </title>');
  ok('og title decoded', m['og:title'] === 'A & B'); ok('single quotes and reversed order read', m.description === "it's"); ok('title read', m._title.trim() === 'T');

  // resolveLink
  let r = await L.resolveLink('https://good.example/page', get);
  ok('page: headline, summary, site', r.ok && r.kind === 'page' && r.title === 'Big & bold headline' && r.description === 'A short summary' && r.site === 'Example News', JSON.stringify(r));
  ok('page: thumbnail picked up', r.image && r.image.media_type === 'image/png' && r.image.data.length > 100);
  ok('page: says it has not read the whole article', /not read the whole article/.test(r.limits));
  r = await L.resolveLink('https://good.example/photo.png', get);
  ok('photo link becomes an image', r.ok && r.kind === 'image' && r.image.media_type === 'image/png' && r.limits === '');
  r = await L.resolveLink('https://good.example/clip.mp4', get);
  ok('video file link: honest refusal', r.ok === false && r.media === true && /can't play audio or video/.test(r.reason));
  r = await L.resolveLink('https://good.example/clip', get);
  ok('unknown file type refused', r.ok === false);
  r = await L.resolveLink('https://good.example/huge.png', get);
  ok('oversize photo refused kindly', r.ok === false && /too big/.test(r.reason));
  r = await L.resolveLink('https://www.facebook.com/some/post', get);
  ok('facebook login wall: honest refusal', r.ok === false && /private or need a login/.test(r.reason));
  r = await L.resolveLink('https://internal.example/secret', get);
  ok('private site refused', r.ok === false && !/SECRET/.test(JSON.stringify(r)));
  r = await L.resolveLink('http://good.example/page', get); ok('http link refused', r.ok === false);

  // oEmbed sites
  io.request.bind(io);
  const oe = (host, route, j) => { const x = fakeIo({ [host]: { ips: ['142.250.80.46'], routes: { [route]: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(j) } } }, 'i.ytimg.com': { ips: ['142.250.80.50'], routes: { '/t.png': { status: 200, headers: { 'content-type': 'image/png' }, body: PNG } } } }); return (u, o) => L.safeGet(u, { ...o, io: x }); };
  r = await L.resolveLink('https://www.youtube.com/watch?v=abc', oe('www.youtube.com', '/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabc', { title: 'Shocking <b>truth</b>', author_name: 'Some Channel', thumbnail_url: 'https://i.ytimg.com/t.png' }));
  ok('youtube: title, channel, thumbnail', r.ok && r.kind === 'video-post' && r.site === 'YouTube' && r.author === 'Some Channel' && r.image, JSON.stringify(r).slice(0, 200));
  ok('youtube: says it has not watched', /not watched or heard this YouTube video/.test(r.limits));
  r = await L.resolveLink('https://www.youtube.com/watch?v=zzz', fakeIoGet404());
  ok('youtube not found: honest refusal', r.ok === false && /private, removed or not a post/.test(r.reason));
  function fakeIoGet404() { const x = fakeIo({ 'www.youtube.com': { ips: ['142.250.80.46'], routes: {} } }); return (u, o) => L.safeGet(u, { ...o, io: x }); }

  console.log(fail ? 'FAIL ' + fail + '/' + (pass + fail) + '\n - ' + fails.join('\n - ') : 'pull-check-link: all ' + pass + ' passed');
  process.exit(fail ? 1 : 0);
})();
