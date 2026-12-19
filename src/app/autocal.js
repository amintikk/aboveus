// Automatic calibration from the camera image:
//  1. Field of view: compares how far the image moves between frames with how far the sensors say
//     the phone turned. The ratio is the error of the focal length we use to draw the sky.
//  2. Compass: when the Moon or the Sun is in view, finds it in the image and corrects the heading.
const W = 160; // analysis width in video pixels

export class AutoCal {
  constructor(video) {
    this.video = video;
    this.cv = document.createElement('canvas');
    this.g = this.cv.getContext('2d', { willReadFrequently: true });
    this.prev = null;        // {prof:{x,y}, view, f, t}
    this.fovSamples = [];
    this.headSamples = [];
    this.lastT = 0;
    this.fovLocked = false;  // a stable estimate was applied this session
  }

  reset() { this.prev = null; this.fovSamples = []; this.headSamples = []; this.fovLocked = false; }

  // Grabs a small grey frame; returns {px, aw, ah} or null.
  grab() {
    const v = this.video;
    if (!v.videoWidth || v.readyState < 2) return null;
    const aw = W, ah = Math.round(W * v.videoHeight / v.videoWidth);
    if (this.cv.width !== aw || this.cv.height !== ah) { this.cv.width = aw; this.cv.height = ah; }
    this.g.drawImage(v, 0, 0, aw, ah);
    const d = this.g.getImageData(0, 0, aw, ah).data;
    const px = new Float32Array(aw * ah);
    for (let i = 0, j = 0; j < px.length; i += 4, j++) px[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return { px, aw, ah };
  }

  // ctx: {now, V (raw view), f (focal px incl. zoom), cx, cy, scale (video->screen incl. zoom), W, H, project(v, V, f)->[x,y]|null,
  //       bodies, onFov(deg), onHeading(deltaDeg, name), fovFromF(f)->deg}
  step(ctx) {
    if (ctx.now - this.lastT < 90) return;
    this.lastT = ctx.now;
    const fr = this.grab();
    if (!fr) return;
    this.flow(fr, ctx);
    this.bright(fr, ctx);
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

  // ---------- 2. heading from the Moon or the Sun ----------
  bright(fr, ctx) {
    const { px, aw, ah } = fr;
    let n = 0;
    for (let i = 0; i < px.length; i++) if (px[i] > 235) n++;
    if (n === 0 || n > px.length * 0.04) return; // nothing bright, or a bright daytime sky
    for (const b of ctx.bodies) {
      if ((b.id !== 'Moon' && b.id !== 'Sun') || b.alt < 3) continue;
      const p = ctx.project(b.v, ctx.V, ctx.f);
      if (!p) continue;
      // screen -> analysis pixel
      const k = ctx.scale * (this.video.videoWidth / aw);
      const u = (p[0] - ctx.cx) / k + aw / 2, v = (p[1] - ctx.cy) / k + ah / 2;
      const rad = (ctx.f * Math.tan(20 * Math.PI / 180)) / k; // search radius: 20°
      if (u < -rad || v < -rad || u > aw + rad || v > ah + rad) continue;
      const blob = findBlob(px, aw, ah, u, v, rad);
      if (!blob) continue;
      const area = (b.id === 'Sun' ? 0.03 : 0.012) * aw * ah;
      if (blob.n > area || blob.compact < 0.35) continue;
      // blob centroid -> screen -> world direction with our current model
      const x = (blob.u - aw / 2) * k + ctx.cx, y = (blob.v - ah / 2) * k + ctx.cy;
      const V = ctx.V, rx = (x - ctx.cx) / ctx.f, ry = -(y - ctx.cy) / ctx.f, rz = -1;
      const w = [V[0] * rx + V[3] * ry + V[6] * rz, V[1] * rx + V[4] * ry + V[7] * rz, V[2] * rx + V[5] * ry + V[8] * rz];
      const az = Math.atan2(w[0], w[1]) * 180 / Math.PI;
      const alt = Math.asin(w[2] / Math.hypot(...w)) * 180 / Math.PI;
      const dAz = ((b.az - az + 540) % 360) - 180, dAlt = b.alt - alt;
      if (Math.abs(dAlt) > 7) continue; // altitude comes from gravity and is reliable: too far = not the body
      this.headSamples.push({ d: dAz, t: ctx.now, name: b.es });
      this.headSamples = this.headSamples.filter(s => ctx.now - s.t < 2500);
      if (this.headSamples.length >= 6) {
        const ds = this.headSamples.map(s => s.d), m = median(ds), mad = median(ds.map(x => Math.abs(x - m)));
        if (mad < 0.8 && Math.abs(m) > 0.3) { ctx.onHeading(m * 0.8, b.es); this.headSamples = []; }
      }
      return;
    }
  }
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
