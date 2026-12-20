// Synthetic check of the star-pattern compass correction and the indoor detector.
// Run: node tests/stars.test.mjs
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
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// catalogue: 70 bright stars spread over the sky
const cat = Array.from({ length: 70 }, () => ({ az: rnd() * 360, alt: 5 + rnd() * 75, mag: rnd() * 3 }));

// Renders the frame the camera would see (true heading) at analysis width aw.
function renderFrame(V, f, aw, extras = []) {
  const ah = Math.round(aw * vh / vw), k = scale * vw / aw;
  const px = new Float32Array(aw * ah);
  for (let i = 0; i < px.length; i++) px[i] = 18 + rnd() * 8; // dark noisy sky
  const blob = (u, v, amp, sig) => {
    const R = Math.ceil(sig * 3);
    for (let y = Math.floor(v - R); y <= v + R; y++) for (let x = Math.floor(u - R); x <= u + R; x++) {
      if (x < 0 || y < 0 || x >= aw || y >= ah) continue;
      px[y * aw + x] = Math.min(255, px[y * aw + x] + amp * Math.exp(-((x - u) ** 2 + (y - v) ** 2) / (2 * sig * sig)));
    }
  };
  for (const s of [...cat.filter(c => c.mag < Number(process.env.VIS || 9)), ...extras]) {
    const w = [Math.cos(s.alt * D2R) * Math.sin(s.az * D2R), Math.cos(s.alt * D2R) * Math.cos(s.az * D2R), Math.sin(s.alt * D2R)];
    const p = project(w, V, f);
    if (!p) continue;
    const u = (p[0] - scr.cx) / k + aw / 2, v = (p[1] - scr.cy) / k + ah / 2;
    blob(u, v, s.amp ?? 200 - s.mag * 50, s.sig ?? 1.1);
  }
  return { px, aw, ah };
}

// 1) Heading: compass reads 3° less than the truth; a streetlight-sized blob and two spurious points.
const extras = [{ az: 205, alt: 20, amp: 230, sig: 6 }, { az: 190, alt: 33, amp: 150 }, { az: 214, alt: 41, amp: 150 }];
const cal = new AutoCal({ videoWidth: vw, videoHeight: vh, readyState: 4 });
let corr = null, frame;
cal.grab = () => ({ px: new Float32Array(160 * 284).fill(20), aw: 160, ah: 284, rgb: [20, 20, 22] });
// stars() draws the 480 px frame through the canvas: stub drawImage/getImageData with our render
cal.gS = { drawImage() {}, getImageData: () => {
  const d = new Uint8ClampedArray(frame.px.length * 4);
  for (let i = 0; i < frame.px.length; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = frame.px[i];
  return { data: d };
} };
cal.cvS = { width: 0, height: 0 };
const f = fOf(66);
for (let i = 0; i < 60 && corr == null; i++) {
  const trueYaw = 200 + Math.sin(i / 5) * 3, pitch = 35;
  frame = renderFrame(view(trueYaw, pitch), f, 480, extras);
  cal.lastT = -1e9; cal.starT = -1e9;
  cal.step({ now: i * 400, V: view(trueYaw - Number(process.env.ERR || 3), pitch), f, ...scr, scale, bodies: [], project, calibrate: true, alt: pitch, sunAlt: -20,
    stars: () => cat.map(s => ({ az: s.az, alt: s.alt })), exposure: () => null,
    fovFromF: () => 66, onFov: () => {}, onHeading: d => { corr = d; } });
}
const ERR = Number(process.env.ERR || 3), want = ERR * 0.8;
check(`Heading off by ${ERR}° (stars to mag ${process.env.VIS || 3}) -> correction`, corr && corr.toFixed(2), `(expected ≈ ${want.toFixed(1)})`, corr && Math.abs(corr - want) < 0.4 ? 'OK' : 'FAIL');

// 2) No false correction when the compass is right
const cal3 = Object.assign(new AutoCal({ videoWidth: vw, videoHeight: vh, readyState: 4 }), { grab: cal.grab, gS: cal.gS, cvS: { width: 0, height: 0 } });
let corr3 = null;
for (let i = 0; i < 40; i++) {
  const yaw = 120 + i * 0.3;
  frame = renderFrame(view(yaw, 40), f, 480, extras);
  cal3.lastT = -1e9; cal3.starT = -1e9;
  cal3.step({ now: i * 400, V: view(yaw, 40), f, ...scr, scale, bodies: [], project, calibrate: true, alt: 40, sunAlt: -20,
    stars: () => cat.map(s => ({ az: s.az, alt: s.alt })), exposure: () => null, fovFromF: () => 66, onFov: () => {}, onHeading: d => { corr3 = d; } });
}
check('Heading correct -> correction', corr3, corr3 == null ? 'OK' : 'FAIL');

// 3) Indoors: lit ceiling at night (no exposure data), then sky again
const cal2 = new AutoCal({ videoWidth: vw, videoHeight: vh, readyState: 0 });
let state = null, t = 0;
const run = (luma, secs, alt = 70) => { for (let i = 0; i < secs * 10; i++, t += 100) {
  cal2.grab = () => ({ px: new Float32Array(160 * 284).fill(luma), aw: 160, ah: 284, rgb: [luma, luma, luma] });
  cal2.step({ now: t, V: view(0, alt), f, ...scr, scale, bodies: [], project, calibrate: true, alt, sunAlt: -20, stars: () => [], exposure: () => null,
    fovFromF: () => 66, onFov: () => {}, onHeading: () => {}, onIndoor: v => { state = v; } });
} };
run(150, 1); const early = state;
run(150, 3); const on = state;
run(30, 3); const off = state;
check('Indoors at night: after 1 s', early, ', after 4 s', on, ', back outside', off, early == null && on === true && off === false ? 'OK' : 'FAIL');

// 4) Indoors by day with live exposure: ceiling 1/60 s ISO 400 vs sky 1/2000 s ISO 50
const cal4 = new AutoCal({ videoWidth: vw, videoHeight: vh, readyState: 0 });
let st4 = null; t = 0;
const run4 = (luma, ex, secs) => { for (let i = 0; i < secs * 10; i++, t += 100) {
  cal4.grab = () => ({ px: new Float32Array(160 * 284).fill(luma), aw: 160, ah: 284, rgb: [luma, luma, luma] });
  cal4.step({ now: t, V: view(0, 60), f, ...scr, scale, bodies: [], project, calibrate: true, alt: 60, sunAlt: 30, stars: () => [], exposure: () => ex,
    fovFromF: () => 66, onFov: () => {}, onHeading: () => {}, onIndoor: v => { st4 = v; } });
} };
run4(180, { t: 5, iso: 50 }, 2); const sky = st4;
run4(130, { t: 166, iso: 400 }, 4); const ceil = st4;
run4(180, { t: 5, iso: 50 }, 4); const sky2 = st4;
check('Indoors by day (exposure): sky', sky, ', ceiling', ceil, ', sky again', sky2, sky == null && ceil === true && sky2 === false ? 'OK' : 'FAIL');

if (failed) process.exitCode = 1;
