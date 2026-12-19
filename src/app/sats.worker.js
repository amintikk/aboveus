// Satellite propagation (SGP4) off the main thread. TLEs: CelesTrak via /api/tle/<group> (cached 2 h by the server).
import { twoline2satrec, propagate, gstime, eciToEcf, geodeticToEcf, eciToGeodetic, sunPos, jday, shadowFraction } from 'satellite.js';

const GROUPS = ['stations', 'visual', 'starlink', 'gnss'];
const STRIDE = 11;
let sats = [];       // {rec, name, norad, group}
let enabled = { stations: true, visual: true, starlink: true, gnss: false };
let obs = null;      // {gd, ecf, E, N, U}
let timer = null;

const D2R = Math.PI / 180;

function setObserver(lat, lon, h) {
  const gd = { latitude: lat * D2R, longitude: lon * D2R, height: (h || 0) / 1000 };
  const ecf = geodeticToEcf(gd);
  const sφ = Math.sin(gd.latitude), cφ = Math.cos(gd.latitude), sλ = Math.sin(gd.longitude), cλ = Math.cos(gd.longitude);
  obs = { gd, ecf, E: [-sλ, cλ, 0], N: [-sφ * cλ, -sφ * sλ, cφ], U: [cφ * cλ, cφ * sλ, sφ] };
}

function parseTle(text, group) {
  const lines = text.split(/\r?\n/).map(l => l.trimEnd()).filter(Boolean);
  const out = [];
  for (let i = 0; i + 2 < lines.length + 0; i++) {
    if (lines[i + 1]?.startsWith('1 ') && lines[i + 2]?.startsWith('2 ')) {
      try {
        const rec = twoline2satrec(lines[i + 1], lines[i + 2]);
        if (!rec.error) out.push({ rec, name: lines[i].trim(), norad: Number(rec.satnum) || rec.satnum, group,
          incl: rec.inclo / D2R, period: (2 * Math.PI) / rec.no, intl: lines[i + 1].slice(9, 17).trim(), epoch: lines[i + 1].slice(18, 32) });
      } catch { /* skip malformed */ }
      i += 2;
    }
  }
  return out;
}

async function load() {
  const seen = new Map();
  const errors = [];
  await Promise.all(GROUPS.map(async g => {
    try {
      const r = await fetch(`/api/tle/${g}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const list = parseTle(await r.text(), g);
      if (!list.length) throw new Error('vacío');
      for (const s of list) {
        const prev = seen.get(s.norad);
        if (!prev || GROUPS.indexOf(g) < GROUPS.indexOf(prev.group)) seen.set(s.norad, s);
      }
    } catch (e) { errors.push(`${g}: ${e.message}`); }
  }));
  sats = [...seen.values()];
  postMessage({ type: 'meta', sats: sats.map(({ rec, ...m }) => m), errors });
}

function enu(ecf) {
  const dx = ecf.x - obs.ecf.x, dy = ecf.y - obs.ecf.y, dz = ecf.z - obs.ecf.z;
  const e = dx * obs.E[0] + dy * obs.E[1] + dz * obs.E[2];
  const n = dx * obs.N[0] + dy * obs.N[1] + dz * obs.N[2];
  const u = dx * obs.U[0] + dy * obs.U[1] + dz * obs.U[2];
  const r = Math.hypot(e, n, u);
  return [e / r, n / r, u / r, r];
}

function look(s, date, gmst) {
  const pv = propagate(s.rec, date);
  if (!pv || !pv.position || typeof pv.position === 'boolean') return null;
  return { pv, v: enu(eciToEcf(pv.position, gmst)) };
}

function tick() {
  if (!obs || !sats.length) return;
  const t0 = new Date(), t1 = new Date(t0.getTime() + 2000);
  const g0 = gstime(t0), g1 = gstime(t1);
  const sun = sunPos(jday(t0)).rsun;
  const buf = [];
  for (let i = 0; i < sats.length; i++) {
    const s = sats[i];
    if (!enabled[s.group]) continue;
    const a = look(s, t0, g0);
    if (!a || a.v[2] < -0.05) continue;
    const b = look(s, t1, g1) || a;
    const p = a.pv.position, vel = a.pv.velocity;
    const height = eciToGeodetic(p, g0).height;
    const lit = shadowFraction(sun, p) < 0.5 ? 1 : 0;
    buf.push(i, a.v[0], a.v[1], a.v[2], b.v[0], b.v[1], b.v[2], a.v[3], height, Math.hypot(vel.x, vel.y, vel.z), lit);
  }
  const arr = new Float32Array(buf);
  postMessage({ type: 'pos', t0: t0.getTime(), dt: 2000, stride: STRIDE, buf: arr }, [arr.buffer]);
}

// Path for ±span minutes and the next passes above 10° in the next 36 h.
function track(idx) {
  const s = sats[idx];
  if (!s || !obs) return;
  const now = Date.now(), pts = [];
  for (let m = -6; m <= 6; m += 0.25) {
    const d = new Date(now + m * 60e3), a = look(s, d, gstime(d));
    if (a) pts.push(a.v[0], a.v[1], a.v[2]); else pts.push(NaN, NaN, NaN);
  }
  const passes = [];
  let cur = null;
  const step = s.period > 200 ? 300e3 : 20e3;
  for (let t = now; t < now + 36 * 3600e3 && passes.length < 4; t += step) {
    const d = new Date(t), g = gstime(d), a = look(s, d, g);
    if (!a) break;
    const el = Math.asin(a.v[2]) / D2R;
    if (el > 0) {
      if (!cur) cur = { start: t, max: el, maxT: t, end: t, lit: false };
      cur.end = t;
      if (el > cur.max) { cur.max = el; cur.maxT = t; }
      if (shadowFraction(sunPos(jday(d)).rsun, a.pv.position) < 0.5) cur.lit = true;
    } else if (cur) {
      if (cur.max >= 10) passes.push(cur);
      cur = null;
    }
  }
  if (cur && cur.max >= 10) passes.push(cur);
  postMessage({ type: 'track', idx, pts: new Float32Array(pts), passes });
}

onmessage = ({ data }) => {
  if (data.type === 'init') {
    if (data.enabled) enabled = data.enabled;
    load().then(() => { tick(); clearInterval(timer); timer = setInterval(tick, 1000); });
  } else if (data.type === 'observer') {
    setObserver(data.lat, data.lon, data.h); tick();
  } else if (data.type === 'enabled') {
    enabled = data.enabled; tick();
  } else if (data.type === 'track') {
    track(data.idx);
  }
};
