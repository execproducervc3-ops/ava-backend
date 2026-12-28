// Tests for the head-gesture detector behind the "What's on your mind for 2027?" frame.
// Uses a small 3D head model, rotated and projected, so the pose maths and the detector
// are tested together on realistic motion (nod, shake, phone shake, looking at the phone).
var G = require('../public/mind/gesture.js');
var pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('ok   ' + m); } else { fail++; console.log('FAIL ' + m); } }

// Head model (units ~ half a face width). z points at the camera.
var MODEL = {};
MODEL[G.LM.nose]       = [0, 0.3, 0.9];
MODEL[G.LM.leftCheek]  = [-1, 0.2, -0.2];
MODEL[G.LM.rightCheek] = [1, 0.2, -0.2];
MODEL[G.LM.forehead]   = [0, -1, 0.1];
MODEL[G.LM.chin]       = [0, 1.4, 0.3];
MODEL[G.LM.leftEye]    = [-0.75, -0.1, 0.2];
MODEL[G.LM.rightEye]   = [0.75, -0.1, 0.2];
var W = 720, H = 1280;

function landmarks(yawDeg, pitchDeg, o) {
  o = o || {};
  var ya = yawDeg * Math.PI / 180, pa = pitchDeg * Math.PI / 180, ro = (o.roll || 0) * Math.PI / 180;
  var s = o.scale || 150, tx = o.tx || 360, ty = o.ty || 600, lm = {}, k;
  for (k in MODEL) {
    var p = MODEL[k], x = p[0], y = p[1], z = p[2];
    var x1 = x * Math.cos(ya) + z * Math.sin(ya), z1 = -x * Math.sin(ya) + z * Math.cos(ya);   // yaw
    var y2 = y * Math.cos(pa) - z1 * Math.sin(pa);                                            // pitch
    var x3 = x1 * Math.cos(ro) - y2 * Math.sin(ro), y3 = x1 * Math.sin(ro) + y2 * Math.cos(ro); // roll
    lm[k] = { x: (tx + x3 * s) / W, y: (ty + y3 * s) / H };
  }
  return lm;
}
function pose(yawDeg, pitchDeg, o) { return G.poseFromLandmarks(landmarks(yawDeg, pitchDeg, o), W, H); }

// ---- pose maths ----
var p0 = pose(0, 0), pR = pose(15, 0), pL = pose(-15, 0), pD = pose(0, 12), pU = pose(0, -12);
ok(pR.yaw > p0.yaw + 0.05 && pL.yaw < p0.yaw - 0.05, 'yaw signal moves the right way with the head turning');
ok(Math.abs(pD.pitch - p0.pitch) > 0.04 && Math.sign(pD.pitch - p0.pitch) === -Math.sign(pU.pitch - p0.pitch), 'pitch signal moves opposite ways for up and down');
var big = pose(0, 0, { scale: 300, tx: 100, ty: 900 }), rolled = pose(0, 0, { roll: 25 });
ok(Math.abs(big.yaw - p0.yaw) < 0.005 && Math.abs(big.pitch - p0.pitch) < 0.005, 'moving or growing the face changes nothing');
ok(Math.abs(rolled.yaw - p0.yaw) < 0.01 && Math.abs(rolled.pitch - p0.pitch) < 0.01, 'rolling the phone changes nothing');
ok(Math.abs(pose(15, 0).pitch - p0.pitch) < 0.03, 'turning sideways barely moves the pitch signal');
ok(G.poseFromLandmarks({}, W, H) === null && G.poseFromLandmarks(null) === null, 'missing face gives null');

// ---- detector on simulated motion ----
function run(fn, seconds, fps, opts) {
  var det = G.createDetector(opts), out = [], dt = 1000 / fps, n = Math.round(seconds * fps), i, t, ps, r;
  for (i = 0; i < n; i++) {
    t = i * dt; ps = fn(t / 1000);
    r = det.push(t, ps.yaw, ps.pitch);
    if (r) out.push({ type: r, t: t });
  }
  return out;
}
function motion(yawFn, pitchFn, extra) { return function (s) { return pose(yawFn(s), pitchFn(s), extra ? extra(s) : null); }; }
var rnd = (function () { var x = 12345; return function () { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648 - 0.5; }; })();
var zero = function () { return 0; };
// motion that starts at rest then makes `cycles` cycles at `hz`
function burst(amp, hz, cycles, start) { return function (s) { var u = s - start; return (u > 0 && u < cycles / hz) ? amp * Math.sin(2 * Math.PI * hz * u) : 0; }; }
// one-sided movement (a real nod goes down and returns to level): amp * (1 - cos) / 2
function lobes(amp, hz, cycles, start) { return function (s) { var u = s - start; return (u > 0 && u < cycles / hz) ? amp * (1 - Math.cos(2 * Math.PI * hz * u)) / 2 : 0; }; }

var r;
r = run(motion(burst(15, 2, 2, 0.5), zero), 4, 30);
ok(r.length === 1 && r[0].type === 'shake', 'two quick head shakes (+/-15 deg) = one shake: ' + JSON.stringify(r));
r = run(motion(burst(8, 2, 3, 0.5), zero), 4, 30);
ok(r.length === 1 && r[0].type === 'shake', 'small shakes (+/-8 deg) still count');
r = run(motion(zero, burst(12, 2, 2, 0.5)), 4, 30);
ok(r.length === 1 && r[0].type === 'nod', 'two nods (+/-12 deg) = one nod: ' + JSON.stringify(r));
r = run(motion(zero, burst(14, 2.5, 3, 0.5)), 4, 15);
ok(r.length === 1 && r[0].type === 'nod', 'a nod is still caught at a slow 15 frames a second');
r = run(motion(burst(15, 2, 2, 0.5), zero), 4, 15);
ok(r.length === 1 && r[0].type === 'shake', 'a shake is still caught at 15 frames a second');
r = run(motion(zero, zero), 20, 30, null);
ok(r.length === 0, 'holding still for 20 seconds does nothing');
// noisy but still
var noisyDet = G.createDetector(), noisy = 0, i2;
for (i2 = 0; i2 < 600; i2++) { var q = pose(0, 0); if (noisyDet.push(i2 * 33, q.yaw + rnd() * 0.01, q.pitch + rnd() * 0.01)) noisy++; }
ok(noisy === 0, 'landmark jitter alone does nothing');
r = run(motion(function (s) { return Math.min(25, s * 12); }, zero), 4, 30);
ok(r.length === 0, 'one slow turn to look at something else is ignored');
r = run(motion(zero, lobes(12, 0.5, 1, 0.5)), 4, 30);
ok(r.length === 0, 'looking down at the phone and back up once is ignored');
r = run(motion(zero, lobes(14, 1.5, 1, 0.5)), 4, 30);
ok(r.length === 0, 'a single quick nod (down and back once) is ignored');
r = run(motion(zero, lobes(14, 2, 2, 0.5)), 4, 30);
ok(r.length === 1 && r[0].type === 'nod', 'two one-sided nods (down and back, twice) = one nod: ' + JSON.stringify(r));
r = run(motion(zero, lobes(10, 2.5, 3, 0.5)), 4, 30);
ok(r.length === 1 && r[0].type === 'nod', 'three small quick nods (10 deg) count');
r = run(motion(zero, function (s) { return 2 * Math.sin(2 * Math.PI * 2 * s); }), 6, 30);
ok(r.length === 0, 'small bobbing while walking (+/-2 deg) is ignored');
r = run(motion(zero, zero, function (s) { return { tx: 360 + 80 * Math.sin(2 * Math.PI * 3 * s), ty: 600 + 80 * Math.sin(2 * Math.PI * 2.3 * s), scale: 150 + 20 * Math.sin(2 * Math.PI * s) }; }), 6, 30);
ok(r.length === 0, 'a shaking phone (face sliding around the picture) does nothing');
r = run(motion(function (s) { return 12 * Math.sin(2 * Math.PI * 2 * s); }, function (s) { return 12 * Math.cos(2 * Math.PI * 2 * s); }), 4, 30);
ok(r.length === 0, 'circling the head is neither a nod nor a shake');
r = run(motion(burst(15, 2, 2, 0.5), zero), 8, 30);
ok(r.length === 1, 'one shake gives one event (cooldown stops repeats)');
// two gestures a few seconds apart both count
r = run(motion(function (s) { return burst(15, 2, 2, 0.5)(s) + burst(15, 2, 2, 5)(s); }, zero), 9, 30);
ok(r.length === 2 && r[0].type === 'shake' && r[1].type === 'shake', 'a second shake a few seconds later counts again');
// face lost halfway starts over
var det = G.createDetector(), ev = [], t0, ps2;
for (t0 = 0; t0 < 500; t0 += 33) { ps2 = pose(15 * Math.sin(2 * Math.PI * 2 * t0 / 1000), 0); det.push(t0, ps2.yaw, ps2.pitch); }
for (t0 = 2000; t0 < 2400; t0 += 33) { ps2 = pose(0, 0); var e1 = det.push(t0, ps2.yaw, ps2.pitch); if (e1) ev.push(e1); }
ok(ev.length === 0, 'losing the face for a moment clears half-finished gestures');
// thresholds can be tuned
r = run(motion(burst(3, 2, 3, 0.5), zero), 4, 30);
var r2 = run(motion(burst(3, 2, 3, 0.5), zero), 4, 30, { legYaw: 0.03 });
ok(r.length === 0 && r2.length === 1, 'a smaller yaw threshold makes the detector more sensitive');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
