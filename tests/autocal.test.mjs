// Synthetic check of AutoCal: a textured panorama "filmed" with a true FOV, while the app assumes another.
// Run: node tests/autocal.test.mjs
globalThis.document = { createElement: () => ({ getContext: () => ({}) }) };
const { AutoCal } = await import('../src/app/autocal.js');
// Every check prints OK or FAIL as its last value; any FAIL makes the script exit with code 1.
let failed = false;
const check = (...parts) => { console.log(...parts); if (parts.at(-1) !== 'OK') failed = true; };
const D2R = Math.PI / 180;

function view(yawDeg, pitchDeg) {
  const y = yawDeg * D2R, p = pitchDeg * D2R;
  const F = [Math.cos(p) * Math.sin(y), Math.cos(p) * Math.cos(y), Math.sin(p)];
  const Rr = [Math.cos(y), -Math.sin(y), 0], B = [-F[0], -F[1], -F[2]];
  const U = [B[1] * Rr[2] - B[2] * Rr[1], B[2] * Rr[0] - B[0] * Rr[2], B[0] * Rr[1] - B[1] * Rr[0]];
  return [...Rr, ...U, ...B];
}
// panorama texture: deterministic blobs + skyline
const blobs = Array.from({ length: 400 }, (_, i) => ({ az: (i * 137.5) % 360, alt: ((i * 61.8) % 70) - 10, r: 1 + (i % 5), v: 60 + (i * 37) % 190 }));
function tex(az, alt) {
  let v = alt < 3 * Math.sin(az * D2R * 7) + 2 ? 40 : 15;
  for (const b of blobs) { let da = ((az - b.az + 540) % 360) - 180; if (Math.abs(da) > 8 || Math.abs(alt - b.alt) > 8) continue;
    const d2 = da * da + (alt - b.alt) ** 2; if (d2 < b.r * b.r) v = Math.max(v, b.v); }
  return v;
}
const scr = { W: 390, H: 844, cx: 195, cy: 422 }, vw = 720, vh = 1280, aw = 160, ah = Math.round(160 * vh / vw);
const scale = Math.max(scr.W / vw, scr.H / vh), k = scale * vw / aw;
const fOf = fov => (Math.max(vw, vh) / 2) / Math.tan(fov * D2R / 2) * scale;
function render(V, fTrue, moon) {
  const px = new Float32Array(aw * ah);
  for (let v = 0; v < ah; v++) for (let u = 0; u < aw; u++) {
    const x = (u + 0.5 - aw / 2) * k, y = (v + 0.5 - ah / 2) * k;
    const rx = x / fTrue, ry = -y / fTrue, rz = -1;
    const w = [V[0] * rx + V[3] * ry + V[6] * rz, V[1] * rx + V[4] * ry + V[7] * rz, V[2] * rx + V[5] * ry + V[8] * rz];
    const n = Math.hypot(...w), az = (Math.atan2(w[0], w[1]) / D2R + 360) % 360, alt = Math.asin(w[2] / n) / D2R;
    let val = tex(az, alt);
    if (moon && Math.hypot(((az - moon.az + 540) % 360) - 180, alt - moon.alt) < 0.6) val = 255;
    px[v * aw + u] = val;
  }
  return { px, aw, ah, rgb: [80, 80, 80] };
}
const project = (v, V, f) => {
  const x = V[0] * v[0] + V[1] * v[1] + V[2] * v[2], y = V[3] * v[0] + V[4] * v[1] + V[5] * v[2], z = V[6] * v[0] + V[7] * v[1] + V[8] * v[2];
  return z > -0.02 ? null : [scr.cx + f * x / -z, scr.cy - f * y / -z];
};

// 1) FOV: true 70°, assumed 60°
let fovAssumed = Number(process.env.FA || 60), got = null;
const cal = new AutoCal({ videoWidth: vw, videoHeight: vh });
let frame;
cal.grab = () => frame;
let first = null;
for (let i = 0; i < Number(process.env.N || 120); i++) {
  const t = i * 100, yaw = 150 + 25 * Math.sin(i / 6), pitch = Number(process.env.P ?? 20) + Number(process.env.PA ?? 6) * Math.cos(i / 9);
  const V = view(yaw, pitch);
  frame = render(V, fOf(70));
  cal.lastT = -1e9;
  cal.step({ now: t, V, f: fOf(fovAssumed), ...scr, scale, bodies: [], project, calibrate: true, alt: pitch, sunAlt: 10,
    fovFromF: f => 2 * Math.atan((Math.max(vw, vh) / 2) / (f / scale)) / D2R,
    onFov: (deg, f1) => { if (first == null) first = deg; fovAssumed = f1 ? deg : fovAssumed + (deg - fovAssumed) * 0.3; got = fovAssumed; }, onHeading: () => {} });
}
check(`FOV true 70°, assumed ${process.env.FA || 60}° -> first ${first && first.toFixed(2)}, after ${Number(process.env.N || 120) / 10} s (${process.env.N || 120} frames of 100 ms)`, got && got.toFixed(2), got && Math.abs(got - 70) < 1 ? 'OK' : 'FAIL');

// 2) Heading: compass off by 4°, Moon in view
const moon = { id: 'Moon', es: 'Luna', az: 150, alt: 30 };
moon.v = [Math.cos(30 * D2R) * Math.sin(150 * D2R), Math.cos(30 * D2R) * Math.cos(150 * D2R), Math.sin(30 * D2R)];
let corr = null;
const cal2 = new AutoCal({ videoWidth: vw, videoHeight: vh });
cal2.grab = () => frame;
for (let i = 0; i < 20 && corr == null; i++) {
  const trueYaw = 148 + i * 0.1;
  frame = render(view(trueYaw, 28), fOf(70), moon);
  cal2.lastT = -1e9;
  cal2.step({ now: i * 100, V: view(trueYaw - 4, 28), f: fOf(70), ...scr, scale, bodies: [moon], project, calibrate: true, alt: 28, sunAlt: 10,
    fovFromF: () => 70, onFov: () => {}, onHeading: (d) => { corr = d; } });
}
check('Heading error -4° (model az = true - 4) -> correction', corr && corr.toFixed(2), '(expected ≈ +3.2 = 80% of +4)', corr && Math.abs(corr - 3.2) < 0.6 ? 'OK' : 'FAIL');

if (failed) process.exitCode = 1;
