// Device orientation -> quaternion (device frame -> world ENU frame, true north).
// W3C DeviceOrientation: R = Rz(alpha) * Rx(beta) * Ry(gamma); world x=East, y=North, z=Up.
const D2R = Math.PI / 180;

export const quat = {
  fromEuler(a, b, g) { // intrinsic Z-X'-Y''
    const qa = [Math.cos(a / 2), 0, 0, Math.sin(a / 2)];
    const qb = [Math.cos(b / 2), Math.sin(b / 2), 0, 0];
    const qg = [Math.cos(g / 2), 0, Math.sin(g / 2), 0];
    return quat.mul(quat.mul(qa, qb), qg);
  },
  mul(p, q) { // [w,x,y,z]
    return [
      p[0] * q[0] - p[1] * q[1] - p[2] * q[2] - p[3] * q[3],
      p[0] * q[1] + p[1] * q[0] + p[2] * q[3] - p[3] * q[2],
      p[0] * q[2] - p[1] * q[3] + p[2] * q[0] + p[3] * q[1],
      p[0] * q[3] + p[1] * q[2] - p[2] * q[1] + p[3] * q[0],
    ];
  },
  aroundZ(t) { return [Math.cos(t / 2), 0, 0, Math.sin(t / 2)]; },
  dot(p, q) { return p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3]; },
  slerp(p, q, t) {
    let d = quat.dot(p, q);
    if (d < 0) { q = q.map(x => -x); d = -d; }
    if (d > 0.9995) { const r = p.map((x, i) => x + (q[i] - x) * t); const n = Math.hypot(...r); return r.map(x => x / n); }
    const th = Math.acos(d), s = Math.sin(th), a = Math.sin((1 - t) * th) / s, b = Math.sin(t * th) / s;
    return p.map((x, i) => a * x + b * q[i]);
  },
  angle(p, q) { return 2 * Math.acos(Math.min(1, Math.abs(quat.dot(p, q)))); },
  // Row-major 3x3 rotation matrix of q.
  matrix([w, x, y, z]) {
    return [
      1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
      2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
      2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
    ];
  },
};

export class DeviceOrientation {
  constructor() {
    this.q = null;          // smoothed, magnetic-or-true according to declination
    this.target = null;
    this.raw = null;        // like target, but without the user/automatic heading correction (for calibration)
    this.history = [];      // [{t, q: raw}] over the last second, to look up the orientation of a past instant
    this.absolute = false;  // whether alpha is referenced to north
    this.declination = 0;   // degrees east
    this.userOffset = 0;    // manual calibration, degrees
    this.iosOffset = null;  // degrees, iOS: relative alpha -> compass
    this.accuracy = null;   // iOS compass accuracy (deg), -1 unknown
    this.lastEvent = 0;
    this.listening = false;
    this._onAbs = e => this._handle(e, true);
    this._onRel = e => this._handle(e, false);
  }

  static supported() { return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window; }

  // Must run inside a user gesture on iOS.
  async requestPermission() {
    const DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      const r = await DOE.requestPermission();
      if (r !== 'granted') throw new Error('Permiso de sensores denegado');
    }
  }

  start() {
    if (this.listening) return;
    this.listening = true;
    if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', this._onAbs);
    window.addEventListener('deviceorientation', this._onRel);
  }

  stop() {
    this.listening = false;
    window.removeEventListener('deviceorientationabsolute', this._onAbs);
    window.removeEventListener('deviceorientation', this._onRel);
  }

  get active() { return this.q !== null && performance.now() - this.lastEvent < 3000; }

  _handle(e, isAbsEvent) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    const abs = isAbsEvent || e.absolute === true;
    // Prefer the absolute stream once it has delivered data.
    if (!abs && this.absolute && performance.now() - this.lastAbs < 1000) return;
    let alpha = e.alpha;
    if (abs) { this.absolute = true; this.lastAbs = performance.now(); }
    else if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) {
      // iOS: alpha is relative; webkitCompassHeading ~ 360 - absolute alpha (magnetic).
      this.accuracy = e.webkitCompassAccuracy;
      if (Math.abs(e.gamma) < 35) {
        const off = norm(360 - e.webkitCompassHeading - e.alpha);
        this.iosOffset = this.iosOffset == null ? off : norm(this.iosOffset + angDiff(off, this.iosOffset) * 0.05);
      }
      if (this.iosOffset != null) { alpha = e.alpha + this.iosOffset; this.absolute = true; }
    }
    const q = quat.fromEuler(alpha * D2R, e.beta * D2R, e.gamma * D2R);
    // Magnetic -> true north: rotate the world by -declination about Up; plus user calibration.
    this.raw = quat.mul(quat.aroundZ(-this.declination * D2R), q);
    this.target = quat.mul(quat.aroundZ(-this.userOffset * D2R), this.raw);
    const t = typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : performance.now();
    this.history.push({ t, q: this.raw });
    while (this.history.length > 2 && t - this.history[0].t > 1000) this.history.shift();
    this.lastEvent = performance.now();
    if (!this.q) this.q = this.target;
  }

  // Orientation (with the heading correction in use now) at time t (performance.now() clock), interpolated
  // from the recent sensor history; null when t is outside it.
  at(t) {
    const h = this.history;
    if (h.length < 2 || t < h[0].t || t > h[h.length - 1].t + 50) return null;
    let i = h.length - 1;
    while (i > 0 && h[i - 1].t > t) i--;
    const a = h[Math.max(0, i - 1)], b = h[i];
    const raw = b.t > a.t && t < b.t ? quat.slerp(a.q, b.q, (t - a.t) / (b.t - a.t)) : b.q;
    return quat.mul(quat.aroundZ(-this.userOffset * D2R), raw);
  }

  // Called once per animation frame: adaptive low-pass (steady when still, responsive when moving).
  // `goal` replaces the latest reading, e.g. by the orientation when the camera frame on screen was taken.
  update(dt = 16, goal = null) {
    if (!this.target) return null;
    const g = goal || this.target;
    const ang = quat.angle(this.q, g);
    const k = Math.min(1, Math.max(0.3, ang / (6 * D2R))) * Math.min(2, dt / 16);
    this.q = quat.slerp(this.q, g, Math.min(1, k));
    return this.q;
  }
}

function norm(a) { return ((a % 360) + 360) % 360; }
function angDiff(a, b) { return ((a - b + 540) % 360) - 180; }

// Camera model shared by the renderer and the calibration solver.
// View matrix V (rows: screen right, screen up, back) maps world ENU to the camera frame:
// V = Rx(tilt) * Rz(screen angle) * R^T, where R is the device->world rotation of quaternion q.
// tilt (deg) corrects a vertical offset between the sensors and the camera image: positive when the
// camera really points lower than the sensors say, which draws the sky higher on screen.
export function viewMatrix(q, sa, tiltDeg = 0) {
  const R = quat.matrix(q), c = Math.cos(sa), s = Math.sin(sa);
  const RT = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
  const Rr = [c * RT[0] - s * RT[3], c * RT[1] - s * RT[4], c * RT[2] - s * RT[5]];
  const U = [s * RT[0] + c * RT[3], s * RT[1] + c * RT[4], s * RT[2] + c * RT[5]];
  const B = [RT[6], RT[7], RT[8]];
  if (!tiltDeg) return [...Rr, ...U, ...B];
  const ct = Math.cos(tiltDeg * D2R), st = Math.sin(tiltDeg * D2R);
  return [...Rr, U[0] * ct - B[0] * st, U[1] * ct - B[1] * st, U[2] * ct - B[2] * st, B[0] * ct + U[0] * st, B[1] * ct + U[1] * st, B[2] * ct + U[2] * st];
}

export function screenAngle() {
  const a = screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : (window.orientation || 0);
  return a * D2R;
}
