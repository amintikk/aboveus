// Synthetic check of the indoor detector (the star-pattern alignment is in skycal.test.mjs).
// Run: node tests/indoor.test.mjs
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
const scr = { W: 390, H: 844, cx: 195, cy: 422 }, vw = 720, vh = 1280;
const scale = Math.max(scr.W / vw, scr.H / vh);
const fOf = fov => (Math.max(vw, vh) / 2) / Math.tan(fov * D2R / 2) * scale;
const project = (v, V, f) => {
  const x = V[0] * v[0] + V[1] * v[1] + V[2] * v[2], y = V[3] * v[0] + V[4] * v[1] + V[5] * v[2], z = V[6] * v[0] + V[7] * v[1] + V[8] * v[2];
  return z > -0.02 ? null : [scr.cx + f * x / -z, scr.cy - f * y / -z];
};
const f = fOf(66);

// 1) Indoors: lit ceiling at night (no exposure data), then sky again
const cal2 = new AutoCal({ videoWidth: vw, videoHeight: vh, readyState: 0 });
let state = null, t = 0;
const run = (luma, secs, alt = 70) => { for (let i = 0; i < secs * 10; i++, t += 100) {
  cal2.grab = () => ({ px: new Float32Array(160 * 284).fill(luma), aw: 160, ah: 284, rgb: [luma, luma, luma] });
  cal2.step({ now: t, V: view(0, alt), f, ...scr, scale, bodies: [], project, calibrate: true, alt, sunAlt: -20, exposure: () => null,
    fovFromF: () => 66, onFov: () => {}, onHeading: () => {}, onIndoor: v => { state = v; } });
} };
run(150, 1); const early = state;
run(150, 3); const on = state;
run(30, 3); const off = state;
check('Indoors at night: after 1 s', early, ', after 4 s', on, ', back outside', off, early == null && on === true && off === false ? 'OK' : 'FAIL');

// 2) Indoors by day with live exposure: ceiling 1/60 s ISO 400 vs sky 1/2000 s ISO 50
const cal4 = new AutoCal({ videoWidth: vw, videoHeight: vh, readyState: 0 });
let st4 = null; t = 0;
const run4 = (luma, ex, secs) => { for (let i = 0; i < secs * 10; i++, t += 100) {
  cal4.grab = () => ({ px: new Float32Array(160 * 284).fill(luma), aw: 160, ah: 284, rgb: [luma, luma, luma] });
  cal4.step({ now: t, V: view(0, 60), f, ...scr, scale, bodies: [], project, calibrate: true, alt: 60, sunAlt: 30, exposure: () => ex,
    fovFromF: () => 66, onFov: () => {}, onHeading: () => {}, onIndoor: v => { st4 = v; } });
} };
run4(180, { t: 5, iso: 50 }, 2); const sky = st4;
run4(130, { t: 166, iso: 400 }, 4); const ceil = st4;
run4(180, { t: 5, iso: 50 }, 4); const sky2 = st4;
check('Indoors by day (exposure): sky', sky, ', ceiling', ceil, ', sky again', sky2, sky == null && ceil === true && sky2 === false ? 'OK' : 'FAIL');

if (failed) process.exitCode = 1;
