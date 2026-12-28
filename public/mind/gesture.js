// Head-gesture detection for the "What's on your mind for 2027?" frame.
// Pure maths, no camera code, so it can be tested in Node and used in the page.
//   poseFromLandmarks(lm, w, h) -> { yaw, pitch, roll, ... }  (from MediaPipe face-mesh points)
//   createDetector(options)     -> { push(t, yaw, pitch) -> null | 'shake' | 'nod' }
// A shake or a nod must be at least THREE clear strokes (for example left-right-left),
// so looking at the phone, looking away, or one slow turn never counts.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MindGesture = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var LM = { nose: 1, leftCheek: 234, rightCheek: 454, forehead: 10, chin: 152, leftEye: 33, rightEye: 263 };

  // Pose signals that do not change when the face moves, grows or the phone rolls:
  //   yaw   = how far the nose sits towards one cheek (width units)
  //   pitch = where the nose sits between the eye line and the chin (height units)
  function poseFromLandmarks(lm, W, H) {
    W = W || 1; H = H || 1;
    if (!lm) return null;
    var a = lm[LM.leftCheek], b = lm[LM.rightCheek], n = lm[LM.nose], f = lm[LM.forehead],
        c = lm[LM.chin], el = lm[LM.leftEye], er = lm[LM.rightEye];
    if (!a || !b || !n || !f || !c || !el || !er) return null;
    function X(p) { return p.x * W; } function Y(p) { return p.y * H; }
    var wx = X(b) - X(a), wy = Y(b) - Y(a), w = Math.hypot(wx, wy);
    if (!(w > 1e-6)) return null;
    var ux = wx / w, uy = wy / w;          // along the cheeks
    var vx = -uy, vy = ux;                 // down the face
    var mx = (X(a) + X(b)) / 2, my = (Y(a) + Y(b)) / 2;
    var yaw = ((X(n) - mx) * ux + (Y(n) - my) * uy) / w;
    var ex = (X(el) + X(er)) / 2, ey = (Y(el) + Y(er)) / 2;
    var faceH = (X(c) - X(f)) * vx + (Y(c) - Y(f)) * vy;
    if (!(faceH > 1e-6)) return null;
    var pitch = ((X(n) - ex) * vx + (Y(n) - ey) * vy) / faceH;
    return { yaw: yaw, pitch: pitch, roll: Math.atan2(uy, ux), w: w, faceH: faceH,
             topX: X(f), topY: Y(f), cx: mx, cy: my };
  }

  // Turning points of a signal, ignoring wiggles smaller than h.
  function turningPoints(vals, h) {
    var tp = [vals[0]], dir = 0, ext = vals[0], i, v;
    for (i = 1; i < vals.length; i++) {
      v = vals[i];
      if (dir === 0) {
        if (v - ext >= h) { dir = 1; ext = v; } else if (ext - v >= h) { dir = -1; ext = v; }
      } else if (dir === 1) {
        if (v > ext) ext = v; else if (ext - v >= h) { tp.push(ext); dir = -1; ext = v; }
      } else {
        if (v < ext) ext = v; else if (v - ext >= h) { tp.push(ext); dir = 1; ext = v; }
      }
    }
    tp.push(ext);
    return tp;
  }

  // Longest run of consecutive strokes that are each at least `leg` long.
  function strongRun(tp, leg) {
    var run = 0, best = 0, i;
    for (i = 1; i < tp.length; i++) {
      if (Math.abs(tp[i] - tp[i - 1]) >= leg) { run++; if (run > best) best = run; } else run = 0;
    }
    return best;
  }

  function range(vals) { var lo = Infinity, hi = -Infinity, i; for (i = 0; i < vals.length; i++) { if (vals[i] < lo) lo = vals[i]; if (vals[i] > hi) hi = vals[i]; } return hi - lo; }

  function createDetector(options) {
    var o = {
      windowMs: 1800,   // gesture must happen inside this time
      legYaw: 0.07,     // smallest stroke that counts for a shake (about 7 degrees)
      legPitch: 0.04,   // smallest stroke that counts for a nod
      minLegs: 3,       // strokes in a row
      dominance: 2,     // the main direction must beat the other by this much
      cooldownMs: 1200, // quiet time after a gesture
      smooth: 0.55,     // 0..1, higher follows the head faster
      gapMs: 400,       // a gap this long (face lost) starts over
      minSamples: 8
    };
    var k; for (k in (options || {})) if (options[k] != null) o[k] = options[k];
    var buf = [], sy = null, sp = null, cool = 0, lastT = null;
    var info = { ny: 0, np: 0, runYaw: 0, runPitch: 0 };

    function reset() { buf = []; sy = null; sp = null; lastT = null; }

    function push(t, yaw, pitch) {
      if (lastT != null && t - lastT > o.gapMs) reset();
      lastT = t;
      if (t < cool) return null;   // quiet time: ignore the tail of the gesture just made
      if (sy == null) { sy = yaw; sp = pitch; } else { sy += o.smooth * (yaw - sy); sp += o.smooth * (pitch - sp); }
      buf.push({ t: t, y: sy, p: sp });
      while (buf.length && t - buf[0].t > o.windowMs) buf.shift();
      if (buf.length < o.minSamples) return null;
      var ys = buf.map(function (s) { return s.y; }), ps = buf.map(function (s) { return s.p; });
      info.ny = range(ys) / o.legYaw; info.np = range(ps) / o.legPitch;
      info.runYaw = strongRun(turningPoints(ys, o.legYaw * 0.5), o.legYaw);
      info.runPitch = strongRun(turningPoints(ps, o.legPitch * 0.5), o.legPitch);
      var type = null;
      if (info.runYaw >= o.minLegs && info.ny >= o.dominance * info.np) type = 'shake';
      else if (info.runPitch >= o.minLegs && info.np >= o.dominance * info.ny) type = 'nod';
      if (type) { cool = t + o.cooldownMs; reset(); }
      return type;
    }
    return { push: push, reset: reset, info: function () { return info; }, options: o };
  }

  return { poseFromLandmarks: poseFromLandmarks, createDetector: createDetector, LM: LM };
});
