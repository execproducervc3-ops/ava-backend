// Green Lane browser smoke test: the real page, a stubbed backend, fixture manifests through the interface.
// Run: NODE_PATH=$(npm root -g) node tools/ui-smoke/ui-smoke.cjs   (needs playwright + chromium, and xmllint)
const http = require('http'), fs = require('fs'), path = require('path'), cp = require('child_process');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..', '..'), PUB = path.join(ROOT, 'public'), FIX = path.join(ROOT, 'tests', 'fixtures');
let pass = 0, fail = 0; const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log((c ? 'ok   ' : 'FAIL ') + n + (c || !i ? '' : ' — ' + i)); };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.mp4': 'video/mp4' };
const srv = http.createServer((q, r) => { const u = decodeURIComponent(q.url.split('?')[0]); let f = path.join(PUB, u); if (!f.startsWith(PUB)) { r.writeHead(403); return r.end(); } if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); if (!fs.existsSync(f)) { r.writeHead(404); return r.end('no'); } r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); });
(async () => {
  await new Promise(r => srv.listen(0, r)); const base = 'http://localhost:' + srv.address().port;
  const b = await chromium.launch();
  for (const [label, vp] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 800 }]]) {
    const ctx = await b.newContext({ viewport: vp, serviceWorkers: 'block', acceptDownloads: true });
    const page = await ctx.newPage(); const errs = [], bad = [];
    page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
    page.on('response', r => { if (r.status() >= 400 && !/\.netlify/.test(r.url())) bad.push(r.status() + ' ' + r.url()); });
    await ctx.route('**/.netlify/functions/**', r => { const a = new URL(r.request().url()).searchParams.get('action');
      const body = a === 'login' ? { ok: true, who: { name: 'Test Broker', orgName: 'Test Co', role: 'owner', email: 'owner', plan: 'owner' }, trial: null } : { ok: true, entries: [], rates: {}, credits: 0 };
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); });
    await ctx.addInitScript(() => { try { localStorage.setItem('gl.session', 'stub'); } catch (e) {} });
    await page.goto(base + '/greenlane/', { waitUntil: 'load' }); await page.waitForTimeout(800);
    ok(`[${label}] page loads and signs in (stub)`, await page.isVisible('#nav'));
    await page.click('#tBat'); ok(`[${label}] Batches tab opens`, await page.isVisible('#batch'));
    // import the degroupage fixture
    await page.setInputFiles('#bXmlFile', path.join(FIX, 'manifest-degroupage.xml')); await page.waitForTimeout(800);
    const st = await page.textContent('#bState'); ok(`[${label}] degroupage fixture imports`, /waybill\(s\) from/.test(st), st);
    // build the degroupage again from what was imported
    await page.evaluate(() => { document.querySelector('#bDegBox').open = true; });
    await page.fill('#bDegMaster', 'MAEU123456'); await page.fill('#bDegOffice', 'vcktn'); await page.fill('#bDegDate', '2026-12-06');
    const dl = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
    await page.click('#bDegGo'); const d = await dl; const msg = await page.textContent('#bDegMsg');
    if (d) { const f = `/tmp/ui-smoke-${label}.xml`; await d.saveAs(f);
      const v = cp.spawnSync('xmllint', ['--noout', '--schema', path.join(FIX, 'Awbolds-SVG.xsd'), f], { encoding: 'utf8' });
      ok(`[${label}] downloaded Awbolds validates against the XSD`, v.status === 0, (v.stderr || '').slice(0, 200)); }
    else ok(`[${label}] degroupage downloaded`, false, msg);
    // full-cargo fixture imports too
    await page.setInputFiles('#bXmlFile', path.join(FIX, 'manifest-full-cargo.xml')); await page.waitForTimeout(800);
    ok(`[${label}] full-cargo fixture imports`, /waybill\(s\) from/.test(await page.textContent('#bState')), await page.textContent('#bState'));
    // a cut-off file is refused with a clear message
    const cut = fs.readFileSync(path.join(FIX, 'manifest-degroupage.xml'), 'utf8'); const cutf = '/tmp/ui-cut.xml'; fs.writeFileSync(cutf, cut.slice(0, Math.floor(cut.length * 0.6)));
    await page.setInputFiles('#bXmlFile', cutf); await page.waitForTimeout(800);
    const txt = await page.evaluate(() => document.body.innerText); ok(`[${label}] cut-off file is flagged`, /cut off/i.test(txt));
    // no horizontal overflow on the phone
    if (label === 'phone') { const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]); ok('[phone] no sideways scrolling', w[0] <= w[1] + 2, w.join('>')); }
    ok(`[${label}] no console/page errors`, errs.length === 0, errs.slice(0, 3).join(' | '));
    ok(`[${label}] no missing local files`, bad.length === 0, bad.slice(0, 3).join(' | '));
    await ctx.close();
  }
  // offline: after load, drop the network and make sure the page does not crash
  const ctx = await b.newContext({ serviceWorkers: 'block' }); const page = await ctx.newPage(); const errs = []; page.on('pageerror', e => errs.push(e.message));
  await ctx.route('**/.netlify/functions/**', r => r.abort('internetdisconnected')); await ctx.addInitScript(() => { try { localStorage.setItem('gl.session', 'stub'); } catch (e) {} });
  await page.goto(base + '/greenlane/'); await page.waitForTimeout(1000);
  ok('[offline, no licence] page shows a clear message, no crash', errs.length === 0 && (await page.evaluate(() => document.body.innerText)).length > 50, errs.join('|'));
  await b.close(); srv.close(); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('CRASH', e.message); process.exit(1); });
