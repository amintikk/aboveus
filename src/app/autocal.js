// Automatic calibration from the camera image:
//  1. Field of view: compares how far the image moves between frames with how far the sensors say
//     the phone turned (only until the sky itself has measured it, see 2).
//  2. Sky alignment: while the phone is still, finds the Sun (by day), the Moon (at night) or a pattern of
//     bright stars and planets in the image, and stores where they really are. SkyCal (skycal.js) fits
//     compass, vertical offset and field of view to those samples.
//  3. Indoors: recognises a ceiling (lit at night, dim and textured by day) and pauses calibration.
import { SkyCal } from './skycal.js';

const W = 160; // analysis width in video pixels
const WS = 480; // star analysis width
const D2R = Math.PI / 180;

export class AutoCal {
  constructor(video) {
    this.video = video;
    this.cv = document.createElement('canvas');
    this.g = this.cv.getContext('2d', { willReadFrequently: true });
    this.prev = null;        // {prof:{x,y}, view, f, t}
    this.fovSamples = [];
    this.lastT = 0;
    this.fovLocked = false;  // a stable estimate was applied this session
    this.cvS = document.createElement('canvas');
    this.gS = this.cvS.getContext('2d', { willReadFrequently: true });
    this.starT = 0;
    this.indoor = false;     // current verdict
    this.indoorScore = 0;    // seconds of evidence, positive = indoors
    this.sceneT = 0;
    this.expSeen = null;     // exposure values seen, to know whether the browser reports them live
    this.sky = new SkyCal();
    this.skyF = false;       // the sky measured the field of view: image flow is no longer needed
    this.found = null;       // last detection, for the interface: {src, t}
  }

  reset() { this.prev = null; this.fovSamples = []; this.fovLocked = false; this.sky.reset(); this.skyF = false; }

  // Grabs a small grey frame; returns {px, aw, ah} or null.
  grab() {
    const v = this.video;
    if (!v.videoWidth || v.readyState < 2) return null;
    const aw = W, ah = Math.round(W * v.videoHeight / v.videoWidth);
    if (this.cv.width !== aw || this.cv.height !== ah) { this.cv.width = aw; this.cv.height = ah; }
    this.g.drawImage(v, 0, 0, aw, ah);
    const d = this.g.getImageData(0, 0, aw, ah).data;
    const px = new Float32Array(aw * ah);
    let r = 0, gr = 0, b = 0;
    for (let i = 0, j = 0; j < px.length; i += 4, j++) { px[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; r += d[i]; gr += d[i + 1]; b += d[i + 2]; }
    const n = px.length;
    return { px, aw, ah, rgb: [r / n, gr / n, b / n] };
  }

  // ctx: {now, V (raw view), f (focal px incl. zoom), cx, cy, scale (video->screen incl. zoom), W, H, project(v, V, f)->[x,y]|null,
  //       bodies, onFov(deg), fovFromF(f)->deg}
  //       calibrate (bool), alt (camera altitude, deg), sunAlt, exposure() -> {t, iso}|null,
  //       onIndoor(bool)
  //       still (phone steady for a moment), qRaw (sensor quaternion without heading correction), sa (screen
  //       angle), model {head, tilt, f}, minDim, catalog() -> [{v, mag}], onSolve(result)
  step(ctx) {
    if (ctx.now - this.lastT < 90) return;
    const dt = Math.min(0.5, (ctx.now - this.lastT) / 1000);
    this.lastT = ctx.now;
    const fr = this.grab();
    if (!fr) return;
    this.scene(fr, ctx, dt);
    if (!ctx.calibrate || this.indoor) { this.prev = null; return; }
    if (!this.skyF) this.flow(fr, ctx);
    if (ctx.still && ctx.qRaw) {
      this.bright(fr, ctx);
      if (ctx.sunAlt < -8 && ctx.now - this.starT > 350) { this.starT = ctx.now; this.stars(ctx); }
    }
    const r = this.sky.update(ctx.model, { now: ctx.now, minDim: ctx.minDim });
    if (r) { if (r.f) this.skyF = true; ctx.onSolve(r); }
  }

  sample(ctx, pts, src) {
    this.sky.add({ t: ctx.now, q: ctx.qRaw, sa: ctx.sa, pts, src });
    this.found = { src, t: ctx.now };
  }

  // ---------- 4. indoors ----------
  // Evidence only counts when the phone points well above the horizon, where outdoors there is only sky.
  // With live exposure data (Android): scene luminance = brightness / (exposure time x ISO). A daylight sky
  // is thousands of times brighter than a ceiling; a night sky far darker than a lit room.
  // Without it (iOS): at night, a bright frame pointing up means a lit ceiling.
  scene(fr, ctx, dt) {
    let vote = 0; // +1 indoors, -1 outdoors, 0 unknown
    const [r, g, b] = fr.rgb, luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const ex = ctx.exposure ? ctx.exposure() : null;
    if (ex && ex.t > 0) {
      const key = ex.t * (ex.iso || 100);
      if (!this.expSeen) this.expSeen = { min: key, max: key };
      this.expSeen.min = Math.min(this.expSeen.min, key); this.expSeen.max = Math.max(this.expSeen.max, key);
    }
    const live = ex && ex.t > 0 && this.expSeen && this.expSeen.max > this.expSeen.min * 1.5;
    if (ctx.alt > 35) {
      if (live) {
        // exposure time in 100 µs units (Image Capture spec)
        const L = luma / (ex.t * 1e-4 * (ex.iso || 100));
        if (ctx.sunAlt > 3) vote = L < 400 ? 1 : L > 1500 ? -1 : 0;
        else if (ctx.sunAlt < -8) vote = L > 3 ? 1 : L < 0.8 ? -1 : 0;
      } else if (ctx.sunAlt < -8) {
        vote = luma > 105 ? 1 : luma < 70 ? -1 : 0;
      } else if (ctx.sunAlt > 3 && b > r + 12 && b > 90) {
        vote = -1; // blue sky
      }
    }
    // hysteresis: 2.5 s of evidence to switch on, 2 s to switch off; unknown decays slowly toward outdoors
    this.indoorScore = Math.max(-2, Math.min(3, this.indoorScore + (vote > 0 ? dt : vote < 0 ? -dt : -dt * 0.1)));
    const was = this.indoor;
    if (!this.indoor && this.indoorScore >= 2.5) this.indoor = true;
    else if (this.indoor && this.indoorScore <= 0.5) this.indoor = false;
    if (was !== this.indoor) { if (this.indoor) this.reset(); if (ctx.onIndoor) ctx.onIndoor(this.indoor); }
  }

  // ---------- 2b. star pattern ----------
  // Detects point sources (local maxima well above a smoothed background, small footprint) in a 480 px
  // frame and pairs them with the bright stars and planets the model puts on screen. Every pair votes for
  // the screen shift between model and image in a 2D histogram; a clear peak backed by 4+ different stars
  // is refined with a shift-and-scale fit and becomes one calibration sample.
  stars(ctx) {
    const v = this.video;
    if (!v.videoWidth || v.readyState < 2 || !ctx.catalog) return;
    const aw = WS, ah = Math.round(WS * v.videoHeight / v.videoWidth);
    if (this.cvS.width !== aw || this.cvS.height !== ah) { this.cvS.width = aw; this.cvS.height = ah; }
    this.gS.drawImage(v, 0, 0, aw, ah);
    const d = this.gS.getImageData(0, 0, aw, ah).data;
    const px = new Float32Array(aw * ah);
    for (let i = 0, j = 0; j < px.length; i += 4, j++) px[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const k = ctx.scale * (v.videoWidth / aw);
    const det = detectPoints(px, aw, ah).slice(0, 15).map(p => ({ o: [(p.u - aw / 2) * k, (p.v - ah / 2) * k] }));
    if (det.length < 4) return;
    const hw = ctx.W / 2 * 1.05, hh = ctx.H / 2 * 1.05, cat = [];
    for (const c of ctx.catalog()) {
      const p = ctx.project(c.v, ctx.V, ctx.f);
      if (!p) continue;
      const o = [p[0] - ctx.cx, p[1] - ctx.cy];
      if (Math.abs(o[0]) < hw * 1.25 && Math.abs(o[1]) < hh * 1.25) cat.push({ v: c.v, p: o, mag: c.mag });
    }
    if (cat.length < 4) return;
    cat.sort((a, b) => a.mag - b.mag);
    const m = matchStars(det, cat.slice(0, 20), ctx.f);
    if (m) this.sample(ctx, m, 'stars');
  }

  // ---------- 1. focal length from image motion ----------
  // The frame is split in 3x3 tiles. For each tile we predict where its content should move with the
  // focal length in use, then search along that direction for the real displacement. The median ratio
  // measured/predicted corrects the focal length; once both agree, the estimate is unbiased.
  flow(fr, ctx) {
    const { px, aw, ah } = fr;
    let energy = 0;
    for (let i = aw + 1; i < px.length - aw - 1; i += 3) energy += Math.abs(px[i + 1] - px[i - 1]) + Math.abs(px[i + aw] - px[i - aw]);
    energy /= px.length / 3;
    const cur = { px, V: ctx.V, f: ctx.f, energy };
    const prev = this.prev;
    this.prev = cur;
    if (!prev || energy < 2 || prev.energy < 2 || prev.px.length !== px.length) return;
    const Vp = prev.V, k = ctx.scale * (this.video.videoWidth / aw); // screen px per analysis px
    const ratios = [];
    let moved = 0;
    for (let ty = 0; ty < 3; ty++) for (let tx = 0; tx < 3; tx++) {
      const u0 = Math.round(aw * (0.08 + tx * 0.29)), v0 = Math.round(ah * (0.08 + ty * 0.29));
      const tw = Math.round(aw * 0.26), th = Math.round(ah * 0.26);
      const uc = u0 + tw / 2, vc = v0 + th / 2;
      // tile centre on screen -> world direction (previous view) -> screen now
      const x = (uc - aw / 2) * k, y = (vc - ah / 2) * k;
      const rx = x / prev.f, ry = -y / prev.f;
      const w = [Vp[0] * rx + Vp[3] * ry - Vp[6], Vp[1] * rx + Vp[4] * ry - Vp[7], Vp[2] * rx + Vp[5] * ry - Vp[8]];
      const p = ctx.project(w, ctx.V, ctx.f);
      if (!p) continue;
      const du = (p[0] - ctx.cx - x) / k, dv = (p[1] - ctx.cy - y) / k; // predicted, analysis px
      const L = Math.hypot(du, dv);
      if (L < 2 || L > aw * 0.25) continue;
      moved++;
      const ux = du / L, uy = dv / L;
      // search t in [0.45 L, 2.2 L] along the predicted direction
      let best = Infinity, bt = 0, worst = 0;
      const costs = [];
      const t0 = 0.45 * L, t1 = 2.2 * L, step = Math.max(0.25, L / 60);
      for (let t = t0; t <= t1; t += step) {
        const c = sad(prev.px, px, aw, ah, u0, v0, tw, th, ux * t, uy * t);
        costs.push([t, c]);
        if (c < best) { best = c; bt = t; }
        if (c > worst && isFinite(c)) worst = c;
      }
      if (!isFinite(best) || worst <= 0) continue;
      const i = costs.findIndex(c => c[0] === bt);
      if (i <= 0 || i >= costs.length - 1) continue; // at the edge of the search range
      const [, l] = costs[i - 1], [, r] = costs[i + 1];
      const den = l + r - 2 * best;
      const sub = den > 0 ? 0.5 * (l - r) / den * step : 0;
      if (1 - best / worst < 0.25) continue; // weak minimum: little texture here
      ratios.push((bt + sub) / L);
    }
    if (moved < 5 || ratios.length < 4) return;
    const r = median(ratios);
    if (median(ratios.map(x => Math.abs(x - r))) > 0.08 * r) return; // tiles disagree: roll, parallax or noise
    const fov = ctx.fovFromF(ctx.f * r);
    if (!(fov > 30 && fov < 120)) return;
    this.fovSamples.push(fov);
    if (this.fovSamples.length > 40) this.fovSamples.shift();
    if (this.fovSamples.length >= 10) {
      const m = median(this.fovSamples), mad = median(this.fovSamples.map(x => Math.abs(x - m)));
      if (mad / m < 0.05) { ctx.onFov(m, !this.fovLocked); this.fovLocked = true; this.fovSamples = []; }
    }
  }

  // ---------- 2a. the Sun and the Moon ----------
  bright(fr, ctx) {
    const { px, aw, ah } = fr;
    const k = ctx.scale * (this.video.videoWidth / aw); // screen px per analysis px
    const fA = ctx.f / k;                               // focal length in analysis px
    for (const b of ctx.bodies) {
      const isSun = b.id === 'Sun', isMoon = b.id === 'Moon';
      if (!(isSun || (isMoon && ctx.sunAlt < -3)) || b.alt < 2) continue;
      const p = ctx.project(b.v, ctx.V, ctx.f);
      if (!p) continue;
      const u = (p[0] - ctx.cx) / k + aw / 2, v = (p[1] - ctx.cy) / k + ah / 2;
      const rad = fA * Math.tan(18 * D2R); // search radius: 18°
      if (u < -rad || v < -rad || u > aw + rad || v > ah + rad) continue;
      const hit = isSun ? findSun(px, aw, ah, u, v, rad, fA) : findMoon(px, aw, ah, u, v, rad, fA);
      if (!hit) continue;
      this.sample(ctx, [{ o: [(hit.u - aw / 2) * k, (hit.v - ah / 2) * k], v: b.v.slice() }], isSun ? 'sun' : 'moon');
      return;
    }
  }
}

// The Sun in a daylight frame: the centre of the largest saturated core near where the model expects it.
// Saturated clouds and glare surround it, so the core is found as the densest saturated disc of ~1.2°.
export function findSun(px, aw, ah, u, v, rad, fA) {
  let peak = 0;
  for (let i = 0; i < px.length; i++) if (px[i] > peak) peak = px[i];
  if (peak < 235) return null;
  const thr = Math.max(235, peak - 6);
  const sat = new Uint8Array(px.length);
  let total = 0;
  for (let i = 0; i < px.length; i++) if (px[i] >= thr) { sat[i] = 1; total++; }
  if (total > px.length * 0.3) return null; // overexposed frame: no reliable centre
  const I = new Uint32Array((aw + 1) * (ah + 1));
  for (let y = 0; y < ah; y++) { let row = 0; for (let x = 0; x < aw; x++) { row += sat[y * aw + x]; I[(y + 1) * (aw + 1) + x + 1] = I[y * (aw + 1) + x + 1] + row; } }
  const box = (x, y, r) => {
    const x0 = Math.max(0, x - r), x1 = Math.min(aw, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(ah, y + r + 1);
    if (x1 <= x0 || y1 <= y0) return [0, 1];
    return [I[y1 * (aw + 1) + x1] - I[y0 * (aw + 1) + x1] - I[y1 * (aw + 1) + x0] + I[y0 * (aw + 1) + x0], (x1 - x0) * (y1 - y0)];
  };
  const rc = Math.max(1, Math.round(fA * Math.tan(1.2 * D2R)));
  let best = -1, bx = 0, by = 0;
  const x0 = Math.max(0, Math.floor(u - rad)), x1 = Math.min(aw - 1, Math.ceil(u + rad));
  const y0 = Math.max(0, Math.floor(v - rad)), y1 = Math.min(ah - 1, Math.ceil(v + rad));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!sat[y * aw + x] || (x - u) ** 2 + (y - v) ** 2 > rad * rad) continue;
    const [n] = box(x, y, rc);
    if (n > best) { best = n; bx = x; by = y; }
  }
  if (best < 0) return null;
  const [n0, a0] = box(bx, by, rc);
  if (n0 / a0 < 0.5) return null; // no solid core: a bright cloud edge, not the Sun
  // centroid of the saturated pixels within 2.5 core radii, twice
  let cxs = bx + 0.5, cys = by + 0.5;
  const R = rc * 2.5;
  for (let it = 0; it < 2; it++) {
    let su = 0, sv = 0, n = 0;
    for (let y = Math.max(0, Math.floor(cys - R)); y <= Math.min(ah - 1, Math.ceil(cys + R)); y++)
      for (let x = Math.max(0, Math.floor(cxs - R)); x <= Math.min(aw - 1, Math.ceil(cxs + R)); x++)
        if (sat[y * aw + x] && (x + 0.5 - cxs) ** 2 + (y + 0.5 - cys) ** 2 <= R * R) { su += x + 0.5; sv += y + 0.5; n++; }
    if (!n) return null;
    cxs = su / n; cys = sv / n;
  }
  return { u: cxs, v: cys };
}

// The Moon on a night frame: a compact bright blob whose size fits the Moon (plus some glare).
export function findMoon(px, aw, ah, u, v, rad, fA) {
  let n = 0;
  for (let i = 0; i < px.length; i++) if (px[i] > 235) n++;
  if (n === 0 || n > px.length * 0.04) return null; // nothing bright, or a bright scene
  const blob = findBlob(px, aw, ah, u, v, rad);
  if (!blob || blob.compact < 0.35) return null;
  const rMax = Math.max(2, fA * Math.tan(2.5 * D2R));
  if (blob.n > Math.PI * rMax * rMax) return null; // far bigger than the Moon: a lamp or a window
  return blob;
}

// Pairs detected points with catalogue stars: vote for the shift, then refine shift and scale.
// det: [{o}], cat: [{v, p}] (p = model screen offset). Returns [{o, v}] (4+ pairs) or null.
export function matchStars(det, cat, f) {
  const bs = f * Math.tan(0.7 * D2R), maxS = f * Math.tan(12 * D2R);
  // The field of view may be off too: vote at several scales and keep the clearest peak.
  let best = 0, second = 0, bestKey = 0, bins = null, s = 1;
  for (const sc of [0.84, 0.9, 0.95, 1, 1.05, 1.11, 1.18]) {
    const B = new Map();
    for (let i = 0; i < det.length; i++) for (let j = 0; j < cat.length; j++) {
      const dx = det[i].o[0] - sc * cat[j].p[0], dy = det[i].o[1] - sc * cat[j].p[1];
      if (dx * dx + dy * dy > maxS * maxS) continue;
      const key = (Math.round(dx / bs) + 500) * 1000 + Math.round(dy / bs) + 500;
      if (!B.has(key)) B.set(key, []);
      B.get(key).push({ i, j, dx, dy });
    }
    const around = key => { const out = []; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = B.get(key + a * 1000 + b); if (l) out.push(...l); } return out; };
    const score = list => Math.min(new Set(list.map(h => h.i)).size, new Set(list.map(h => h.j)).size);
    let b1 = 0, k1 = 0, b2 = 0;
    const scores = [];
    for (const key of B.keys()) { const sc2 = score(around(key)); scores.push([key, sc2]); if (sc2 > b1) { b1 = sc2; k1 = key; } }
    for (const [key, sc2] of scores) {
      const dx = Math.abs(Math.floor(key / 1000) - Math.floor(k1 / 1000)), dy = Math.abs((key % 1000) - (k1 % 1000));
      if (dx > 2 || dy > 2) b2 = Math.max(b2, sc2);
    }
    if (b1 > best || (b1 === best && b2 < second)) { best = b1; second = b2; bestKey = k1; bins = B; s = sc; }
  }
  if (best < 4 || best < second + 2) return null;
  const around = key => { const out = []; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = bins.get(key + a * 1000 + b); if (l) out.push(...l); } return out; };
  const hits = around(bestKey);
  let tx = median(hits.map(h => h.dx)), ty = median(hits.map(h => h.dy));
  let pairs = null;
  for (const tolDeg of [1.0, 0.5, 0.35]) {
    const tol = f * Math.tan(tolDeg * D2R);
    const cand = [];
    for (let j = 0; j < cat.length; j++) {
      const qx = s * cat[j].p[0] + tx, qy = s * cat[j].p[1] + ty;
      for (let i = 0; i < det.length; i++) { const e = Math.hypot(det[i].o[0] - qx, det[i].o[1] - qy); if (e < tol) cand.push({ i, j, e }); }
    }
    cand.sort((a, b) => a.e - b.e);
    const ui = new Set(), uj = new Set();
    pairs = [];
    for (const c of cand) if (!ui.has(c.i) && !uj.has(c.j)) { ui.add(c.i); uj.add(c.j); pairs.push(c); }
    if (pairs.length < 4) return null;
    // shift and scale: o = s * p + t
    let mpx = 0, mpy = 0, mox = 0, moy = 0;
    for (const c of pairs) { mpx += cat[c.j].p[0]; mpy += cat[c.j].p[1]; mox += det[c.i].o[0]; moy += det[c.i].o[1]; }
    mpx /= pairs.length; mpy /= pairs.length; mox /= pairs.length; moy /= pairs.length;
    let num = 0, den = 0;
    for (const c of pairs) { const ax = cat[c.j].p[0] - mpx, ay = cat[c.j].p[1] - mpy; num += ax * (det[c.i].o[0] - mox) + ay * (det[c.i].o[1] - moy); den += ax * ax + ay * ay; }
    s = den > (0.08 * f) ** 2 ? Math.max(0.7, Math.min(1.4, num / den)) : 1;
    tx = mox - s * mpx; ty = moy - s * mpy;
  }
  let err = 0;
  for (const c of pairs) err += (det[c.i].o[0] - (s * cat[c.j].p[0] + tx)) ** 2 + (det[c.i].o[1] - (s * cat[c.j].p[1] + ty)) ** 2;
  if (Math.sqrt(err / pairs.length) > f * Math.tan(0.3 * D2R)) return null;
  return pairs.map(c => ({ o: det[c.i].o.slice(), v: cat[c.j].v }));
}

// Point sources: residual over a 15 px box-blurred background, local maximum in 5x5, small footprint.
function detectPoints(px, aw, ah) {
  // integral image for the background
  const I = new Float64Array((aw + 1) * (ah + 1));
  for (let y = 0; y < ah; y++) { let row = 0; for (let x = 0; x < aw; x++) { row += px[y * aw + x]; I[(y + 1) * (aw + 1) + x + 1] = I[y * (aw + 1) + x + 1] + row; } }
  const R = 7, bg = (x, y) => {
    const x0 = Math.max(0, x - R), x1 = Math.min(aw, x + R + 1), y0 = Math.max(0, y - R), y1 = Math.min(ah, y + R + 1);
    return (I[y1 * (aw + 1) + x1] - I[y0 * (aw + 1) + x1] - I[y1 * (aw + 1) + x0] + I[y0 * (aw + 1) + x0]) / ((x1 - x0) * (y1 - y0));
  };
  // noise: median absolute residual on a sparse grid
  const res = [];
  for (let y = R; y < ah - R; y += 6) for (let x = R; x < aw - R; x += 6) res.push(Math.abs(px[y * aw + x] - bg(x, y)));
  const noise = Math.max(2, median(res) * 1.5);
  const thr = Math.max(22, noise * 6), out = [];
  for (let y = 3; y < ah - 3; y++) for (let x = 3; x < aw - 3; x++) {
    const i = y * aw + x, val = px[i];
    if (val < 60) continue;
    const r = val - bg(x, y);
    if (r < thr) continue;
    let isMax = true;
    for (let dy = -2; dy <= 2 && isMax; dy++) for (let dx = -2; dx <= 2; dx++) if ((dx || dy) && px[i + dy * aw + dx] > val) { isMax = false; break; }
    if (!isMax) continue;
    // footprint: pixels above half the peak residual in 9x9; stars are a few pixels, lamps and windows many
    const half = bg(x, y) + r / 2;
    let n = 0, su = 0, sv = 0, sw = 0;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || xx < 0 || yy >= ah || xx >= aw) continue;
      const p = px[yy * aw + xx];
      if (p > half) { n++; const w = p - half; su += xx * w; sv += yy * w; sw += w; }
    }
    if (n > 20) continue;
    out.push({ u: su / sw + 0.5, v: sv / sw + 0.5, r });
  }
  out.sort((a, b) => b.r - a.r);
  return out.slice(0, 40);
}

// Mean absolute difference between a tile of the previous frame and the current frame displaced by (du,dv),
// with each tile's mean removed (robust to exposure changes). Bilinear sampling, every 2nd pixel.
function sad(A, B, aw, ah, u0, v0, tw, th, du, dv) {
  let ma = 0, mb = 0, n = 0;
  const vals = [];
  for (let y = v0; y < v0 + th; y += 2) for (let x = u0; x < u0 + tw; x += 2) {
    const bx = x + du, by = y + dv;
    if (bx < 0 || by < 0 || bx >= aw - 1 || by >= ah - 1) continue;
    const ix = bx | 0, iy = by | 0, fx = bx - ix, fy = by - iy, j = iy * aw + ix;
    const b = (B[j] * (1 - fx) + B[j + 1] * fx) * (1 - fy) + (B[j + aw] * (1 - fx) + B[j + aw + 1] * fx) * fy;
    const a = A[y * aw + x];
    vals.push(a, b); ma += a; mb += b; n++;
  }
  if (n < (tw * th) / 4 * 0.5) return Infinity;
  ma /= n; mb /= n;
  let c = 0;
  for (let i = 0; i < vals.length; i += 2) c += Math.abs((vals[i] - ma) - (vals[i + 1] - mb));
  return c / n;
}

// Brightest compact blob near (u,v): flood fill from the brightest pixel in the search circle.
function findBlob(px, aw, ah, u, v, rad) {
  let bi = -1, bv = 235;
  const x0 = Math.max(0, Math.floor(u - rad)), x1 = Math.min(aw - 1, Math.ceil(u + rad));
  const y0 = Math.max(0, Math.floor(v - rad)), y1 = Math.min(ah - 1, Math.ceil(v + rad));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if ((x - u) ** 2 + (y - v) ** 2 > rad * rad) continue;
    const val = px[y * aw + x];
    if (val > bv) { bv = val; bi = y * aw + x; }
  }
  if (bi < 0) return null;
  const thr = Math.max(200, bv * 0.85), seen = new Uint8Array(px.length), stack = [bi];
  seen[bi] = 1;
  let n = 0, su = 0, sv = 0, minx = aw, maxx = 0, miny = ah, maxy = 0;
  while (stack.length && n < 4000) {
    const i = stack.pop(), x = i % aw, y = (i / aw) | 0;
    n++; su += x; sv += y;
    if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
    for (const j of [i - 1, i + 1, i - aw, i + aw]) {
      if (j < 0 || j >= px.length || seen[j]) continue;
      if (Math.abs((j % aw) - x) > 1) continue;
      seen[j] = 1;
      if (px[j] >= thr) stack.push(j);
    }
  }
  const bw = maxx - minx + 1, bh = maxy - miny + 1;
  return { u: su / n + 0.5, v: sv / n + 0.5, n, compact: n / (bw * bh) * Math.min(bw, bh) / Math.max(bw, bh) };
}

function mean(a) { let s = 0; for (const x of a) s += x; return s / a.length; }
function median(a) { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
