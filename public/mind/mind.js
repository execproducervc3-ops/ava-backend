// "What's on your mind for 2027?" camera frame.
// Face tracking runs on the phone (MediaPipe Face Mesh). Shake your head = next topic, nod twice = choose it.
// Buttons (and arrow keys / Enter on a computer) do the same, so nobody is stuck.
(function () {
  'use strict';
  var G = window.MindGesture;
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var DEBUG = params.has('debug');
  var LIB = params.get('lib') || 'https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4.1633559619/';
  var HASHTAGS = '';                       // e.g. ' #AskVincy' when you decide on one
  var SHARE_URL = '';                      // optional link added to the share text

  var TOPICS = [
    { word: 'Money',    icon: '\uD83D\uDCB0' },
    { word: 'Love',     icon: '\u2764\uFE0F' },
    { word: 'Family',   icon: '\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67' },
    { word: 'Business', icon: '\uD83D\uDCBC' },
    { word: 'Success',  icon: '\uD83C\uDFC6' },
    { word: 'Health',   icon: '\uD83D\uDCAA' },
    { word: 'Faith',    icon: '\uD83D\uDE4F' },
    { word: 'Travel',   icon: '\u2708\uFE0F' },
    { word: 'Peace',    icon: '\uD83D\uDD4A\uFE0F' }
  ];

  var cv = $('view'), ctx = cv.getContext('2d'), video = $('cam');
  var CW = 1080, CH = 1350, PX = 0, PY = 0, PW = 1080, PH = 1350;     // full-bleed photo
  var SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
  var BLUE = '#0072c6', YELLOW = '#fcd116', GREEN = '#00a060', INK = '#0f1115';
  // Simple line icons (24x24 grid), drawn the same on every phone.
  var ICONS = {
    Money:    ['M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z', 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5z', 'M6 12h.01M18 12h.01'],
    Love:     ['M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z'],
    Family:   ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M9 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8z', 'M23 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
    Business: ['M4 7h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z', 'M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16'],
    Success:  ['M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z'],
    Health:   ['M22 12h-4l-3 9L9 3l-3 9H2'],
    Faith:    ['M12 2c1 4 6 6 6 12a6 6 0 0 1-12 0c0-3 2-4 3-6 .5 1.5 1.5 2 2 2 0-3-1-5 1-8z'],
    Travel:   ['M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z'],
    Peace:    ['M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z', 'M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12']
  };
  function drawIcon(name, x, y, size, color) {
    var k = size / 24; ctx.save(); ctx.translate(x, y); ctx.scale(k, k);
    ctx.strokeStyle = color; ctx.lineWidth = 2.1; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    (ICONS[name] || []).forEach(function (d) { ctx.stroke(new Path2D(d)); });
    ctx.restore();
  }

  var state = 'intro';                     // intro | live | confirming | result
  var idx = 0, popAt = 0, confirmAt = 0, stream = null, shotBlob = null, shotUrl = null;
  var head = null, headSeen = 0, lastFrameT = 0, faceMesh = null, tracking = false, busy = false;
  var detector = G.createDetector({
    legYaw: params.get('ly') ? +params.get('ly') : undefined,
    legPitch: params.get('lp') ? +params.get('lp') : undefined
  });
  var lastPose = null, fps = 0, fpsN = 0, fpsT = 0, toastTimer = 0;

  // ---------- small helpers ----------
  function now() { return performance.now(); }
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, ms || 1200);
  }
  function easeOutBack(x) { var c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); }
  function rr(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  // ---------- drawing ----------
  function drawFrameBack() { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, CW, CH); }
  function drawFrameFront(withTitle) {
    if (!withTitle) return;
    var g = ctx.createLinearGradient(0, 820, 0, CH);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.55, 'rgba(0,0,0,.62)'); g.addColorStop(1, 'rgba(0,0,0,.86)');
    ctx.fillStyle = g; ctx.fillRect(0, 820, CW, CH - 820);
    ctx.save(); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    var X = 72;
    ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.font = '600 50px ' + SANS;
    ctx.fillText("What's on your mind for", X, 1086);
    ctx.fillStyle = '#fff'; ctx.font = '900 270px ' + SANS;
    ctx.fillText('2027?', X - 6, 1298);
    ctx.restore();
  }
  // Where a point of the (mirrored, cover-fitted) video lands on the canvas.
  function mapPoint(x, y) {
    var vw = video.videoWidth, vh = video.videoHeight, s = Math.max(PW / vw, PH / vh);
    var dx = PX + (PW - vw * s) / 2, dy = PY + (PH - vh * s) / 2;
    return { x: 2 * PX + PW - (dx + x * s), y: dy + y * s, s: s };
  }
  function drawVideo() {
    var vw = video.videoWidth, vh = video.videoHeight, s = Math.max(PW / vw, PH / vh);
    var dw = vw * s, dh = vh * s, dx = PX + (PW - dw) / 2, dy = PY + (PH - dh) / 2;
    ctx.save(); rr(PX, PY, PW, PH, 0); ctx.clip();
    ctx.translate(2 * PX + PW, 0); ctx.scale(-1, 1);                       // mirror, like a mirror
    ctx.drawImage(video, dx, dy, dw, dh);
    ctx.restore();
  }
  function drawSilhouette(t) {
    ctx.save(); rr(PX, PY, PW, PH, 0); ctx.clip();
    var g = ctx.createLinearGradient(0, PY, 0, PY + PH); g.addColorStop(0, '#1b2330'); g.addColorStop(1, '#0a0d12');
    ctx.fillStyle = g; ctx.fillRect(PX, PY, PW, PH);
    ctx.fillStyle = '#273244'; ctx.beginPath(); ctx.arc(CW / 2, 620, 150, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(CW / 2, 1060, 330, 210, 0, 0, 7); ctx.fill();
    ctx.restore();
  }
  function drawBubble(cx, by, topic, s, pop, confirmed) {
    ctx.save();
    var isz = Math.round(56 * s), wf = Math.round(60 * s);
    ctx.font = '800 ' + wf + 'px ' + SANS; var ww = ctx.measureText(topic.word).width;
    var pad = 34 * s, gap = 18 * s, bw = pad + isz + gap + ww + pad + 4 * s, bh = isz + 44 * s;
    var tail = 70 * s, x = cx - bw / 2, minX = PX + 24, maxX = PX + PW - 24 - bw;
    x = Math.max(minX, Math.min(maxX, x));
    var top = by - bh - tail, minTop = PY + 120;
    if (top < minTop) { top = minTop; tail = Math.max(0, by - (top + bh)); }
    var midY = top + bh / 2, tcx = Math.max(PX + 40, Math.min(PX + PW - 40, cx));
    var sc = 0.6 + 0.4 * easeOutBack(Math.max(0, Math.min(1, pop)));
    ctx.translate(x + bw / 2, top + bh); ctx.scale(sc, sc); ctx.translate(-(x + bw / 2), -(top + bh));   // grow from the tail end
    var fill = confirmed ? YELLOW : 'rgba(255,255,255,.96)';
    ctx.shadowColor = 'rgba(0,0,0,.38)'; ctx.shadowBlur = 30 * s; ctx.shadowOffsetY = 8 * s;
    if (tail > 20 * s) {
      var radii = [14 * s, 9.5 * s, 6 * s];
      for (var i = 0; i < 3; i++) {
        var f = (i + 0.5) / 3.2, py = top + bh + 8 * s + f * (tail - 10 * s), px = x + bw / 2 + (tcx - (x + bw / 2)) * f;
        ctx.beginPath(); ctx.arc(px, py, radii[i], 0, 7); ctx.fillStyle = fill; ctx.fill();
      }
    }
    rr(x, top, bw, bh, bh / 2); ctx.fillStyle = fill; ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    drawIcon(topic.word, x + pad, midY - isz / 2, isz, INK);
    ctx.font = '800 ' + wf + 'px ' + SANS; ctx.fillStyle = INK; ctx.fillText(topic.word, x + pad + isz + gap, midY + 2 * s);
    if (confirmed) {
      var kx = x + bw - 8 * s, ky = top + 4 * s;
      ctx.beginPath(); ctx.arc(kx, ky, 28 * s, 0, 7); ctx.fillStyle = GREEN; ctx.fill();
      ctx.lineWidth = 5.5 * s; ctx.strokeStyle = '#fff'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(kx - 12 * s, ky + 1 * s); ctx.lineTo(kx - 3 * s, ky + 10 * s); ctx.lineTo(kx + 13 * s, ky - 9 * s); ctx.stroke();
    }
    ctx.restore();
  }

  // Countdown ring at the right, below the face area; it is never in the saved picture.
  function drawCountdown(n, frac) {
    var x = CW - 120, y = 930, r = 70;
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fill();
    ctx.lineWidth = 9; ctx.strokeStyle = 'rgba(255,255,255,.28)'; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac); ctx.strokeStyle = YELLOW; ctx.lineCap = 'round'; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = '900 84px ' + SANS; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(n), x, y + 5);
    ctx.restore();
  }

  function render(t) {
    var dt = lastFrameT ? Math.min(100, t - lastFrameT) : 16; lastFrameT = t;
    fpsN++; if (t - fpsT > 1000) { fps = fpsN; fpsN = 0; fpsT = t; }
    drawFrameBack();
    var live = (state === 'live' || state === 'confirming') && video.videoWidth > 0 && video.readyState >= 2;
    if (live) drawVideo(); else drawSilhouette(t);
    drawFrameFront(state !== 'intro');
    var topic = TOPICS[idx];
    if (state === 'intro') {                                   // demo: cycle the topics above the silhouette
      var di = Math.floor(t / 1300) % TOPICS.length;
      if (di !== idx) { idx = di; popAt = t; }
      drawBubble(CW / 2, 520, TOPICS[idx], 1.0, (t - popAt) / 300, false);
    } else if (live) {
      var seen = head && (state === 'confirming' || (t - headSeen) < 1500);   // keep the chosen topic on screen through the countdown
      if (head) {
        var k = 1 - Math.exp(-dt / 70);
        head.sx = head.sx == null ? head.x : head.sx + (head.x - head.sx) * k;
        head.sy = head.sy == null ? head.y : head.sy + (head.y - head.sy) * k;
        head.sf = head.sf == null ? head.fh : head.sf + (head.fh - head.sf) * k;
      }
      if (seen) {
        var s = Math.max(0.7, Math.min(1.5, head.sf * 2.6 / 380));
        drawBubble(head.sx, head.sy - 0.32 * head.sf, topic, s, (t - popAt) / 300, state === 'confirming');
      } else if (state === 'live') {
        drawBubble(CW / 2, 420, topic, 1.0, (t - popAt) / 300, false);
        $('hint').textContent = 'Move your face into the picture';
      }
      if (seen && state === 'live') $('hint').textContent = 'Shake your head to change \u00B7 Nod twice to confirm';
      if (state === 'confirming') {
        var el = t - confirmAt;
        if (el >= COUNTDOWN_MS) capture();                     // this frame has no countdown on it, so the picture is clean
        else { drawCountdown(Math.ceil((COUNTDOWN_MS - el) / 1000), ((COUNTDOWN_MS - el) % 1000) / 1000); $('hint').textContent = 'Hold still \u2014 taking your picture'; }
      }
    }
    if (DEBUG) updateDebug(t);
    requestAnimationFrame(render);
  }

  // ---------- topics and gestures ----------
  function next() {
    if (state !== 'live') return;
    idx = (idx + 1) % TOPICS.length; popAt = now(); detector.reset();
  }
  function confirm() {
    if (state !== 'live') return;
    state = 'confirming'; confirmAt = now(); popAt = confirmAt; $('controls').hidden = true;
    if (navigator.vibrate) { try { navigator.vibrate(40); } catch (e) {} }
  }
  var EVENTS = [], SAMPLES = [], MOVE = [], MOVE_LIMIT = 0.18, COUNTDOWN_MS = 3000;   // time to settle and smile after nodding
  function onGesture(g) {
    EVENTS.push({ g: g, t: Math.round(now()) });
    if (g === 'shake') { next(); toast('\u2194 ' + TOPICS[idx].word, 700); }
    else if (g === 'nod') { toast('\u2713 Nodded', 600); confirm(); }
  }

  // ---------- camera and face tracking ----------
  function loadScript(src) {
    return new Promise(function (ok, bad) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = bad; document.head.appendChild(s); });
  }
  function loadFaceMesh() {
    return loadScript(LIB + 'face_mesh.js').then(function () {
      faceMesh = new window.FaceMesh({ locateFile: function (f) { return LIB + f; } });
      faceMesh.setOptions({ maxNumFaces: 1, refineLandmarks: false, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
      faceMesh.onResults(onFace);
      return faceMesh.initialize();
    });
  }
  function onFace(res) {
    var lm = res.multiFaceLandmarks && res.multiFaceLandmarks[0];
    if (!lm) { lastPose = null; return; }
    var vw = video.videoWidth, vh = video.videoHeight;
    var p = G.poseFromLandmarks(lm, vw, vh); if (!p) return;
    lastPose = p;
    SAMPLES.push({ t: Math.round(now()), yaw: p.yaw, pitch: p.pitch, cx: p.cx, cy: p.cy, w: p.w, fh: p.faceH }); if (SAMPLES.length > 600) SAMPLES.shift();
    var t = now(), m = mapPoint(p.topX, p.topY), s = m.s;
    if (!head) head = {};
    head.x = m.x; head.y = m.y; head.fh = p.faceH * s; headSeen = t;
    // Motion gate: if the whole face is travelling across the picture (phone being shaken or walking), ignore gestures.
    MOVE.push({ t: t, x: p.cx / p.w, y: p.cy / p.w });
    while (MOVE.length && t - MOVE[0].t > 1200) MOVE.shift();
    var mx0 = 1e9, mx1 = -1e9, my0 = 1e9, my1 = -1e9;
    for (var mi = 0; mi < MOVE.length; mi++) { var q = MOVE[mi]; if (q.x < mx0) mx0 = q.x; if (q.x > mx1) mx1 = q.x; if (q.y < my0) my0 = q.y; if (q.y > my1) my1 = q.y; }
    var travelling = Math.max(mx1 - mx0, my1 - my0) > MOVE_LIMIT;
    if (state === 'live' && !travelling) { var g = detector.push(t, p.yaw, p.pitch); if (g) onGesture(g); }
  }
  function trackLoop() {
    if (tracking && !busy && faceMesh && (state === 'live' || state === 'confirming') && video.readyState >= 2) {
      busy = true;
      faceMesh.send({ image: video }).then(function () { busy = false; }, function () { busy = false; });
    }
    requestAnimationFrame(trackLoop);
  }
  function startCamera() {
    $('btnStart').disabled = true; $('btnStart').textContent = 'Starting\u2026';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('introNote').textContent = 'This browser cannot open the camera. Try Safari or Chrome.'; $('btnStart').disabled = false; $('btnStart').textContent = 'Start camera'; return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 960 } }, audio: false })
      .then(function (s) {
        stream = s; video.srcObject = s; return video.play();
      }).then(function () {
        state = 'live'; idx = 0; popAt = now(); head = null; detector.reset();
        $('intro').hidden = true; $('hint').hidden = false; $('controls').hidden = false;
        toast('Loading head tracking\u2026', 4000);
        return loadFaceMesh().then(function () { tracking = true; toast('Ready \u2014 shake your head to change', 1800); },
          function () { toast('Head tracking could not load. Use the buttons below.', 4000); });
      }).catch(function (e) {
        $('btnStart').disabled = false; $('btnStart').textContent = 'Start camera';
        $('introNote').textContent = (e && e.name === 'NotAllowedError')
          ? 'The camera is blocked. Allow camera access for this page in your browser settings, then try again.'
          : 'Could not open the camera (' + (e && e.name || 'error') + ').';
      });
  }

  // ---------- result ----------
  function capture() {
    state = 'result';
    cv.toBlob(function (b) {
      shotBlob = b; if (shotUrl) URL.revokeObjectURL(shotUrl); shotUrl = URL.createObjectURL(b);
      $('shot').src = shotUrl; $('result').hidden = false; $('hint').hidden = true;
    }, 'image/jpeg', 0.92);
  }
  function caption() {
    var tp = TOPICS[idx];
    return "What's on my mind for 2027: " + tp.word + ' ' + tp.icon + HASHTAGS + (SHARE_URL ? ' ' + SHARE_URL : '');
  }
  function save() {
    if (!shotBlob) return;
    var a = document.createElement('a'); a.href = shotUrl; a.download = 'whats-on-my-mind-2027.jpg';
    document.body.appendChild(a); a.click(); a.remove();
  }
  function share() {
    if (!shotBlob) return;
    var file = new File([shotBlob], 'whats-on-my-mind-2027.jpg', { type: 'image/jpeg' }), data = { files: [file], text: caption() };
    if (navigator.canShare && navigator.canShare(data) && navigator.share) navigator.share(data).catch(function () {});
    else { save(); toast('Saved to your downloads', 1500); }
  }
  function again() {
    $('result').hidden = true; state = 'live'; $('hint').hidden = false; $('controls').hidden = false; detector.reset(); popAt = now();
  }

  // ---------- debug panel (add ?debug=1 to the address) ----------
  function updateDebug(t) {
    if (t - (updateDebug.last || 0) < 150) return; updateDebug.last = t;
    var d = $('debug'), i = detector.info(), o = detector.options;
    if (!updateDebug.built) {
      updateDebug.built = true; d.hidden = false;
      d.innerHTML = '<div id="dbgtxt"></div>' +
        '<label>yaw leg <input id="dly" type="range" min="0.02" max="0.2" step="0.005" value="' + o.legYaw + '"> <span id="dlyv"></span></label>' +
        '<label>pitch leg <input id="dlp" type="range" min="0.02" max="0.2" step="0.005" value="' + o.legPitch + '"> <span id="dlpv"></span></label>';
      $('dly').oninput = function () { o.legYaw = +this.value; }; $('dlp').oninput = function () { o.legPitch = +this.value; };
    }
    $('dlyv').textContent = o.legYaw; $('dlpv').textContent = o.legPitch;
    $('dbgtxt').textContent = 'state ' + state + ' | fps ' + fps + ' | tracking ' + tracking + '\n' +
      (lastPose ? 'yaw ' + lastPose.yaw.toFixed(3) + '  pitch ' + lastPose.pitch.toFixed(3) : 'no face') + '\n' +
      'shake x' + i.runYaw + ' (' + i.ny.toFixed(1) + ')  nod x' + i.runPitch + ' (' + i.np.toFixed(1) + ')  need ' + o.minLegs;
    $('dbgtxt').style.whiteSpace = 'pre';
  }

  // ---------- wiring ----------
  $('btnStart').onclick = startCamera;
  $('btnNext').onclick = function () { next(); };
  $('btnOk').onclick = confirm;
  $('btnShare').onclick = share; $('btnSave').onclick = save; $('btnAgain').onclick = again;
  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight' || e.key === 'n') next();
    else if (e.key === 'ArrowLeft') { if (state === 'live') { idx = (idx + TOPICS.length - 1) % TOPICS.length; popAt = now(); } }
    else if (e.key === 'Enter' || e.key === 'y') { if (state === 'intro') startCamera(); else confirm(); }
    else if (e.key === 'Escape' && state === 'result') again();
  });
  document.addEventListener('visibilitychange', function () { if (document.hidden) detector.reset(); });
  window.__mind = { events: EVENTS, samples: SAMPLES, TOPICS: TOPICS, get state() { return state; }, get idx() { return idx; }, next: next, confirm: confirm, onGesture: onGesture };
  requestAnimationFrame(render); requestAnimationFrame(trackLoop);
})();
