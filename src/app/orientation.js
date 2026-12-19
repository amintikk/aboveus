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
    const corr = quat.aroundZ(-(this.declination + this.userOffset) * D2R);
    this.target = quat.mul(corr, q);
    this.lastEvent = performance.now();
    if (!this.q) this.q = this.target;
  }

  // Called once per animation frame: adaptive low-pass (steady when still, responsive when moving).
  update(dt = 16) {
    if (!this.target) return null;
    const ang = quat.angle(this.q, this.target);
    const k = Math.min(1, Math.max(0.12, ang / (12 * D2R))) * Math.min(2, dt / 16);
    this.q = quat.slerp(this.q, this.target, Math.min(1, k));
    return this.q;
  }
}

function norm(a) { return ((a % 360) + 360) % 360; }
function angDiff(a, b) { return ((a - b + 540) % 360) - 180; }

export function screenAngle() {
  const a = screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : (window.orientation || 0);
  return a * D2R;
}
