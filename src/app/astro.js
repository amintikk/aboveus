// Sky model: catalogue (J2000) -> local horizontal frame (ENU: x=East, y=North, z=Up).
import * as A from 'astronomy-engine';

const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;

export async function loadCatalog() {
  const res = await fetch('/data/sky.json?v=2');
  if (!res.ok) throw new Error('No se pudo cargar el catálogo de estrellas');
  const sky = await res.json();
  const n = sky.stars.length;
  const vec = new Float32Array(n * 3);
  sky.stars.forEach((s, i) => eqVec(s[0], s[1], vec, i * 3));
  sky.starVec = vec;
  sky.byHip = new Map(sky.stars.map((s, i) => [s[4], i]));
  sky.constById = new Map(sky.const.map(c => [c.id, c]));
  for (const c of sky.const) {
    c.cv = eqVec(c.c[0], c.c[1]);
    c.lv = c.l.map(seg => seg.map(p => eqVec(p[0], p[1])));
  }
  for (const d of sky.dso) d.v = eqVec(d.ra, d.de);
  return sky;
}

export function eqVec(raDeg, decDeg, out = new Float32Array(3), o = 0) {
  const ra = raDeg * D2R, de = decDeg * D2R, c = Math.cos(de);
  out[o] = c * Math.cos(ra); out[o + 1] = c * Math.sin(ra); out[o + 2] = Math.sin(de);
  return out;
}

// 3x3 matrix (row-major array of 9) taking J2000 equatorial vectors to ENU, with precession/nutation.
export function eqjToEnu(date, lat, lon, height = 0) {
  const obs = new A.Observer(lat, lon, height);
  const r = A.Rotation_EQJ_HOR(A.MakeTime(date), obs).rot;
  // astronomy-engine: out_i = sum_j rot[j][i] v_j, HOR frame x=North, y=West, z=Zenith.
  const N = [r[0][0], r[1][0], r[2][0]];
  const W = [r[0][1], r[1][1], r[2][1]];
  const Z = [r[0][2], r[1][2], r[2][2]];
  return [-W[0], -W[1], -W[2], N[0], N[1], N[2], Z[0], Z[1], Z[2]];
}

export function enuFromAzAlt(azDeg, altDeg, out = [0, 0, 0]) {
  const az = azDeg * D2R, al = altDeg * D2R, c = Math.cos(al);
  out[0] = c * Math.sin(az); out[1] = c * Math.cos(az); out[2] = Math.sin(al);
  return out;
}

export function azAltFromEnu(v) {
  const az = (Math.atan2(v[0], v[1]) * R2D + 360) % 360;
  const alt = Math.asin(Math.max(-1, Math.min(1, v[2] / Math.hypot(v[0], v[1], v[2])))) * R2D;
  return { az, alt };
}

// Atmospheric refraction (Saemundsson), degrees to add to the true altitude.
export function refraction(alt) {
  if (alt < -2) return 0;
  const h = Math.max(alt, -1.9);
  return (1.02 / Math.tan((h + 10.3 / (h + 5.11)) * D2R)) / 60;
}

// Applies refraction to a unit ENU vector in place (only matters near the horizon).
export function refract(v, o = 0) {
  const z = v[o + 2];
  if (z > 0.35 || z < -0.04) return;
  const alt = Math.asin(z) * R2D, nalt = (alt + refraction(alt)) * D2R;
  const h = Math.hypot(v[o], v[o + 1]) || 1e-9, c = Math.cos(nalt) / h;
  v[o] *= c; v[o + 1] *= c; v[o + 2] = Math.sin(nalt);
}

export const BODIES = [
  { id: 'Sun', es: 'Sol', kind: 'sun', color: '#ffd76a', wiki: 'Sol' },
  { id: 'Moon', es: 'Luna', kind: 'moon', color: '#e8e6df', wiki: 'Luna' },
  { id: 'Mercury', es: 'Mercurio', kind: 'planet', color: '#c9b9a6', wiki: 'Mercurio (planeta)' },
  { id: 'Venus', es: 'Venus', kind: 'planet', color: '#fff3d1', wiki: 'Venus (planeta)' },
  { id: 'Mars', es: 'Marte', kind: 'planet', color: '#ff8a5c', wiki: 'Marte (planeta)' },
  { id: 'Jupiter', es: 'Júpiter', kind: 'planet', color: '#f3d9b1', wiki: 'Júpiter (planeta)' },
  { id: 'Saturn', es: 'Saturno', kind: 'planet', color: '#ead49b', wiki: 'Saturno (planeta)' },
  { id: 'Uranus', es: 'Urano', kind: 'planet', color: '#b5e3ea', wiki: 'Urano (planeta)' },
  { id: 'Neptune', es: 'Neptuno', kind: 'planet', color: '#8fb0ff', wiki: 'Neptuno (planeta)' },
];

// Topocentric apparent positions of Sun, Moon and planets (with refraction).
export function solarSystem(date, lat, lon, height = 0) {
  const obs = new A.Observer(lat, lon, height);
  const t = A.MakeTime(date);
  return BODIES.map(b => {
    const eq = A.Equator(b.id, t, obs, true, true);
    const hor = A.Horizon(t, obs, eq.ra, eq.dec, 'normal');
    let mag = null, phase = null;
    try { const il = A.Illumination(b.id, t); mag = il.mag; phase = il.phase_fraction; } catch { /* sun */ }
    return { ...b, az: hor.azimuth, alt: hor.altitude, ra: eq.ra, dec: eq.dec, dist: eq.dist, mag, phase,
      v: enuFromAzAlt(hor.azimuth, hor.altitude) };
  });
}

export function riseSet(bodyId, date, lat, lon, height = 0) {
  const obs = new A.Observer(lat, lon, height);
  const start = A.MakeTime(new Date(date.getTime() - 12 * 3600e3));
  const f = d => { try { const r = A.SearchRiseSet(bodyId, obs, d, start, 2); return r ? r.date : null; } catch { return null; } };
  const after = (dir) => { try { const r = A.SearchRiseSet(bodyId, obs, dir, A.MakeTime(date), 1.2); return r ? r.date : null; } catch { return null; } };
  let transit = null;
  try { transit = A.SearchHourAngle(bodyId, obs, 0, A.MakeTime(new Date(date.getTime() - 12 * 3600e3))).time.date; } catch { /* */ }
  return { rise: f(+1), set: f(-1), nextRise: after(+1), nextSet: after(-1), transit };
}

export function moonInfo(date) {
  const t = A.MakeTime(date);
  const phaseAngle = A.MoonPhase(t); // 0 new, 90 first quarter, 180 full, 270 last quarter
  const il = A.Illumination('Moon', t);
  const next = (target) => { try { return A.SearchMoonPhase(target, t, 40).date; } catch { return null; } };
  const names = [[22.5, 'Luna nueva'], [67.5, 'Creciente'], [112.5, 'Cuarto creciente'], [157.5, 'Gibosa creciente'],
    [202.5, 'Luna llena'], [247.5, 'Gibosa menguante'], [292.5, 'Cuarto menguante'], [337.5, 'Menguante'], [360, 'Luna nueva']];
  const name = names.find(([lim]) => phaseAngle < lim)[1];
  return { phaseAngle, name, illum: il.phase_fraction, mag: il.mag, age: phaseAngle / 360 * 29.530588,
    nextFull: next(180), nextNew: next(0) };
}

export function constellationAt(raHours, decDeg) {
  try { return A.Constellation(raHours, decDeg).symbol; } catch { return null; }
}

// Sun altitude, for sky colour and satellite visibility.
export function sunAltitude(date, lat, lon) {
  const obs = new A.Observer(lat, lon, 0), t = A.MakeTime(date);
  const eq = A.Equator('Sun', t, obs, true, true);
  return A.Horizon(t, obs, eq.ra, eq.dec, 'normal').altitude;
}

// Approximate star temperature from B-V (Ballesteros 2012) and a display colour.
export function bvTemp(bv) { return 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62)); }
export function bvColor(bv) {
  const t = Math.max(-0.3, Math.min(1.8, bv));
  const stops = [[-0.3, [155, 180, 255]], [0, [200, 215, 255]], [0.4, [248, 247, 255]], [0.8, [255, 240, 210]], [1.2, [255, 214, 160]], [1.8, [255, 180, 120]]];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i], f = (t - a) / (b - a);
      return `rgb(${ca.map((c, k) => Math.round(c + (cb[k] - c) * f)).join(',')})`;
    }
  }
  return 'rgb(255,180,120)';
}
export function spectralClass(bv) {
  return bv < -0.02 ? 'O/B' : bv < 0.3 ? 'A' : bv < 0.58 ? 'F' : bv < 0.81 ? 'G' : bv < 1.4 ? 'K' : 'M';
}
