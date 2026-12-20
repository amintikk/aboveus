// End-to-end synthetic check of the sky alignment: the sensors are off in compass and tilt and the app
// assumes the wrong field of view; the camera "films" the true sky. AutoCal must find the Sun (by day) or
// the star pattern (at night) and SkyCal must recover all three errors.
// Run: node tests/skycal.test.mjs
globalThis.document = { createElement: () => ({ getContext: () => ({}) }) };
const { AutoCal } = await import('../src/app/autocal.js');
const { quat } = await import('../src/app/orientation.js');
const { modelView } = await import('../src/app/skycal.js');
let failed = false;
const check = (...parts) => { console.log(...parts); if (parts.at(-1) !== 'OK') failed = true; };
const D2R = Math.PI / 180;
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const scr = { W: 412, H: 860, cx: 206, cy: 430 }, vw = 1080, vh = 1920;
const scale = Math.max(scr.W / vw, scr.H / vh);
const fOf = fov => (Math.max(vw, vh) / 2) / Math.tan(fov * D2R / 2) * scale;
const fovOf = f => 2 * Math.atan((Math.max(vw, vh) / 2) / (f / scale)) / D2R;
const enu = (az, alt) => [Math.cos(alt * D2R) * Math.sin(az * D2R), Math.cos(alt * D2R) * Math.cos(az * D2R), Math.sin(alt * D2R)];
const devQ = (yaw, pitch, roll = 0) => quat.fromEuler(-yaw * D2R, (90 + pitch) * D2R, roll * D2R);
const project = (v, V, f) => {
  const x = V[0] * v[0] + V[1] * v[1] + V[2] * v[2], y = V[3] * v[0] + V[4] * v[1] + V[5] * v[2], z = V[6] * v[0] + V[7] * v[1] + V[8] * v[2];
  return z > -0.02 ? null : [scr.cx + f * x / -z, scr.cy - f * y / -z];
};

// Runs AutoCal over a sequence of still pointings; returns the final model.
function run({ truth, model, pointings, frameFor, sunAlt, bodies = [], catalog }) {
  const cal = new AutoCal({ videoWidth: vw, videoHeight: vh, readyState: 4 });
  let frame;
  cal.grab = () => frame.small;
  cal.gS = { drawImage() {}, getImageData: () => {
    const px = frame.big.px, d = new Uint8ClampedArray(px.length * 4);
    for (let i = 0; i < px.length; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = px[i];
    return { data: d };
  } };
  cal.cvS = { width: 0, height: 0 };
  let t = 0, solves = 0;
  for (const [yaw, pitch, roll] of pointings) {
    const q = devQ(yaw, pitch, roll);
    const Vt = modelView({ q, sa: 0 }, truth.head, truth.tilt);
    frame = frameFor(Vt, truth.f);
    for (let rep = 0; rep < 3; rep++) {
      t += 400;
      cal.lastT = -1e9; cal.starT = -1e9;
      const V = modelView({ q, sa: 0 }, model.head, model.tilt);
      cal.step({ now: t, V, f: model.f, ...scr, scale, bodies, project, calibrate: true, alt: pitch, sunAlt, exposure: () => null,
        still: true, qRaw: q, sa: 0, minDim: Math.min(scr.W, scr.H), model: { ...model }, catalog,
        fovFromF: fovOf, onFov: () => {}, onIndoor: () => {},
        onSolve: r => { solves++; model.head = r.head; model.tilt = r.tilt; if (r.f) model.f = r.f; } });
    }
  }
  return { ...model, solves };
}

// ---------- 1) Day: the Sun ----------
{
  const sun = { id: 'Sun', es: 'Sol', kind: 'sun', az: 187.8, alt: 25.6 };
  sun.v = enu(sun.az, sun.alt);
  const truth = { head: 4, tilt: 6, f: fOf(52) };
  // daylight frame at 160 px: blue-grey sky with gradient, a bright cloud bank, the Sun saturated with glare
  const frameFor = (V, f) => {
    const aw = 160, ah = Math.round(160 * vh / vw), k = scale * vw / aw, px = new Float32Array(aw * ah);
    const cloud = enu(196, 20);
    for (let v = 0; v < ah; v++) for (let u = 0; u < aw; u++) {
      const x = (u + 0.5 - aw / 2) * k, y = (v + 0.5 - ah / 2) * k;
      const rx = x / f, ry = -y / f, rz = -1;
      const w = [V[0] * rx + V[3] * ry + V[6] * rz, V[1] * rx + V[4] * ry + V[7] * rz, V[2] * rx + V[5] * ry + V[8] * rz];
      const n = Math.hypot(...w); w[0] /= n; w[1] /= n; w[2] /= n;
      const dS = Math.acos(Math.min(1, w[0] * sun.v[0] + w[1] * sun.v[1] + w[2] * sun.v[2])) / D2R;
      const dC = Math.acos(Math.min(1, w[0] * cloud[0] + w[1] * cloud[1] + w[2] * cloud[2])) / D2R;
      let val = 150 + 40 * w[2] + (rnd() - 0.5) * 6;           // sky
      if (dC < 4) val = Math.max(val, 252 - dC * 4);           // sunlit cloud, partly saturated
      if (dS < 1.2) val = 255;                                 // the Sun's saturated core (with bloom)
      else val = Math.max(val, 255 - (dS - 1.2) * 22);         // glare
      if (w[2] < 0) val = 70;                                  // ground
      px[v * aw + u] = Math.min(255, val);
    }
    return { small: { px, aw, ah, rgb: [140, 160, 190] } };
  };
  const pointings = [];
  for (let i = 0; i < 10; i++) pointings.push([sun.az - truth.head + 9 * Math.sin(i * 1.9), sun.alt - 6 + 8 * Math.cos(i * 2.6), 3 * Math.sin(i)]);
  const got = run({ truth, model: { head: 0, tilt: 0, f: fOf(66) }, pointings, frameFor, sunAlt: sun.alt, bodies: [sun] });
  const ok = Math.abs(got.head - truth.head) < 0.35 && Math.abs(got.tilt - truth.tilt) < 0.35 && Math.abs(fovOf(got.f) - 52) < 1.5;
  check(`Sun: truth heading +4°, tilt +6°, FOV 52° (app assumed 0, 0, 66°) -> heading ${got.head.toFixed(2)}, tilt ${got.tilt.toFixed(2)}, FOV ${fovOf(got.f).toFixed(1)} after ${got.solves} fits`, ok ? 'OK' : 'FAIL');
}

// ---------- 1b) Night: the Moon ----------
{
  const moon = { id: 'Moon', es: 'Luna', kind: 'moon', az: 120, alt: 40 };
  moon.v = enu(moon.az, moon.alt);
  const truth = { head: 5, tilt: -3, f: fOf(58) };
  const frameFor = (V, f) => {
    const aw = 160, ah = Math.round(160 * vh / vw), k = scale * vw / aw, px = new Float32Array(aw * ah);
    for (let v = 0; v < ah; v++) for (let u = 0; u < aw; u++) {
      const x = (u + 0.5 - aw / 2) * k, y = (v + 0.5 - ah / 2) * k;
      const rx = x / f, ry = -y / f, rz = -1;
      const w = [V[0] * rx + V[3] * ry + V[6] * rz, V[1] * rx + V[4] * ry + V[7] * rz, V[2] * rx + V[5] * ry + V[8] * rz];
      const n = Math.hypot(...w); w[0] /= n; w[1] /= n; w[2] /= n;
      const d = Math.acos(Math.min(1, w[0] * moon.v[0] + w[1] * moon.v[1] + w[2] * moon.v[2])) / D2R;
      px[v * aw + u] = d < 0.4 ? 255 : Math.max(14 + rnd() * 6, 200 - d * 120);
    }
    return { small: { px, aw, ah, rgb: [20, 20, 24] }, big: { px: new Float32Array(480 * 853).fill(15), aw: 480, ah: 853 } };
  };
  const pointings = [];
  for (let i = 0; i < 10; i++) pointings.push([moon.az - truth.head + 10 * Math.sin(i * 1.7), moon.alt + 3 + 9 * Math.cos(i * 2.2), 0]);
  const got = run({ truth, model: { head: 0, tilt: 0, f: fOf(66) }, pointings, frameFor, sunAlt: -30, bodies: [moon], catalog: () => [] });
  const ok = Math.abs(got.head - truth.head) < 0.3 && Math.abs(got.tilt - truth.tilt) < 0.3 && Math.abs(fovOf(got.f) - 58) < 1.5;
  check(`Moon: truth heading +5°, tilt -3°, FOV 58° (app assumed 0, 0, 66°) -> heading ${got.head.toFixed(2)}, tilt ${got.tilt.toFixed(2)}, FOV ${fovOf(got.f).toFixed(1)} after ${got.solves} fits`, ok ? 'OK' : 'FAIL');
}

// ---------- 2) Night: star pattern ----------
// ~900 stars to magnitude 3.2 over the whole sky, as many as in the real catalogue (N(<m) grows ~x3 per magnitude)
const cat = Array.from({ length: 900 }, () => {
  const z = 2 * rnd() - 1, az = rnd() * 360;
  return { az, alt: Math.asin(z) / D2R, mag: Math.max(-1.4, 3.2 + 2 * Math.log10(rnd())) };
}).filter(c => c.alt > 6);
cat.forEach(c => { c.v = enu(c.az, c.alt); });
const catalog = () => cat.map(c => ({ v: c.v, mag: c.mag }));
function starFrame(V, f, extras) {
  const aw = 480, ah = Math.round(aw * vh / vw), k = scale * vw / aw, px = new Float32Array(aw * ah);
  for (let i = 0; i < px.length; i++) px[i] = 18 + rnd() * 8;
  const blob = (u, v, amp, sig) => {
    const R = Math.ceil(sig * 3);
    for (let y = Math.floor(v - R); y <= v + R; y++) for (let x = Math.floor(u - R); x <= u + R; x++) {
      if (x < 0 || y < 0 || x >= aw || y >= ah) continue;
      px[y * aw + x] = Math.min(255, px[y * aw + x] + amp * Math.exp(-((x - u) ** 2 + (y - v) ** 2) / (2 * sig * sig)));
    }
  };
  for (const s of [...cat.filter(c => c.mag < 2.8), ...extras]) { // the camera sees down to ~2.8
    const p = project(s.v, V, f);
    if (!p) continue;
    blob((p[0] - scr.cx) / k + aw / 2, (p[1] - scr.cy) / k + ah / 2, s.amp ?? Math.min(230, 120 * 10 ** (-0.4 * (s.mag - 1.5))), s.sig ?? 1.1);
  }
  return { small: { px: new Float32Array(160 * 284).fill(20), aw: 160, ah: 284, rgb: [20, 20, 22] }, big: { px, aw, ah } };
}
{
  const extras = [{ v: enu(205, 20), amp: 230, sig: 6 }, { v: enu(190, 33), amp: 150 }, { v: enu(214, 41), amp: 150 }];
  const truth = { head: -3, tilt: -4, f: fOf(60) };
  const pointings = [];
  for (let i = 0; i < 12; i++) pointings.push([200 + 25 * Math.sin(i * 0.9), 35 + 12 * Math.cos(i * 1.3), 2 * Math.sin(i * 2)]);
  const got = run({ truth, model: { head: 0, tilt: 0, f: fOf(66) }, pointings, frameFor: (V, f) => starFrame(V, f, extras), sunAlt: -20, catalog });
  const ok = Math.abs(got.head - truth.head) < 0.3 && Math.abs(got.tilt - truth.tilt) < 0.3 && Math.abs(fovOf(got.f) - 60) < 1;
  check(`Stars: truth heading -3°, tilt -4°, FOV 60° (app assumed 0, 0, 66°) -> heading ${got.head.toFixed(2)}, tilt ${got.tilt.toFixed(2)}, FOV ${fovOf(got.f).toFixed(1)} after ${got.solves} fits`, ok ? 'OK' : 'FAIL');
}
{
  // a correct model must stay put
  const truth = { head: 0, tilt: 0, f: fOf(66) };
  const pointings = [];
  for (let i = 0; i < 10; i++) pointings.push([120 + i * 4, 40 + 5 * Math.sin(i), 0]);
  const got = run({ truth, model: { ...truth }, pointings, frameFor: (V, f) => starFrame(V, f, []), sunAlt: -20, catalog });
  const ok = Math.abs(got.head) < 0.15 && Math.abs(got.tilt) < 0.15 && Math.abs(fovOf(got.f) - 66) < 0.5;
  check(`Stars, model already right -> heading ${got.head.toFixed(2)}, tilt ${got.tilt.toFixed(2)}, FOV ${fovOf(got.f).toFixed(1)}`, ok ? 'OK' : 'FAIL');
}
{
  // no stars at all (cloudy night, a few lamps): nothing must change
  const truth = { head: 0, tilt: 0, f: fOf(66) };
  const lamps = [{ v: enu(150, 12), amp: 240, sig: 5 }, { v: enu(160, 18), amp: 200, sig: 1.2 }, { v: enu(170, 25), amp: 180, sig: 1.2 }, { v: enu(140, 30), amp: 170, sig: 1 }];
  const empty = () => [];
  const pointings = [];
  for (let i = 0; i < 8; i++) pointings.push([155 + i * 2, 20, 0]);
  const got = run({ truth, model: { head: 0, tilt: 0, f: fOf(66) }, pointings, frameFor: (V, f) => starFrame(V, f, lamps), sunAlt: -20, catalog: () => catalog().filter(c => c.mag > 9).concat(empty()) });
  check(`Cloudy night with lamps -> ${got.solves} fits`, got.solves === 0 ? 'OK' : 'FAIL');
}

if (failed) process.exitCode = 1;
