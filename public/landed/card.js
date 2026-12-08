// Landed price cards, drawn with Event Pal's graphics engine.
// The shop's look is read once from its logo or one of its posts, the same way Event Pal reads a promoter's
// flyer: the browser finds the colours, the reader says which colour plays which part, the nearest typeface
// and where the logo is, and the browser cuts the logo out. The look is kept on this phone (no account).
// Each card is then drawn on a 1080 x 1350 canvas (the size Instagram and WhatsApp status use) and saved or
// shared as a picture. The card shows the vendor's price only: never the landed cost or the markup.
(function () {
  'use strict';
  const W = 1080, HP = 1350, HS = 1920;   // Post (4:5) and Story / Status (9:16)
  const FONTS = ['Anton', 'Bebas Neue', 'Oswald', 'Archivo Black', 'Bricolage Grotesque', 'Montserrat', 'Poppins',
    'Playfair Display', 'Abril Fatface', 'Bungee', 'Righteous', 'Permanent Marker', 'Pacifico', 'Lobster'];
  const WEIGHT = { 'Montserrat': 900, 'Poppins': 800, 'Playfair Display': 900, 'Bricolage Grotesque': 800, 'Oswald': 700 };
  const SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', 'One size'];
  const KEY = 'landed.shop';
  const DEFAULT_LOOK = { bg: '#15211B', main: '#F5B82E', accent: '#2EC4B6', ink: '#FFFFFF', font: 'Anton', stripes: false };

  // ------------------------------------------------------------------ colours (Event Pal's helpers)
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lum = (h) => { const c = rgb(h).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const onColour = (bgc, ...opts) => opts.reduce((best, o) => (contrast(bgc, o) > contrast(bgc, best) ? o : best), '#111111');
  const hx = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const rgbA = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const sat = (h) => { const [r, g, b] = rgb(h), mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx ? (mx - mn) / mx : 0; };
  const near = (h, P) => (P.length ? P.reduce((b, p) => (d2(rgbA(p), rgbA(h)) < d2(rgbA(b), rgbA(h)) ? p : b), P[0]) : h);
  const mix = (a, b, t) => hx(rgbA(a).map((v, i) => v * (1 - t) + rgbA(b)[i] * t));
  const isHex = (v) => /^#[0-9A-F]{6}$/i.test(v || '');

  // the picture's colours: k-means on a small copy, most used first
  function palette(canvas, k = 8) {
    const w = 80, h = Math.max(1, Math.round(canvas.height * 80 / canvas.width)), c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.drawImage(canvas, 0, 0, w, h); const d = g.getImageData(0, 0, w, h).data, px = [];
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) px.push([d[i], d[i + 1], d[i + 2]]);
    if (!px.length) return [];
    let cent = [px[Math.floor(px.length / 2)]];
    while (cent.length < k) { let best = null, bd = -1; for (let i = 0; i < px.length; i += 7) { const m = Math.min(...cent.map((x) => d2(x, px[i]))); if (m > bd) { bd = m; best = px[i]; } } if (bd < 200) break; cent.push(best); }
    let n = [];
    for (let it = 0; it < 10; it++) {
      const sum = cent.map(() => [0, 0, 0]); n = cent.map(() => 0);
      for (const p of px) { let j = 0, b = Infinity; cent.forEach((x, i) => { const v = d2(x, p); if (v < b) { b = v; j = i; } }); sum[j][0] += p[0]; sum[j][1] += p[1]; sum[j][2] += p[2]; n[j]++; }
      cent = cent.map((x, i) => (n[i] ? sum[i].map((v) => v / n[i]) : x));
    }
    const cl = cent.map((x, i) => ({ x, n: n[i] })).filter((o) => o.n > px.length * 0.012).sort((a, b) => b.n - a.n), out = [];
    for (const o of cl) { const same = out.find((q) => d2(q.x, o.x) < 24 * 24 * 3); if (same) same.n += o.n; else out.push({ ...o }); }
    return out.slice(0, 6).map((o) => hx(o.x));
  }
  // which colour plays which part: the reader's choice, kept to the picture's own colours; or a best guess
  function roles(P, ai) {
    const r = {};
    r.bg = ai && ai.bg ? near(ai.bg, P) : (P.slice().sort((a, b) => lum(a) - lum(b))[0] || DEFAULT_LOOK.bg);
    const rest = P.filter((p) => p !== r.bg).sort((a, b) => sat(b) - sat(a));
    r.main = ai && ai.main ? near(ai.main, P) : (rest.find((p) => contrast(p, r.bg) >= 2) || rest[0] || DEFAULT_LOOK.main);
    if (r.main === r.bg) r.main = rest[0] || DEFAULT_LOOK.main;
    r.accent = ai && ai.accent ? near(ai.accent, P) : (rest.find((p) => p !== r.main) || r.main);
    const inkOpts = [ai && ai.ink, ...P, '#FFFFFF', '#111111'].filter(Boolean);
    r.ink = ai && ai.ink && contrast(ai.ink, r.bg) >= 3 ? ai.ink : inkOpts.reduce((b, o) => (contrast(o, r.bg) > contrast(b, r.bg) ? o : b), '#FFFFFF');
    return r;
  }
  // cut a box out of a picture; clear a flat background by filling in from the edges
  function cutOut(canvas, box, plain, max = 600) {
    const [x0, y0, x1, y1] = box, pad = 0.01;
    const sx = Math.max(0, Math.floor((x0 - pad) * canvas.width)), sy = Math.max(0, Math.floor((y0 - pad) * canvas.height));
    const sw = Math.min(canvas.width - sx, Math.ceil((x1 - x0 + pad * 2) * canvas.width)), sh = Math.min(canvas.height - sy, Math.ceil((y1 - y0 + pad * 2) * canvas.height));
    const s = Math.min(1, max / Math.max(sw, sh)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(sw * s)); c.height = Math.max(1, Math.round(sh * s));
    const g = c.getContext('2d'); g.drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
    if (plain) {
      const im = g.getImageData(0, 0, c.width, c.height), d = im.data, Wd = c.width, Hd = c.height, seen = new Uint8Array(Wd * Hd), st = [];
      const at = (i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]];
      const edge = []; for (let x = 0; x < Wd; x++) edge.push(x, (Hd - 1) * Wd + x); for (let y = 0; y < Hd; y++) edge.push(y * Wd, y * Wd + Wd - 1);
      const ref = edge.reduce((a, i) => { const p = at(i); return [a[0] + p[0], a[1] + p[1], a[2] + p[2]]; }, [0, 0, 0]).map((v) => v / edge.length);
      for (const i of edge) if (d2(at(i), ref) < 45 * 45) st.push(i);
      while (st.length) {
        const i = st.pop(); if (seen[i]) continue; seen[i] = 1; if (d2(at(i), ref) >= 45 * 45) continue; d[i * 4 + 3] = 0;
        const x = i % Wd, y = (i / Wd) | 0; if (x > 0) st.push(i - 1); if (x < Wd - 1) st.push(i + 1); if (y > 0) st.push(i - Wd); if (y < Hd - 1) st.push(i + Wd);
      }
      g.putImageData(im, 0, 0);
      // trim the now see-through margins
      let x0 = Wd, y0 = Hd, x1 = -1, y1 = -1;
      for (let y = 0; y < Hd; y++) for (let x = 0; x < Wd; x++) if (d[(y * Wd + x) * 4 + 3] > 16) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 >= x0 && y1 >= y0 && (x1 - x0 + 1 < Wd || y1 - y0 + 1 < Hd)) {
        const t = document.createElement('canvas'); t.width = x1 - x0 + 1; t.height = y1 - y0 + 1; t.getContext('2d').drawImage(c, x0, y0, t.width, t.height, 0, 0, t.width, t.height); return t;
      }
    }
    return c;
  }

  // ------------------------------------------------------------------ fonts
  const fontLinks = new Set();
  function fontHref(f) { return `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f).replace(/%20/g, '+')}${WEIGHT[f] ? `:wght@${WEIGHT[f]}` : ''}&display=swap`; }
  async function loadFont(f) {
    const h = fontHref(f);
    if (!fontLinks.has(h)) { fontLinks.add(h); const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = h; document.head.appendChild(l); await new Promise((ok) => { l.onload = ok; l.onerror = ok; setTimeout(ok, 4000); }); }
    try { await Promise.race([document.fonts.load(`${WEIGHT[f] || 400} 60px "${f}"`, 'EC$0'), new Promise((ok) => setTimeout(ok, 4000))]); } catch (e) { /* draws with a fallback */ }
  }
  const fontCss = (f, px) => `${WEIGHT[f] || 400} ${px}px "${f}", Inter, sans-serif`;

  // ------------------------------------------------------------------ the shop, kept on this phone
  function loadShop() {
    try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.look) return s; } catch (e) { /* none yet */ }
    return { name: '', whatsapp: '', handle: '', tag: 'New in', layout: 'centre', look: { ...DEFAULT_LOOK }, logo: null };
  }
  function saveShop() { try { localStorage.setItem(KEY, JSON.stringify(shop)); } catch (e) { try { localStorage.setItem(KEY, JSON.stringify({ ...shop, logo: null })); } catch (e2) { /* full */ } } }

  // ------------------------------------------------------------------ pictures
  const loadImg = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('That picture couldn\'t be opened.')); i.src = src; });
  function fit(img, max) {
    const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, s = Math.min(1, max / Math.max(w, h));
    const c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c;
  }
  const flat = (c) => { const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; const g = o.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, o.width, o.height); g.drawImage(c, 0, 0); return o; };

  // the colour round a picture's edge, and whether it's one flat colour (then the panel takes that colour,
  // so a screenshot's own background doesn't show as a box)
  function edgeColour(img) {
    const c = document.createElement('canvas'), w = 60, h = Math.max(1, Math.round(60 * img.height / img.width)); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h); const d = g.getImageData(0, 0, w, h).data, px = [];
    const at = (x, y) => { const i = (y * w + x) * 4; return d[i + 3] > 128 ? [d[i], d[i + 1], d[i + 2]] : null; };
    for (let x = 0; x < w; x++) px.push(at(x, 0), at(x, h - 1)); for (let y = 0; y < h; y++) px.push(at(0, y), at(w - 1, y));
    const ok = px.filter(Boolean); if (ok.length < px.length * 0.6) return null;   // mostly see-through: no flat edge
    const avg = [0, 1, 2].map((k) => ok.reduce((s, p) => s + p[k], 0) / ok.length);
    const flatEdge = ok.filter((p) => d2(p, avg) < 30 * 30).length > ok.length * 0.85;
    return flatEdge ? hx(avg) : null;
  }
  // a real photo (a try-on, a model shot): edges mostly opaque and not one flat colour. Those fill their area;
  // a cut-out or a product on a plain background stays whole.
  function isPhoto(img) {
    if (!img) return false;
    const c = document.createElement('canvas'), w = 60, h = Math.max(1, Math.round(60 * img.height / img.width)); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h); const d = g.getImageData(0, 0, w, h).data; let op = 0, n = 0;
    for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { n++; if (d[(y * w + x) * 4 + 3] > 128) op++; }
    return op > n * 0.9 && !edgeColour(img);
  }
  // fill the box, trimming the overflow; biasY 0 keeps the top (faces), 0.5 the middle
  function cover(g, img, x, y, w, h, biasY = 0.5) {
    const s = Math.max(w / img.width, h / img.height), sw = w / s, sh = h / s;
    g.drawImage(img, (img.width - sw) / 2, (img.height - sh) * biasY, sw, sh, x, y, w, h);
  }
  const rgba = (h, a) => { const [r, gg, b] = rgbA(h); return `rgba(${r},${gg},${b},${a})`; };

  // would a logo vanish on this background? Share of its visible pixels too close to the background,
  // and whether those pixels are mostly dark (then a light plate) or light (a dark plate)
  function logoPlate(img, bgc) {
    const c = document.createElement('canvas'), w = 64, h = Math.max(1, Math.round(64 * img.height / img.width)); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h); const d = g.getImageData(0, 0, w, h).data; let n = 0, lost = 0, dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { n++; const px = hx([d[i], d[i + 1], d[i + 2]]); if (contrast(px, bgc) < 1.6) { lost++; if (lum(px) < 0.4) dark++; } }
    if (!n || lost / n < 0.08) return null;
    return dark >= lost / 2 ? mix(bgc, '#FFFFFF', 0.94) : '#15161A';
  }

  // ------------------------------------------------------------------ drawing
  function rr(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function wrap(g, text, maxW, maxLines) {
    const words = String(text).split(/\s+/).filter(Boolean), lines = [];
    let cur = '';
    for (const w of words) { const t = cur ? cur + ' ' + w : w; if (g.measureText(t).width <= maxW || !cur) cur = t; else { lines.push(cur); cur = w; } }
    if (cur) lines.push(cur);
    return lines.length <= maxLines ? lines : null;
  }
  // the biggest size (down to min) at which the text fits in maxLines lines
  function fitText(g, text, font, start, min, maxW, maxLines) {
    for (let px = start; px >= min; px -= 2) { g.font = fontCss(font, px); const L = wrap(g, text, maxW, maxLines); if (L) return { px, lines: L }; }
    g.font = fontCss(font, min); const words = String(text).split(/\s+/); let L = wrap(g, text, maxW, 99) || [text];
    if (L.length > maxLines) { L = L.slice(0, maxLines); L[maxLines - 1] = L[maxLines - 1].replace(/\s*\S*$/, '') + '…'; }
    return { px: min, lines: L, words };
  }
  function contain(g, img, x, y, w, h) {
    const iw = img.width, ih = img.height, s = Math.min(w / iw, h / ih), dw = iw * s, dh = ih * s;
    g.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }
  function pricePill(g, L, text, x, y, maxW, align) {
    let px = 92; g.font = fontCss(L.font, px);
    while (g.measureText(text).width > maxW - 68 && px > 40) { px -= 4; g.font = fontCss(L.font, px); }
    const tw = g.measureText(text).width, w = tw + 68, h = px * 1.32, left = align === 'right' ? x - w : x;
    g.save(); g.shadowColor = 'rgba(0,0,0,.25)'; g.shadowBlur = 30; g.shadowOffsetY = 12; g.fillStyle = L.main; rr(g, left, y - h, w, h, 24); g.fill(); g.restore();
    g.fillStyle = onColour(L.main, L.bg, L.ink, '#FFFFFF'); g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillText(text, left + 34, y - h / 2 + px * 0.04);
    return { w, h };
  }
  function sizeChips(g, L, sizes, x, y, maxW, label = 'Sizes') {
    if (!sizes.length) return 0;
    g.font = '600 28px Inter, sans-serif'; g.fillStyle = L.ink; g.globalAlpha = 0.8; g.textBaseline = 'middle'; g.textAlign = 'left';
    if (label) g.fillText(label, x, y + 28); g.globalAlpha = 1;
    let cx = label ? x + g.measureText(label).width + 22 : x, cy = y; const ring = contrast(L.accent, L.bg) >= 1.6 ? L.accent : L.main;
    g.font = '700 32px Inter, sans-serif';
    for (const s of sizes) {
      const w = g.measureText(s).width + 48;
      if (cx + w > x + maxW) { cx = x; cy += 74; }
      g.lineWidth = 4; g.strokeStyle = ring; rr(g, cx, cy, w, 56, 16); g.stroke();
      g.fillStyle = L.ink; g.fillText(s, cx + 24, cy + 29); cx += w + 14;
    }
    return cy + 56 - y;
  }
  async function drawCard(canvas, c) {
    const L = c.look; await loadFont(L.font);
    try { await document.fonts.load('700 32px Inter'); } catch (e) { /* fallback */ }
    const story = c.size === 'story', H = story ? HS : HP, full = c.layout === 'full' && !!c.pic;
    canvas.width = W; canvas.height = H; const g = canvas.getContext('2d');
    g.fillStyle = L.bg; g.fillRect(0, 0, W, H);
    // Stories and status: Instagram's and WhatsApp's own buttons cover the top and bottom, so keep clear of them
    const PX = 60, top = story ? 210 : (L.stripes ? 96 : 64), bottom = story ? H - 290 : H - (L.stripes ? 96 : 64), inner = W - PX * 2;
    if (full) {   // the photo fills the whole card; the shop's colour fades in behind the words at top and bottom
      cover(g, c.pic, 0, 0, W, H, 0.2);
      const tg = g.createLinearGradient(0, 0, 0, top + 260); tg.addColorStop(0, rgba(L.bg, 0.9)); tg.addColorStop(0.55, rgba(L.bg, 0.55)); tg.addColorStop(1, rgba(L.bg, 0));
      g.fillStyle = tg; g.fillRect(0, 0, W, top + 260);
      const by = bottom - (story ? 560 : 520), bg2 = g.createLinearGradient(0, by, 0, H); bg2.addColorStop(0, rgba(L.bg, 0)); bg2.addColorStop(0.45, rgba(L.bg, 0.78)); bg2.addColorStop(1, rgba(L.bg, 0.96));
      g.fillStyle = bg2; g.fillRect(0, by, W, H - by);
    }
    if (L.stripes) { [[0, 1], [H - 56, -1]].forEach(([y0, dir]) => { g.fillStyle = dir > 0 ? L.main : L.accent; g.fillRect(0, y0, W, 28); g.fillStyle = dir > 0 ? L.accent : L.main; g.fillRect(0, y0 + 28, W, 28); }); }

    if (full) { g.shadowColor = 'rgba(0,0,0,.3)'; g.shadowBlur = 10; }
    // header: logo (or a monogram), shop name, tag line. A wide logo is a wordmark: it stands in for the name.
    // A logo that would vanish on the background sits on a light (or dark) plate.
    let hx0 = PX, wordmark = false;
    if (c.logo) {
      const ar = c.logo.width / c.logo.height; wordmark = ar >= 1.8;
      const lh = wordmark ? 104 : 104, lw = Math.min(wordmark ? inner * 0.62 : 160, lh * ar), dh = lw / ar;
      const plate = logoPlate(c.logo, L.bg);
      const pad = plate ? 16 : 0, y0 = top + (lh - dh) / 2;
      if (plate) { g.fillStyle = plate; rr(g, PX, y0 - pad, lw + pad * 2, dh + pad * 2, 18); g.fill(); }
      g.drawImage(c.logo, PX + pad, y0, lw, dh); hx0 = PX + lw + pad * 2 + 28;
    }
    else { g.fillStyle = L.main; g.beginPath(); g.arc(PX + 55, top + 55, 55, 0, Math.PI * 2); g.fill();
      const mono = (c.shop || 'S').replace(/['\u2019]/g, '').replace(/[^A-Za-z0-9]/g, ' ').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || 'S';
      g.font = fontCss(L.font, mono.length > 1 ? 46 : 58); g.fillStyle = onColour(L.main, L.bg, L.ink, '#FFFFFF'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(mono, PX + 55, top + 58); hx0 = PX + 136; }
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    if (!wordmark) { const nameFit = fitText(g, c.shop || 'Your shop', L.font, 62, 34, W - PX - hx0, 1);
      g.font = fontCss(L.font, nameFit.px); g.fillStyle = L.ink; g.fillText(nameFit.lines[0], hx0, top + (c.tag ? 62 : 74)); }
    if (c.tag && wordmark) { g.font = '700 22px Inter, sans-serif'; g.fillStyle = contrast(L.main, L.bg) >= 1.8 ? L.main : L.ink; if ('letterSpacing' in g) g.letterSpacing = '5px'; g.textAlign = 'right'; g.fillText(c.tag.toUpperCase(), W - PX, top + 68); g.textAlign = 'left'; if ('letterSpacing' in g) g.letterSpacing = '0px'; }
    else if (c.tag) { g.font = '700 22px Inter, sans-serif'; g.fillStyle = contrast(L.main, L.bg) >= 1.8 ? L.main : L.ink; if ('letterSpacing' in g) g.letterSpacing = '5px'; g.fillText(c.tag.toUpperCase(), hx0, top + 100); if ('letterSpacing' in g) g.letterSpacing = '0px'; }

    // footer: contact
    const foot = [c.whatsapp ? 'WhatsApp ' + c.whatsapp : '', c.handle || ''].filter(Boolean);
    const footY = bottom - 10, ruleY = footY - 62;
    if (foot.length) {
      g.fillStyle = contrast(L.accent, L.bg) >= 1.6 ? L.accent : L.main; g.fillRect(PX, ruleY, inner, 3);
      g.font = '600 32px Inter, sans-serif'; g.textBaseline = 'alphabetic';
      g.fillStyle = L.ink; g.textAlign = 'left'; g.fillText(foot[0], PX, footY);
      if (foot[1]) { g.fillStyle = contrast(L.main, L.bg) >= 2 ? L.main : L.ink; g.textAlign = 'right'; g.fillText(foot[1], W - PX, footY); g.textAlign = 'left'; }
    }
    g.shadowBlur = 0; g.shadowColor = 'transparent';
    const areaBottom = foot.length ? ruleY - 30 : bottom;
    const panelTop = top + 152, panelBg = (c.pic && edgeColour(c.pic)) || mix(L.bg, '#FFFFFF', lum(L.bg) > 0.5 ? 0.7 : 0.94);
    const pv = Number(c.price || 0), whole = pv >= 1000 || Math.abs(pv - Math.round(pv)) < 0.005;   // EC$28,536 for a car, EC$71.85 for a dress
    const price = 'EC$' + pv.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });

    const photo = isPhoto(c.pic);
    const putPic = (x, y, w, h, inset) => { g.save(); rr(g, x, y, w, h, 32); g.clip();
      if (photo) cover(g, c.pic, x, y, w, h, 0.2); else contain(g, c.pic, x + inset, y + inset, w - inset * 2, h - inset * 2); g.restore(); };

    if (full) {   // from the bottom up: contact, sizes, item name, price
      if ('shadowColor' in g) { g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 12; }
      let y = areaBottom;
      if (c.sizes.length) { const rows = c.sizes.length > 6 ? 2 : 1; y -= 56 + (rows - 1) * 74; g.save(); g.shadowBlur = 0; sizeChips(g, L, c.sizes, PX, y, inner, c.chipLabel); g.restore(); y -= 30; }
      const nm = fitText(g, c.item || '', L.font, 76, 44, inner, 2);
      g.font = fontCss(L.font, nm.px); g.fillStyle = L.ink; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
      const lh = nm.px * 1.1; nm.lines.slice().reverse().forEach((ln, i) => g.fillText(ln, PX, y - i * lh)); y -= nm.lines.length * lh + 26;
      g.shadowBlur = 0; g.shadowColor = 'transparent';
      pricePill(g, L, price, PX, y, inner, 'left');
    } else if (c.layout === 'side') {
      const colW = 390, pw = inner - colW - 36, ph = areaBottom - panelTop;
      g.fillStyle = panelBg; rr(g, PX, panelTop, pw, ph, 32); g.fill();
      if (c.pic) putPic(PX, panelTop, pw, ph, 24);
      const cx = PX + pw + 36;
      const nm = fitText(g, c.item || '', L.font, 78, 40, colW, 5);
      const sizesH = c.sizes.length ? (c.sizes.length > 4 ? 204 : 130) : 0;
      const blockH = nm.lines.length * nm.px * 1.08 + 40 + 125 + sizesH;
      let y = panelTop + Math.max(0, (ph - blockH) / 2);
      g.font = fontCss(L.font, nm.px); g.fillStyle = L.ink; g.textBaseline = 'top';
      nm.lines.forEach((ln, i) => g.fillText(ln, cx, y + i * nm.px * 1.08)); y += nm.lines.length * nm.px * 1.08 + 40;
      pricePill(g, L, price, cx, y + 120, colW, 'left'); y += 125 + 40;
      g.textBaseline = 'alphabetic'; sizeChips(g, L, c.sizes, cx, y, colW, c.chipLabel);
    } else {
      const nm = fitText(g, c.item || '', L.font, 66, 40, inner, 2);
      const sizesH = c.sizes.length ? 56 + (c.sizes.length > 6 ? 74 : 0) : 0;
      const textH = nm.lines.length * nm.px * 1.12 + (sizesH ? 26 + sizesH : 0);
      const ph = areaBottom - panelTop - textH - 34;
      g.fillStyle = panelBg; rr(g, PX, panelTop, inner, ph, 32); g.fill();
      if (c.pic) putPic(PX, panelTop, inner, ph, 30);
      pricePill(g, L, price, W - PX - 30, panelTop + ph - 30, inner - 60, 'right');
      let y = panelTop + ph + 34;
      g.font = fontCss(L.font, nm.px); g.fillStyle = L.ink; g.textBaseline = 'top'; g.textAlign = 'left';
      nm.lines.forEach((ln, i) => g.fillText(ln, PX, y + i * nm.px * 1.12)); y += nm.lines.length * nm.px * 1.12 + 26;
      g.textBaseline = 'alphabetic'; sizeChips(g, L, c.sizes, PX, y, inner, c.chipLabel);
    }
  }

  // ------------------------------------------------------------------ the sheet
  let shop = loadShop(), job = null, logoImg = null, busy = false, drawT = null;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const CSS = `
.pc-look{background:var(--panel,#F7F8F6);border:1px solid var(--line);border-radius:14px;padding:12px;margin-top:12px}
.pc-look .top{display:flex;gap:12px;align-items:center}
.pc-logo{width:64px;height:64px;border-radius:10px;border:1px solid var(--line);background:repeating-conic-gradient(#E6E9E7 0 25%,#ffffff 0 50%) 0 0/12px 12px;object-fit:contain;flex:0 0 auto}
.pc-sw{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:10px}
.pc-sw label{font-size:12px;color:var(--ink2);display:flex;flex-direction:column;gap:4px;align-items:stretch}
.pc-sw input{min-height:40px;padding:2px;border-radius:8px;cursor:pointer}
.pc-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
.pc-grid label,.pc-one{font-size:13px;font-weight:600;color:var(--ink2);display:flex;flex-direction:column;gap:4px}
.pc-one{margin-top:12px}
.pc-fl{font-size:13px;font-weight:600;color:var(--ink2);display:flex;flex-direction:column;gap:4px}
.pc-fbtn{height:48px;min-height:48px;border:1px solid var(--fieldline,#C5CEC8);border-radius:10px;background:var(--field,#fff);color:var(--ink);font-size:19px;text-align:left;padding:8px 36px 8px 12px;cursor:pointer;position:relative;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pc-fbtn::after{content:"▾";position:absolute;right:12px;top:50%;transform:translateY(-50%);font:14px Inter;color:var(--mute)}
.pc-fonts{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:10px}
.pc-fonts button{min-height:48px;border:1px solid var(--fieldline,#C5CEC8);border-radius:10px;background:var(--field,#fff);color:var(--ink);font-size:17px;line-height:1.15;cursor:pointer;padding:6px 8px}
.pc-fonts button[aria-selected=true]{border:2px solid var(--green);background:var(--green2)}
.pc-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.pc-chips button,.pc-seg button{min-height:40px;min-width:46px;border-radius:8px;border:1px solid var(--fieldline,#C5CEC8);background:var(--field,#fff);font:600 14px Figtree,Inter,sans-serif;color:var(--ink);cursor:pointer;padding:6px 10px}
.pc-chips button[aria-pressed=true],.pc-seg button[aria-pressed=true]{background:var(--green);border-color:var(--green);color:var(--onsel,#fff)}
.pc-seg{display:flex;gap:6px;margin-top:6px}.pc-seg button{flex:1}
.pc-prev{margin-top:14px;display:flex;justify-content:center}
.pc-prev canvas{width:100%;max-width:340px;height:auto;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.25);background:var(--panel,#eee)}
.pc-row{display:flex;gap:10px;margin-top:14px}.pc-row .btn{flex:1}
.pc-check{display:flex;gap:8px;align-items:center;font-size:13px;margin-top:10px}.pc-check input{width:20px;min-height:20px}`;
  function loadAllFonts() {
    const id = 'pcAllFonts'; if (document.getElementById(id)) return;
    const l = document.createElement('link'); l.id = id; l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?' + FONTS.map((f) => `family=${encodeURIComponent(f).replace(/%20/g, '+')}${WEIGHT[f] ? `:wght@${WEIGHT[f]}` : ''}`).join('&') + '&display=swap';
    document.head.appendChild(l);
  }
  function showFont() {
    const f = shop.look.font, b = $('pcFontBtn'); b.textContent = f; b.style.fontFamily = `'${f}', Inter, sans-serif`; b.style.fontWeight = WEIGHT[f] || 400;
    $('pcFonts').querySelectorAll('[data-f]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.f === f)));
  }
  function build() {
    if ($('pcOv')) return;
    loadAllFonts();
    document.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`);
    document.body.insertAdjacentHTML('beforeend', `
<div class="ov hide" id="pcOv" role="dialog" aria-modal="true" aria-labelledby="pcTitle"><div class="sheet">
  <button class="x" id="pcClose" type="button" aria-label="Close">×</button>
  <h2 id="pcTitle">Make a price card</h2>
  <p class="hint" style="margin-top:0">A picture for WhatsApp, Instagram or Facebook, in your shop's own look. It shows your price only.</p>
  <div class="pc-look">
    <div class="top"><img class="pc-logo hide" id="pcLogo" alt="Your logo"><div class="col" style="font-size:14px"><strong>Your shop's look</strong><span class="muted" id="pcLookMsg">Add your logo or one of your posts, and we'll match your colours and lettering. You only do this once.</span></div></div>
    <button class="btn sec" id="pcLookPick" type="button" style="width:100%;margin-top:10px;min-height:44px;padding:8px 12px">Add your logo or a post</button>
    <input type="file" id="pcLookFile" accept="image/*" class="hide">
    <div class="pc-sw" id="pcSw"></div>
    <div class="pc-grid"><div class="pc-fl">Lettering<button type="button" class="pc-fbtn" id="pcFontBtn" aria-expanded="false" aria-controls="pcFonts"></button></div>
      <label>Layout<select id="pcLayout"><option value="full">Full photo</option><option value="centre">Price on picture</option><option value="side">Side by side</option></select></label></div>
    <div class="pc-fonts hide" id="pcFonts" role="listbox" aria-label="Lettering">${FONTS.map((f) => `<button type="button" role="option" data-f="${f}" style="font-family:'${f}',Inter,sans-serif;font-weight:${WEIGHT[f] || 400}">${f}</button>`).join('')}</div>
    <label class="pc-check"><input type="checkbox" id="pcStripes"> Colour bands top and bottom</label>
  </div>
  <div class="pc-grid"><label>Shop name<input id="pcShop" maxlength="40" autocomplete="organization"></label><label>Line under the name<input id="pcTag" maxlength="24" placeholder="e.g. New in"></label>
    <label>WhatsApp number<input id="pcWa" maxlength="24" inputmode="tel" placeholder="784 …"></label><label>Instagram or Facebook<input id="pcHandle" maxlength="40" placeholder="@yourshop"></label></div>
  <label class="pc-one">Item name<input id="pcItem" maxlength="60"></label>
  <label class="pc-one">Your price (EC$)<input id="pcPrice" type="number" min="0" step="0.5" inputmode="decimal"></label>
  <div class="pc-one"><span id="pcChipsLabel">Sizes you have</span><div class="pc-chips" id="pcSizes"></div></div>
  <div class="pc-one" id="pcPicWrap">Picture<div class="pc-seg" id="pcPic"></div></div>
  <label class="pc-check" id="pcClearWrap"><input type="checkbox" id="pcClear"> Clear the plain background behind the item</label>
  <div class="pc-one">Size<div class="pc-seg" id="pcSize"><button type="button" data-z="post">Post (4:5)</button><button type="button" data-z="story">Story / Status (9:16)</button></div></div>
  <div class="pc-prev"><canvas id="pcCanvas" width="1080" height="1350" aria-label="Your price card"></canvas></div>
  <div class="pc-row"><button class="btn pri" id="pcShare" type="button">Share</button><button class="btn sec" id="pcSave" type="button">Save picture</button></div>
  <p class="hint" id="pcMsg" role="status"></p>
</div></div>`);
    $('pcClose').onclick = close; $('pcOv').addEventListener('click', (e) => { if (e.target.id === 'pcOv') close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('pcOv').classList.contains('hide')) close(); });
    $('pcLookPick').onclick = () => $('pcLookFile').click();
    $('pcLookFile').onchange = (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) readLook(f); };
    $('pcFontBtn').onclick = () => { const open = $('pcFonts').classList.toggle('hide') === false; $('pcFontBtn').setAttribute('aria-expanded', String(open)); };
    $('pcFonts').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (!b) return; shop.look.font = b.dataset.f; saveShop(); showFont();
      $('pcFonts').classList.add('hide'); $('pcFontBtn').setAttribute('aria-expanded', 'false'); redraw(); });
    $('pcLayout').onchange = () => { shop[layoutKey()] = $('pcLayout').value; saveShop(); redraw(); };
    $('pcSize').addEventListener('click', (e) => { const b = e.target.closest('[data-z]'); if (!b) return; shop.size = b.dataset.z; saveShop(); drawSize(); redraw(); });
    $('pcStripes').onchange = () => { shop.look.stripes = $('pcStripes').checked; saveShop(); redraw(); };
    [['pcShop', 'name'], ['pcTag', 'tag'], ['pcWa', 'whatsapp'], ['pcHandle', 'handle']].forEach(([id, k]) => $(id).addEventListener('input', () => { shop[k] = $(id).value.trim(); saveShop(); redraw(); }));
    $('pcItem').addEventListener('input', () => { job.item = $('pcItem').value.trim(); redraw(); });
    $('pcPrice').addEventListener('input', () => { job.price = Math.max(0, Number($('pcPrice').value) || 0); redraw(); });
    $('pcSizes').addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (!b) return; const s = b.dataset.s; job.sizes = job.sizes.includes(s) ? job.sizes.filter((x) => x !== s) : chipList().filter((x) => x === s || job.sizes.includes(x)); drawChips(); redraw(); });
    $('pcPic').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (!b) return; job.picKey = b.dataset.p; drawPicChoice(); $('pcLayout').value = layoutNow(); redraw(); });
    $('pcClear').onchange = () => { job.clear = $('pcClear').checked; redraw(); };
    $('pcSave').onclick = save; $('pcShare').onclick = share;
  }
  function drawSwatches() {
    const R = [['bg', 'Background'], ['main', 'Main colour'], ['accent', 'Second colour'], ['ink', 'Text']];
    $('pcSw').innerHTML = R.map(([k, l]) => `<label>${l}<input type="color" data-k="${k}" value="${esc(shop.look[k])}"></label>`).join('');
    $('pcSw').querySelectorAll('input').forEach((i) => i.addEventListener('input', () => { shop.look[i.dataset.k] = i.value.toUpperCase(); saveShop(); redraw(); }));
    showFont(); $('pcStripes').checked = !!shop.look.stripes; $('pcLayout').value = layoutNow(); drawSize();
    $('pcLogo').classList.toggle('hide', !shop.logo); if (shop.logo) $('pcLogo').src = shop.logo;
    $('pcLookPick').textContent = shop.logo ? 'Change your logo or post' : 'Add your logo or a post';
  }
  // the try-on photo and the item picture each keep their own layout; a try-on fills the card by default
  const layoutKey = () => (job && job.picKey === 'try' ? 'layoutTry' : job && job.vehicle ? 'layoutCar' : 'layout');
  const layoutNow = () => shop[layoutKey()] || (layoutKey() === 'layoutTry' ? 'full' : 'centre');
  function drawSize() {
    const z = shop.size === 'story' ? 'story' : 'post';
    $('pcSize').querySelectorAll('[data-z]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.z === z)));
    $('pcCanvas').style.aspectRatio = z === 'story' ? '1080 / 1920' : '1080 / 1350';
    $('pcCanvas').style.maxWidth = z === 'story' ? '280px' : '340px';
  }
  const chipList = () => (job && job.vehicle ? job.specs : SIZES);
  function drawChips() { $('pcChipsLabel').textContent = job.vehicle ? 'Details to show' : 'Sizes you have'; $('pcSizes').innerHTML = chipList().map((s) => `<button type="button" data-s="${s}" aria-pressed="${job.sizes.includes(s)}">${s}</button>`).join(''); }
  function drawPicChoice() {
    const opts = [['item', 'The item'], ['try', 'My try-on photo']].filter(([k]) => job.pics[k]);
    $('pcPicWrap').classList.toggle('hide', opts.length < 2);
    $('pcPic').innerHTML = opts.map(([k, l]) => `<button type="button" data-p="${k}" aria-pressed="${job.picKey === k}">${l}</button>`).join('');
    $('pcClearWrap').classList.toggle('hide', job.picKey !== 'item' || !job.pics.item);
  }
  function close() { $('pcOv').classList.add('hide'); document.body.style.overflow = ''; }
  function redraw() { clearTimeout(drawT); drawT = setTimeout(async () => {
    if (!job) return;
    let pic = job.pics[job.picKey] || null;
    if (pic && job.picKey === 'item' && job.clear) pic = job.cleared || (job.cleared = cutOut(pic, [0.01, 0.01, 0.99, 0.99], true, 1400));
    await drawCard($('pcCanvas'), { look: shop.look, logo: logoImg, shop: shop.name, tag: shop.tag, whatsapp: shop.whatsapp, handle: shop.handle,
      layout: layoutNow(), size: shop.size === 'story' ? 'story' : 'post', item: job.item, price: job.price, sizes: job.sizes, chipLabel: job.vehicle ? '' : 'Sizes', pic });
  }, 120); }

  // the shop's logo or post -> its look
  async function readLook(file) {
    if (busy) return; busy = true; $('pcLookPick').disabled = true;
    const msg = (t) => { $('pcLookMsg').textContent = t; };
    try {
      if (!/^image\//.test(file.type)) throw new Error('Choose a picture (JPG or PNG) of your logo or a post.');
      msg('Opening it…');
      const src = URL.createObjectURL(file); let img; try { img = await loadImg(src); } finally { URL.revokeObjectURL(src); }
      const cv = fit(img, 1600), pal = palette(cv);
      msg('Matching your colours and lettering…');
      const small = flat(fit(cv, 1200)).toDataURL('image/jpeg', 0.85);
      let ai = null;
      try { ai = await job.post('look', { image: { data: small.split(',')[1], type: 'image/jpeg' }, palette: pal }); if (ai && ai.error) ai = null; } catch (e) { ai = null; }
      const R = roles(pal, ai && ai.roles);
      shop.look = { ...shop.look, ...R, font: (ai && ai.font) || shop.look.font, stripes: !!(ai && ai.stripes) };
      if (ai && ai.shop_name && !shop.name) shop.name = ai.shop_name;
      if (ai && ai.handle && !shop.handle) shop.handle = ai.handle;
      const box = ai && ai.logo ? ai.logo.box : (ai && ai.logo_only) || !ai ? [0, 0, 1, 1] : null;
      const plain = ai && ai.logo ? ai.logo.plain_bg : !ai || !!ai.logo_only;
      if (box) { const lc = cutOut(cv, box, plain, 400); shop.logo = lc.toDataURL('image/png'); logoImg = await loadImg(shop.logo); }
      saveShop(); fillShop(); drawSwatches();
      msg(ai ? `Matched. Lettering: ${shop.look.font}${ai.font_why ? ` (${ai.font_why})` : ''}. Change anything below.` : 'We took your colours from the picture. Change anything below.');
      redraw();
    } catch (e) { msg(e.message || 'That didn\'t work. Try another picture.'); }
    busy = false; $('pcLookPick').disabled = false;
  }
  function fillShop() { $('pcShop').value = shop.name || ''; $('pcTag').value = shop.tag || ''; $('pcWa').value = shop.whatsapp || ''; $('pcHandle').value = shop.handle || ''; }

  async function blob() { return new Promise((ok) => $('pcCanvas').toBlob(ok, 'image/png')); }
  const fileName = () => ((job.item || 'price-card').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'price-card') + '.png';
  async function save() {
    try { const b = await blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = fileName(); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); $('pcMsg').textContent = 'Saved.'; }
    catch (e) { $('pcMsg').textContent = 'Couldn\'t save the picture on this browser.'; }
  }
  async function share() {
    try {
      const b = await blob(), f = new File([b], fileName(), { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f] }); return; }
      await save(); $('pcMsg').textContent = 'Saved. Sharing pictures straight from here isn\'t supported on this browser, so post it from your photos.';
    } catch (e) { if (e && e.name !== 'AbortError') $('pcMsg').textContent = 'Couldn\'t share. Try Save picture.'; }
  }

  // open: { item, price, kind? ('vehicle' shows the car's details instead of sizes), specs?, itemPic (canvas|img|null), tryPic (dataURL|null), picKey?, post(action, body) }
  async function open(o) {
    build(); shop = loadShop();
    const specs = Array.isArray(o.specs) ? o.specs.filter(Boolean).map(String).slice(0, 6) : [];
    job = { item: o.item || '', price: Math.round((Number(o.price) || 0) * 100) / 100, vehicle: o.kind === 'vehicle', specs, sizes: o.kind === 'vehicle' ? specs.slice() : [], pics: {}, picKey: 'item', clear: false, cleared: null, post: o.post };
    if (o.itemPic) job.pics.item = o.itemPic;
    if (o.tryPic) { try { job.pics.try = await loadImg(o.tryPic); } catch (e) { /* no try-on picture */ } }
    job.picKey = o.picKey && job.pics[o.picKey] ? o.picKey : job.pics.try ? 'try' : 'item';
    logoImg = null; if (shop.logo) { try { logoImg = await loadImg(shop.logo); } catch (e) { shop.logo = null; } }
    $('pcItem').value = job.item; $('pcPrice').value = job.price.toFixed(2); $('pcClear').checked = false; $('pcMsg').textContent = '';
    $('pcLookMsg').textContent = shop.logo ? 'Your saved look. Change anything below.' : 'Add your logo or one of your posts, and we\'ll match your colours and lettering. You only do this once.';
    fillShop(); drawSwatches(); drawChips(); drawPicChoice();
    $('pcOv').classList.remove('hide'); document.body.style.overflow = 'hidden';
    redraw();
  }

  window.LandedCard = { open, drawCard, palette, roles, cutOut, contrast, FONTS, _shop: () => shop };
})();
