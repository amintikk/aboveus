// Calibration of the camera model against the real sky.
//
// The app draws the sky with three numbers that the sensors cannot give exactly:
//   head  compass correction (deg, about the vertical): magnetometers are often off by several degrees
//   tilt  vertical offset between the sensors and the camera image (deg, about the camera's horizontal
//         axis): accelerometer bias, image stabilisation or the lens mounting can shift the picture
//   f     focal length in screen pixels, i.e. the field of view of the cropped camera picture
// Each time the Sun, the Moon or a star pattern is found in the camera image while the phone is still,
// a sample is stored: the raw sensor orientation, the screen position where the object really is and its
// true direction. A least-squares fit over the recent samples gives the three numbers. Samples keep the
// raw orientation, so they stay valid after every correction and the fit simply improves with each one.
import { quat, viewMatrix } from './orientation.js';

const D2R = Math.PI / 180;
const WINDOW = 90000;  // ms of samples kept
const TAU = 45000;     // ms, older samples weigh less (the compass error drifts as you move)
const MAX_SAMPLES = 40;

// Screen offset from the centre (x right, y down, px) of world direction v under the model, or null.
export function predictWith(V, f, v) {
  const x = V[0] * v[0] + V[1] * v[1] + V[2] * v[2];
  const y = V[3] * v[0] + V[4] * v[1] + V[5] * v[2];
  const z = V[6] * v[0] + V[7] * v[1] + V[8] * v[2];
  if (z > -0.05) return null;
  return [f * x / -z, -f * y / -z];
}
export const modelView = (sample, head, tilt) => viewMatrix(quat.mul(quat.aroundZ(-head * D2R), sample.q), sample.sa, tilt);

// Camera axis (device -Z) in the world, to tell pointings apart.
function forward(q) { const R = quat.matrix(q); return [-R[2], -R[5], -R[8]]; }

// Largest distance between observed points, px: the fit can only measure f when they are spread out.
export function spreadOf(samples) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const s of samples) for (const p of s.pts) {
    x0 = Math.min(x0, p.o[0]); x1 = Math.max(x1, p.o[0]); y0 = Math.min(y0, p.o[1]); y1 = Math.max(y1, p.o[1]);
  }
  return x1 > x0 ? Math.hypot(x1 - x0, y1 - y0) : 0;
}

// Weighted least squares (Gauss-Newton with damping and one round of outlier rejection).
// init: {head, tilt, f}. Returns {head, tilt, f, rms (deg), n (points), samples} or null.
export function solve(samples, init, { fitF = false, now = 0 } = {}) {
  let pts = [];
  for (const s of samples) {
    const w = Math.exp(-Math.max(0, now - s.t) / TAU) * (s.weight ?? 1) / Math.sqrt(s.pts.length);
    for (const p of s.pts) pts.push({ s, v: p.v, o: p.o, w });
  }
  if (pts.length < 2) return null;
  const nP = fitF ? 3 : 2;

  const residuals = (x, list) => {
    const head = x[0], tilt = x[1], f = Math.exp(x[2]);
    const cache = new Map(), r = new Float64Array(list.length * 2);
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      let V = cache.get(p.s);
      if (!V) { V = modelView(p.s, head, tilt); cache.set(p.s, V); }
      const q = predictWith(V, f, p.v);
      const sw = Math.sqrt(p.w);
      if (!q) { r[2 * i] = r[2 * i + 1] = 0.5 * sw; continue; }
      r[2 * i] = (q[0] - p.o[0]) / f * sw;
      r[2 * i + 1] = (q[1] - p.o[1]) / f * sw;
    }
    return r;
  };
  const cost = r => { let c = 0; for (const v of r) c += v * v; return c; };

  const fit = (x0, list) => {
    let x = x0.slice(), r = residuals(x, list), c = cost(r), lambda = 1e-3;
    const eps = [0.02, 0.02, 0.0005];
    for (let it = 0; it < 12; it++) {
      const J = [];
      for (let k = 0; k < nP; k++) {
        const xe = x.slice(); xe[k] += eps[k];
        const re = residuals(xe, list);
        J.push(re.map((v, i) => (v - r[i]) / eps[k]));
      }
      const A = Array.from({ length: nP }, () => new Array(nP).fill(0)), g = new Array(nP).fill(0);
      for (let a = 0; a < nP; a++) {
        for (let b = a; b < nP; b++) { let s = 0; for (let i = 0; i < r.length; i++) s += J[a][i] * J[b][i]; A[a][b] = A[b][a] = s; }
        let s = 0; for (let i = 0; i < r.length; i++) s += J[a][i] * r[i]; g[a] = -s;
      }
      let improved = false, converged = false;
      for (let tries = 0; tries < 6; tries++) {
        const Ad = A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-12 : v)));
        const d = solveLinear(Ad, g);
        if (d) {
          const xn = x.slice(); for (let k = 0; k < nP; k++) xn[k] += d[k];
          const rn = residuals(xn, list), cn = cost(rn);
          if (cn < c) { converged = c - cn < 1e-13; x = xn; r = rn; c = cn; lambda = Math.max(1e-6, lambda / 10); improved = true; break; }
        }
        lambda *= 10;
      }
      if (!improved || converged) break;
    }
    return x;
  };

  let x = fit([init.head, init.tilt, Math.log(init.f)], pts);
  // per-point errors in degrees, without weights
  const errors = (x, list) => {
    const head = x[0], tilt = x[1], f = Math.exp(x[2]), cache = new Map();
    return list.map(p => {
      let V = cache.get(p.s);
      if (!V) { V = modelView(p.s, head, tilt); cache.set(p.s, V); }
      const q = predictWith(V, f, p.v);
      return q ? Math.atan(Math.hypot(q[0] - p.o[0], q[1] - p.o[1]) / f) / D2R : 90;
    });
  };
  let e = errors(x, pts);
  const med = median(e), keep = pts.filter((_, i) => e[i] <= Math.max(3.5 * med, 0.6));
  if (keep.length < pts.length && keep.length >= 2) { pts = keep; x = fit(x, pts); e = errors(x, pts); }
  const rms = Math.sqrt(e.reduce((s, v) => s + v * v, 0) / e.length);
  return { head: ((x[0] + 540) % 360) - 180, tilt: x[1], f: Math.exp(x[2]), rms, n: pts.length, samples: new Set(pts.map(p => p.s)).size };
}

export class SkyCal {
  constructor() { this.samples = []; this.dirty = false; this.lastSolve = 0; }
  reset() { this.samples = []; this.dirty = false; }

  // sample: {t, q (raw device->world quaternion), sa (screen angle, rad), pts: [{o: [x, y], v: [e, n, u]}], src}
  add(sample) {
    const fw = forward(sample.q);
    // the same object at (almost) the same pointing adds nothing new: keep only the latest
    this.samples = this.samples.filter(s => {
      if (s.src !== sample.src) return true;
      const g = forward(s.q);
      return fw[0] * g[0] + fw[1] * g[1] + fw[2] * g[2] < Math.cos(1 * D2R);
    });
    this.samples.push(sample);
    this.samples = this.samples.filter(s => sample.t - s.t < WINDOW).slice(-MAX_SAMPLES);
    this.dirty = true;
  }

  // Fits the model when there is enough fresh evidence. model: {head, tilt, f}; minDim: min(screen W, H).
  // Returns {head, tilt, f|null, rms, n, samples, src} or null.
  update(model, { now, minDim }) {
    if (!this.dirty || now - this.lastSolve < 400) return null;
    this.dirty = false; this.lastSolve = now;
    const S = this.samples.filter(s => now - s.t < WINDOW);
    const nPts = S.reduce((n, s) => n + s.pts.length, 0);
    const starSample = S.some(s => s.src === 'stars' && s.pts.length >= 5);
    if (!(starSample || (S.length >= 3 && nPts >= 3))) return null;
    const canF = nPts >= 4 && spreadOf(S) >= 0.3 * minDim;
    let r = solve(S, model, { fitF: canF, now });
    if (r && canF && !(r.f / model.f > 0.6 && r.f / model.f < 1.6)) r = solve(S, model, { fitF: false, now });
    if (!r || r.rms > 0.5 || Math.abs(r.tilt) > 15) return null;
    return { ...r, f: canF ? r.f : null, src: S[S.length - 1].src };
  }
}

function solveLinear(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-15) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
  }
  return M.map((row, i) => row[n] / row[i]);
}
function median(a) { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
