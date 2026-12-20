import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './app.css';
import geomagnetism from 'geomagnetism';
import { loadCatalog, eqjToEnu, solarSystem, sunAltitude, refract, azAltFromEnu, enuFromAzAlt, bvColor } from './astro.js';
import { DeviceOrientation, quat, screenAngle } from './orientation.js';
import { AircraftFeed } from './aircraft.js';
import { renderInfo, cardinal, fmt } from './info.js';
import { AutoCal } from './autocal.js';
import { routeIfReady, checkRoute, getRoute } from './routes.js';
import { initConsent, track } from '../site/consent.js';

// Analytics only with consent; the banner waits until the intro is closed so it never covers it.
initConsent({ after: document.querySelector('#intro') });

const D2R = Math.PI / 180;
const $ = s => document.querySelector(s);
const canvas = $('#sky'), ctx2d = canvas.getContext('2d');
const video = $('#cam');

// ---------- persistent settings ----------
const DEFAULTS = {
  layers: { stars: true, const: true, labels: true, planets: true, dso: true, stations: true, visual: true, starlink: true, gnss: false, aircraft: true, grid: false },
  calib: 0, fovCam: 66, night: false, manualLoc: null, autoCal: true, aboveOnly: true,
};
const store = (() => {
  try { const s = JSON.parse(localStorage.getItem('aboveus') || '{}'); return { ...DEFAULTS, ...s, layers: { ...DEFAULTS.layers, ...(s.layers || {}) } }; }
  catch { return structuredClone(DEFAULTS); }
})();
const save = () => { try { localStorage.setItem('aboveus', JSON.stringify(store)); } catch { /* private mode */ } };

// ---------- state ----------
const S = {
  sky: null, lat: 40.4168, lon: -3.7038, h: 0, loc: 'default', locAcc: null,
  mode: 'manual', camera: false,
  yaw: 180, pitch: 25, fov: 70, zoom: 1,
  eqM: null, eqT: 0, bodies: [], bodyT: 0, sunAlt: -90,
  satMeta: [], satPos: null, satTrack: null,
  selected: null, target: null,
  picks: [], W: 0, H: 0, dpr: 1,
  V: null, f: 1, cx: 0, cy: 0,
};
const orient = new DeviceOrientation();
orient.userOffset = store.calib;
const planes = new AircraftFeed();
planes.enabled = store.layers.aircraft; // before any setLocation: a disabled layer must never send a request
const worker = new Worker(new URL('./sats.worker.js', import.meta.url), { type: 'module' });

// ---------- location ----------
function setLocation(lat, lon, h, source, acc) {
  S.lat = lat; S.lon = lon; S.h = h || 0; S.loc = source; S.locAcc = acc ?? null;
  try { orient.declination = geomagnetism.model(new Date()).point([lat, lon]).decl || 0; } catch { orient.declination = 0; }
  S.eqT = 0; S.bodyT = 0;
  worker.postMessage({ type: 'observer', lat, lon, h: S.h });
  planes.setObserver(lat, lon, S.h);
  updateStatus();
}
if (store.manualLoc) setLocation(store.manualLoc.lat, store.manualLoc.lon, 0, 'manual');
else setLocation(S.lat, S.lon, 0, 'default');

let geoWatch = null;
function stopGeolocation() { if (geoWatch != null) { navigator.geolocation.clearWatch(geoWatch); geoWatch = null; } }
function startGeolocation() {
  if (!('geolocation' in navigator) || store.manualLoc || geoWatch != null) return;
  geoWatch = navigator.geolocation.watchPosition(p => {
    if (store.manualLoc) { stopGeolocation(); return; } // a manual location always wins
    const c = p.coords;
    const moved = S.loc !== 'gps' || Math.abs(c.latitude - S.lat) > 0.001 || Math.abs(c.longitude - S.lon) > 0.001;
    if (moved) setLocation(c.latitude, c.longitude, c.altitude || 0, 'gps', c.accuracy);
  }, err => {
    if (S.loc !== 'gps') toast(err.code === 1 ? 'Sin permiso de ubicación: uso una ubicación aproximada (Madrid). Puedes cambiarla en Ajustes.' : 'No se pudo obtener la ubicación.');
  }, { enableHighAccuracy: true, maximumAge: 60000, timeout: 20000 });
}

// ---------- satellites (worker) ----------
const satEnabled = () => ({ stations: store.layers.stations, visual: store.layers.visual, starlink: store.layers.starlink, gnss: store.layers.gnss });
worker.onmessage = ({ data }) => {
  if (data.type === 'meta') {
    S.satMeta = data.sats;
    if (data.errors.length && !data.sats.length) toast('No se pudieron cargar los satélites ahora mismo.');
  } else if (data.type === 'pos') {
    S.satPos = data;
    S.satIndex = new Map();
    for (let o = 0; o < data.buf.length; o += data.stride) S.satIndex.set(data.buf[o], o);
  } else if (data.type === 'track') {
    S.satTrack = data;
    if (S.trackCb && S.trackCb.idx === data.idx) S.trackCb.fn(data.passes);
  }
};
worker.postMessage({ type: 'init', enabled: satEnabled() });

function satVec(idx, now = Date.now()) {
  const P = S.satPos;
  if (!P || !S.satIndex) return null;
  const o = S.satIndex.get(idx);
  if (o == null) return null;
  const b = P.buf, f = (now - P.t0) / P.dt;
  const v = [b[o + 1] + (b[o + 4] - b[o + 1]) * f, b[o + 2] + (b[o + 5] - b[o + 2]) * f, b[o + 3] + (b[o + 6] - b[o + 3]) * f];
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
}
function satLive(idx) {
  const o = S.satIndex?.get(idx);
  if (o == null) return null;
  const b = S.satPos.buf;
  return { range: b[o + 7], height: b[o + 8], speed: b[o + 9], lit: b[o + 10] > 0.5 };
}

// ---------- sizing ----------
function resize() {
  S.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  S.W = window.innerWidth; S.H = window.innerHeight;
  canvas.width = Math.round(S.W * S.dpr); canvas.height = Math.round(S.H * S.dpr);
  canvas.style.width = S.W + 'px'; canvas.style.height = S.H + 'px';
  S.tapeTop = Math.max(0, parseFloat(getComputedStyle($('.hud')).paddingTop) || 0);
  S.dockTop = $('.dock').getBoundingClientRect().top;
  S.dialY = S.W >= 820 ? S.H - 56 : S.dockTop - 46;
}
window.addEventListener('resize', resize);
resize();

// ---------- camera ----------
async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  if (!S.wantAR) { stream.getTracks().forEach(t => t.stop()); return; }
  video.srcObject = stream;
  S.track = stream.getVideoTracks()[0] || null;
  await video.play().catch(() => {});
  S.camera = true;
  document.body.classList.add('has-camera');
}
function stopCamera() {
  const st = video.srcObject;
  if (st) st.getTracks().forEach(t => t.stop());
  video.srcObject = null;
  S.camera = false; S.track = null;
  setIndoor(false); autocal.indoorScore = 0; autocal.indoor = false;
  document.body.classList.remove('has-camera');
}

// ---------- view model ----------
function computeView(dt) {
  const W = S.W, H = S.H;
  S.cx = W / 2; S.cy = H / 2;
  if (S.mode === 'ar' && orient.target) {
    S.V = viewFromQuat(orient.update(dt));
    S.Vraw = viewFromQuat(orient.target);
    let f;
    if (S.camera && video.videoWidth) {
      const vw = video.videoWidth, vh = video.videoHeight, scale = Math.max(W / vw, H / vh);
      S.scale0 = scale;
      f = (Math.max(vw, vh) / 2) / Math.tan(store.fovCam * D2R / 2) * scale;
    } else {
      f = (Math.max(W, H) / 2) / Math.tan(store.fovCam * D2R / 2);
    }
    S.f = f * S.zoom;
    video.style.transform = S.zoom !== 1 ? `scale(${S.zoom})` : '';
  } else {
    const y = S.yaw * D2R, p = S.pitch * D2R;
    const F = [Math.cos(p) * Math.sin(y), Math.cos(p) * Math.cos(y), Math.sin(p)];
    const Rr = [Math.cos(y), -Math.sin(y), 0];
    const B = [-F[0], -F[1], -F[2]];
    const U = [B[1] * Rr[2] - B[2] * Rr[1], B[2] * Rr[0] - B[0] * Rr[2], B[0] * Rr[1] - B[1] * Rr[0]];
    S.V = [...Rr, ...U, ...B];
    S.f = (H / 2) / Math.tan(S.fov * D2R / 2);
    video.style.transform = '';
  }
}

// Device quaternion -> view matrix V = Rz(screen angle) * R^T (world ENU -> screen camera frame).
function viewFromQuat(q) {
  const R = quat.matrix(q);
  const t = screenAngle(), c = Math.cos(t), s = Math.sin(t);
  const RT = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
  return [
    c * RT[0] - s * RT[3], c * RT[1] - s * RT[4], c * RT[2] - s * RT[5],
    s * RT[0] + c * RT[3], s * RT[1] + c * RT[4], s * RT[2] + c * RT[5],
    RT[6], RT[7], RT[8],
  ];
}
function projectWith(v, V, f) {
  const x = V[0] * v[0] + V[1] * v[1] + V[2] * v[2];
  const y = V[3] * v[0] + V[4] * v[1] + V[5] * v[2];
  const z = V[6] * v[0] + V[7] * v[1] + V[8] * v[2];
  if (z > -0.02) return null;
  return [S.cx + f * x / -z, S.cy - f * y / -z];
}

const tmp = [0, 0, 0];
// World ENU -> screen. Returns true and writes P=[x,y] if in front of the camera.
function project(v, P) {
  const V = S.V;
  const x = V[0] * v[0] + V[1] * v[1] + V[2] * v[2];
  const y = V[3] * v[0] + V[4] * v[1] + V[5] * v[2];
  const z = V[6] * v[0] + V[7] * v[1] + V[8] * v[2];
  if (z > -0.02) { P[2] = 0; P[3] = x; P[4] = y; return false; }
  P[0] = S.cx + S.f * x / -z; P[1] = S.cy - S.f * y / -z; P[2] = 1;
  return true;
}
const onScreen = (P, m = 40) => P[0] > -m && P[0] < S.W + m && P[1] > -m && P[1] < S.H + m;

function eqToEnu(v, o, out) {
  const M = S.eqM;
  out[0] = M[0] * v[o] + M[1] * v[o + 1] + M[2] * v[o + 2];
  out[1] = M[3] * v[o] + M[4] * v[o + 1] + M[5] * v[o + 2];
  out[2] = M[6] * v[o] + M[7] * v[o + 1] + M[8] * v[o + 2];
  refract(out, 0);
  return out;
}

// World vector of any selectable object (for the info sheet and the guide arrow).
function vecOf(obj) {
  if (!obj) return null;
  if (obj.kind === 'star') return eqToEnu(S.sky.starVec, obj.i * 3, [0, 0, 0]);
  if (obj.kind === 'const') return eqToEnu(obj.c.cv, 0, [0, 0, 0]);
  if (obj.kind === 'dso') return eqToEnu(obj.d.v, 0, [0, 0, 0]);
  if (obj.kind === 'body') { const b = S.bodies.find(x => x.id === obj.id); return b ? b.v : null; }
  if (obj.kind === 'sat') return satVec(obj.idx);
  if (obj.kind === 'plane') { const p = planes.positions().find(x => x.a.hex === obj.a.hex); return p ? p.v : null; }
  return null;
}

// ---------- rendering ----------
const P = [0, 0, 0, 0, 0], P2 = [0, 0, 0, 0, 0];
let labelGrid;
function labelFree(x, y, w, h) {
  // coarse occupancy grid of 24px cells
  const c0 = Math.floor((x) / 24), c1 = Math.floor((x + w) / 24), r0 = Math.floor((y - h) / 24), r1 = Math.floor(y / 24);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (labelGrid.has(r * 1000 + c)) return false;
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) labelGrid.add(r * 1000 + c);
  return true;
}
function label(text, x, y, color, font, force = false) {
  ctx2d.font = font;
  const w = ctx2d.measureText(text).width;
  if (!force && !labelFree(x, y, w, 12)) return;
  if (force) labelFree(x, y, w, 12);
  ctx2d.fillStyle = 'rgba(0,0,0,.55)';
  ctx2d.fillText(text, x + 1, y + 1);
  ctx2d.fillStyle = color;
  ctx2d.fillText(text, x, y);
}

function skyBackground() {
  const g = ctx2d;
  if (S.camera && S.mode === 'ar') { g.clearRect(0, 0, S.W, S.H); return; }
  const a = S.sunAlt;
  const top = a > 0 ? '#2f6fb3' : a > -6 ? '#1c3a6b' : a > -12 ? '#0d1a36' : a > -18 ? '#070d1f' : '#03050d';
  const bot = a > 0 ? '#8fc0e8' : a > -6 ? '#c07a5a' : a > -12 ? '#24305a' : '#0a1024';
  // gradient oriented by the horizon
  const hz = horizonLine();
  const grad = hz ? g.createLinearGradient(hz.ux, hz.uy, hz.dx, hz.dy) : g.createLinearGradient(0, 0, 0, S.H);
  grad.addColorStop(0, top); grad.addColorStop(1, bot);
  g.fillStyle = grad; g.fillRect(0, 0, S.W, S.H);
}

// Horizon is a great circle => straight line on screen. Returns helpers to clip the ground.
function horizonLine() {
  const V = S.V, f = S.f;
  const n = [V[2], V[5], V[8]]; // world Up in camera frame
  // ray d(x,y) = ((x-cx)/f, -(y-cy)/f, -1); above horizon when n·d > 0
  const val = (x, y) => n[0] * (x - S.cx) / f - n[1] * (y - S.cy) / f - n[2];
  const zen = [S.cx + f * n[0] / Math.max(1e-6, Math.abs(n[2])), S.cy - f * n[1] / Math.max(1e-6, Math.abs(n[2]))];
  const len = Math.hypot(n[0], n[1]) || 1e-6;
  return { val, ux: S.cx - n[0] / len * -S.H, uy: S.cy + n[1] / len * -S.H, dx: S.cx + n[0] / len * -S.H, dy: S.cy - n[1] / len * -S.H, zen };
}

function drawGround() {
  const hz = horizonLine();
  const pts = [[0, 0], [S.W, 0], [S.W, S.H], [0, S.H]];
  const out = [];
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4], va = hz.val(...a), vb = hz.val(...b);
    if (va < 0) out.push(a);
    if ((va < 0) !== (vb < 0)) { const t = va / (va - vb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  if (out.length < 3) return;
  const g = ctx2d;
  g.beginPath(); out.forEach((p, i) => i ? g.lineTo(...p) : g.moveTo(...p)); g.closePath();
  g.fillStyle = S.camera && S.mode === 'ar' ? 'rgba(10,14,20,.28)' : (S.sunAlt > -6 ? '#1d2418' : '#07090c');
  g.fill();
  // horizon stroke
  g.beginPath();
  let started = false;
  for (let az = 0; az <= 360; az += 2) {
    enuFromAzAlt(az, 0, tmp);
    if (project(tmp, P) && Math.abs(P[0]) < 4 * S.W) { started ? g.lineTo(P[0], P[1]) : g.moveTo(P[0], P[1]); started = true; } else started = false;
  }
  g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 1; g.stroke();
  // cardinal points
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  g.textAlign = 'center';
  names.forEach((nm, i) => {
    enuFromAzAlt(i * 45, 0, tmp);
    if (project(tmp, P) && onScreen(P, 0)) {
      g.font = i % 2 ? '600 12px "IBM Plex Sans Variable", system-ui, sans-serif' : '700 16px "IBM Plex Sans Variable", system-ui, sans-serif';
      g.fillStyle = nm === 'N' ? '#e9c483' : 'rgba(255,255,255,.85)';
      g.fillText(nm, P[0], P[1] + (i % 2 ? 16 : 20));
    }
  });
  g.textAlign = 'left';
}

function drawGrid() {
  const g = ctx2d;
  g.strokeStyle = 'rgba(140,180,255,.16)'; g.lineWidth = 1;
  const poly = (fn, from, to, step) => {
    g.beginPath(); let st = false;
    for (let t = from; t <= to; t += step) { fn(t); if (project(tmp, P) && Math.abs(P[0]) < 4 * S.W && Math.abs(P[1]) < 4 * S.H) { st ? g.lineTo(P[0], P[1]) : g.moveTo(P[0], P[1]); st = true; } else st = false; }
    g.stroke();
  };
  for (let alt = 15; alt < 90; alt += 15) poly(az => enuFromAzAlt(az, alt, tmp), 0, 360, 3);
  for (let az = 0; az < 360; az += 30) poly(alt => enuFromAzAlt(az, alt, tmp), 0, 88, 3);
  g.fillStyle = 'rgba(140,180,255,.5)'; g.font = '10px "IBM Plex Sans Variable", system-ui, sans-serif';
  for (let alt = 15; alt < 90; alt += 15) { enuFromAzAlt(Math.round(curAz().az / 30) * 30, alt, tmp); if (project(tmp, P) && onScreen(P, 0)) g.fillText(alt + '°', P[0] + 3, P[1] - 3); }
}

function curAz() {
  const V = S.V; // camera forward in world = -(third row)
  return azAltFromEnu([-V[6], -V[7], -V[8]]);
}

function drawConstellations() {
  const g = ctx2d, sky = S.sky;
  g.lineWidth = 1;
  g.strokeStyle = S.camera && S.mode === 'ar' ? 'rgba(150,200,255,.45)' : 'rgba(120,160,230,.32)';
  const a = [0, 0, 0], b = [0, 0, 0];
  g.beginPath();
  for (const c of sky.const) {
    for (const seg of c.lv) {
      for (let i = 1; i < seg.length; i++) {
        eqToEnu(seg[i - 1], 0, a); eqToEnu(seg[i], 0, b);
        if (project(a, P) && project(b, P2) && (onScreen(P, 200) || onScreen(P2, 200))) { g.moveTo(P[0], P[1]); g.lineTo(P2[0], P2[1]); }
      }
    }
  }
  g.stroke();
  if (!store.layers.labels) return;
  g.textAlign = 'center';
  for (const c of sky.const) {
    eqToEnu(c.cv, 0, a);
    if (a[2] < -0.05 || !project(a, P) || !onScreen(P, 0)) continue;
    const text = c.es;
    g.font = '12px "IBM Plex Sans Variable", system-ui, sans-serif';
    const w = g.measureText(text).width;
    if (!labelFree(P[0] - w / 2, P[1], w, 12)) continue;
    g.fillStyle = 'rgba(160,180,215,.6)';
    g.fillText(text, P[0], P[1]);
    S.picks.push({ x: P[0], y: P[1] - 4, r: Math.max(14, w / 2), prio: 0, obj: { kind: 'const', c } });
  }
  g.textAlign = 'left';
}

function magLimit() {
  const base = S.camera && S.mode === 'ar' ? 4.6 : S.sunAlt > -6 ? 3.2 : 6.2;
  return base + Math.log2(Math.max(1, S.mode === 'ar' ? S.zoom : 70 / S.fov)) * 0.9;
}

function drawStars() {
  const g = ctx2d, sky = S.sky, lim = magLimit(), v = sky.starVec, names = sky.names;
  const w = [0, 0, 0];
  const camera = S.camera && S.mode === 'ar';
  const labelMag = 1.6 + Math.log2(Math.max(1, S.mode === 'ar' ? S.zoom : 70 / S.fov)) * 1.4;
  for (let i = 0; i < sky.stars.length; i++) {
    const s = sky.stars[i];
    if (s[2] > lim) break; // sorted by magnitude
    eqToEnu(v, i * 3, w);
    if (w[2] < -0.1 || !project(w, P) || !onScreen(P, 8)) continue;
    const r = Math.max(0.7, Math.min(5, (lim + 1.1 - s[2]) * 0.48));
    const col = sky.col[i];
    if (s[2] < 1.8) {
      const gl = g.createRadialGradient(P[0], P[1], 0, P[0], P[1], r * 4);
      gl.addColorStop(0, col.replace('rgb', 'rgba').replace(')', ',.45)')); gl.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gl; g.fillRect(P[0] - r * 4, P[1] - r * 4, r * 8, r * 8);
    }
    g.globalAlpha = w[2] < 0 ? 0.35 : Math.min(1, 0.45 + (lim - s[2]) * 0.25);
    g.fillStyle = col;
    g.beginPath(); g.arc(P[0], P[1], r, 0, Math.PI * 2); g.fill();
    g.globalAlpha = 1;
    const n = names[String(s[4])];
    S.picks.push({ x: P[0], y: P[1], r: r + 2, prio: n && (n.n || n.es) ? 2.2 - s[2] * 0.2 : 0.5 - s[2] * 0.1, obj: { kind: 'star', i } });
    if (store.layers.labels && n && (n.es || n.n) && s[2] < labelMag) {
      label(n.es || n.n, P[0] + r + 4, P[1] + 4, camera ? 'rgba(255,255,255,.92)' : 'rgba(225,232,255,.85)', '500 12px "IBM Plex Sans Variable", system-ui, sans-serif');
    }
  }
}

function drawDso() {
  const g = ctx2d, w = [0, 0, 0];
  const lim = S.mode === 'ar' ? 7.5 + Math.log2(S.zoom) : 7 + Math.log2(70 / S.fov) * 1.5;
  for (const d of S.sky.dso) {
    if (d.m > lim) continue;
    eqToEnu(d.v, 0, w);
    if (w[2] < -0.05 || !project(w, P) || !onScreen(P, 10)) continue;
    g.strokeStyle = 'rgba(255,170,220,.7)'; g.lineWidth = 1;
    g.beginPath();
    if (d.t && d.t.includes('galaxia')) g.ellipse(P[0], P[1], 6, 3.2, -0.5, 0, Math.PI * 2);
    else if (d.t && d.t.includes('cúmulo')) { g.setLineDash([2, 2]); g.arc(P[0], P[1], 5, 0, Math.PI * 2); }
    else g.rect(P[0] - 4, P[1] - 4, 8, 8);
    g.stroke(); g.setLineDash([]);
    S.picks.push({ x: P[0], y: P[1], r: 10, prio: 1.2, obj: { kind: 'dso', d } });
    if (store.layers.labels && (d.m < 5.5 || lim > 8.5)) label(d.n && d.n.length < 24 ? d.n : d.id, P[0] + 8, P[1] + 4, 'rgba(255,190,230,.85)', '11px "IBM Plex Sans Variable", system-ui, sans-serif');
  }
}

function drawBodies() {
  const g = ctx2d;
  for (const b of S.bodies) {
    if (b.alt < -5 || !project(b.v, P) || !onScreen(P, 40)) continue;
    let r;
    if (b.kind === 'moon' || b.kind === 'sun') {
      r = Math.max(b.kind === 'sun' ? 13 : 11, S.f * 0.0045);
      if (b.kind === 'sun') {
        const gl = g.createRadialGradient(P[0], P[1], r * 0.6, P[0], P[1], r * 3.2);
        gl.addColorStop(0, 'rgba(255,220,120,.6)'); gl.addColorStop(1, 'rgba(255,200,80,0)');
        g.fillStyle = gl; g.beginPath(); g.arc(P[0], P[1], r * 3.2, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#ffe28a'; g.beginPath(); g.arc(P[0], P[1], r, 0, Math.PI * 2); g.fill();
      } else drawMoon(P[0], P[1], r);
    } else {
      r = Math.max(2.6, Math.min(6, 4.6 - (b.mag ?? 3) * 0.5));
      const gl = g.createRadialGradient(P[0], P[1], 0, P[0], P[1], r * 3.5);
      gl.addColorStop(0, b.color + 'aa'); gl.addColorStop(1, b.color + '00');
      g.fillStyle = gl; g.beginPath(); g.arc(P[0], P[1], r * 3.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = b.color; g.beginPath(); g.arc(P[0], P[1], r, 0, Math.PI * 2); g.fill();
      if (b.id === 'Saturn') { g.strokeStyle = b.color; g.lineWidth = 1.2; g.beginPath(); g.ellipse(P[0], P[1], r * 2.2, r * 0.8, -0.35, 0, Math.PI * 2); g.stroke(); }
    }
    S.picks.push({ x: P[0], y: P[1], r: r + 6, prio: 6, obj: { kind: 'body', id: b.id } });
    if (store.layers.labels) label(b.es, P[0] + r + 6, P[1] + 4, '#ffe6a8', '600 13px "IBM Plex Sans Variable", system-ui, sans-serif', true);
  }
}

function drawMoon(x, y, r) {
  const g = ctx2d, moon = S.bodies.find(b => b.id === 'Moon'), sun = S.bodies.find(b => b.id === 'Sun');
  const k = moon.phase ?? 0.5; // illuminated fraction
  // Bright limb points to the Sun on screen.
  let ang = 0;
  if (project(sun.v, P2)) ang = Math.atan2(P2[1] - y, P2[0] - x);
  else ang = Math.atan2(-P2[4], P2[3]);
  g.save(); g.translate(x, y); g.rotate(ang);
  g.fillStyle = 'rgba(40,44,52,.85)'; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f1efe6';
  g.beginPath();
  g.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false); // lit half facing +x (towards the Sun)
  const tx = r * (1 - 2 * k); // terminator ellipse semi-axis (negative => gibbous)
  g.ellipse(0, 0, Math.abs(tx), r, 0, Math.PI / 2, -Math.PI / 2, tx > 0);
  g.fill();
  g.restore();
}

const GROUP_STYLE = {
  stations: { c: '#ffd36b', r: 4.5, prio: 7 },
  visual: { c: '#f4f6ff', r: 2.6, prio: 4 },
  starlink: { c: '#7fe3ff', r: 1.7, prio: 3 },
  gnss: { c: '#c8a6ff', r: 2.2, prio: 3 },
};
function drawSats(now) {
  const g = ctx2d, Pp = S.satPos;
  if (!Pp || !S.satMeta.length) return;
  const b = Pp.buf, st = Pp.stride, f = (now - Pp.t0) / Pp.dt, v = [0, 0, 0];
  const center = Math.min(S.W, S.H) * 0.18;
  for (let o = 0; o < b.length; o += st) {
    const idx = b[o], m = S.satMeta[idx];
    if (!m || !store.layers[m.group]) continue;
    v[0] = b[o + 1] + (b[o + 4] - b[o + 1]) * f; v[1] = b[o + 2] + (b[o + 5] - b[o + 2]) * f; v[2] = b[o + 3] + (b[o + 6] - b[o + 3]) * f;
    const n = Math.hypot(v[0], v[1], v[2]); v[0] /= n; v[1] /= n; v[2] /= n;
    if (v[2] < 0 || !project(v, P) || !onScreen(P, 10)) continue;
    const sty = GROUP_STYLE[m.group], lit = b[o + 10] > 0.5;
    g.globalAlpha = lit ? 1 : 0.45;
    if (m.group === 'stations') {
      g.fillStyle = sty.c; g.beginPath(); g.arc(P[0], P[1], sty.r, 0, Math.PI * 2); g.fill();
      g.strokeStyle = sty.c; g.lineWidth = 1.4; g.beginPath(); g.moveTo(P[0] - 10, P[1]); g.lineTo(P[0] + 10, P[1]); g.stroke();
    } else {
      g.fillStyle = sty.c; g.beginPath(); g.arc(P[0], P[1], sty.r, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
    S.picks.push({ x: P[0], y: P[1], r: sty.r + 5, prio: sty.prio, obj: { kind: 'sat', idx } });
    if (!store.layers.labels) continue;
    const near = Math.hypot(P[0] - S.cx, P[1] - S.cy) < center;
    if (m.group === 'stations' || (m.group === 'visual' && near) || (near && m.group !== 'starlink') || (m.group === 'starlink' && near && S.zoom * 70 / S.fov > 1.5)) {
      const name = m.norad === 25544 ? 'ISS' : m.name.replace(/ \(.*\)$/, '');
      label(name, P[0] + 8, P[1] - 4, sty.c, m.group === 'stations' ? '700 13px "IBM Plex Sans Variable", system-ui, sans-serif' : '11px "IBM Plex Sans Variable", system-ui, sans-serif', m.group === 'stations');
    }
  }
}

// Lucide 'plane' icon (ISC), drawn as a map symbol.
const PLANE = new Path2D('M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2');
function drawPlanes(now) {
  const g = ctx2d;
  const ahead = [0, 0, 0];
  for (const p of planes.positions(now)) {
    if (!project(p.v, P) || !onScreen(P, 20)) continue;
    // screen heading: project a point 2 km ahead along the track at the same height
    const a = p.a, tr = (a.track || 0) * D2R;
    const e = p.v[0] * p.dist + Math.sin(tr) * 2000, n = p.v[1] * p.dist + Math.cos(tr) * 2000, u = p.v[2] * p.dist;
    const L = Math.hypot(e, n, u); ahead[0] = e / L; ahead[1] = n / L; ahead[2] = u / L;
    let ang = 0;
    if (project(ahead, P2)) ang = Math.atan2(P2[1] - P[1], P2[0] - P[0]);
    const emer = a.emergency && a.emergency !== 'none';
    g.save(); g.translate(P[0], P[1]); g.rotate(ang + Math.PI / 2);
    g.fillStyle = emer ? '#ff5a5a' : '#9dffb0';
    g.rotate(-Math.PI / 4); g.scale(0.85, 0.85); g.translate(-12, -12);
    g.lineWidth = 2.2; g.lineJoin = 'round'; g.lineCap = 'round';
    g.strokeStyle = 'rgba(0,0,0,.55)'; g.stroke(PLANE); g.lineWidth = 1.6; g.strokeStyle = g.fillStyle; g.stroke(PLANE);
    g.restore();
    S.picks.push({ x: P[0], y: P[1], r: 16, prio: 6.5, obj: { kind: 'plane', a } });
    if (store.layers.labels) {
      const alt = '';
      label(`${a.flight || a.reg || a.hex.toUpperCase()}${alt}`, P[0] + 11, P[1] + 4, emer ? '#ff8080' : '#b8ffc6', '600 11px "IBM Plex Sans Variable", system-ui, sans-serif', true);
    }
  }
}

function drawSelection() {
  const g = ctx2d, sel = S.selected;
  if (!sel) return;
  if (sel.kind === 'sat' && S.satTrack && S.satTrack.idx === sel.idx) {
    const pts = S.satTrack.pts, v = [0, 0, 0];
    g.strokeStyle = 'rgba(233,196,131,.6)'; g.setLineDash([4, 5]); g.lineWidth = 1.5; g.beginPath();
    let st = false;
    for (let i = 0; i < pts.length; i += 3) {
      v[0] = pts[i]; v[1] = pts[i + 1]; v[2] = pts[i + 2];
      if (!Number.isNaN(v[0]) && v[2] > -0.02 && project(v, P) && Math.abs(P[0]) < 4 * S.W) { st ? g.lineTo(P[0], P[1]) : g.moveTo(P[0], P[1]); st = true; } else st = false;
    }
    g.stroke(); g.setLineDash([]);
  }
  if (sel.kind === 'const') {
    // highlight its lines
    const a = [0, 0, 0], b = [0, 0, 0];
    g.strokeStyle = 'rgba(233,196,131,.9)'; g.lineWidth = 2; g.beginPath();
    for (const seg of sel.c.lv) for (let i = 1; i < seg.length; i++) {
      eqToEnu(seg[i - 1], 0, a); eqToEnu(seg[i], 0, b);
      if (project(a, P) && project(b, P2)) { g.moveTo(P[0], P[1]); g.lineTo(P2[0], P2[1]); }
    }
    g.stroke();
  }
}

// Ring around the target, or an arrow at the screen edge pointing to it.
function drawTarget() {
  const t = S.target || S.selected;
  if (!t) return;
  const v = vecOf(t);
  if (!v) return;
  const g = ctx2d;
  const inFront = project(v, P);
  if (inFront && onScreen(P, -30)) {
    const pulse = 18 + Math.sin(performance.now() / 300) * 2;
    g.strokeStyle = '#e9c483'; g.lineWidth = 2;
    g.beginPath(); g.arc(P[0], P[1], pulse, 0, Math.PI * 2); g.stroke();
    return;
  }
  let dx, dy;
  if (inFront) { dx = P[0] - S.cx; dy = P[1] - S.cy; } else { dx = P[3]; dy = -P[4]; if (!dx && !dy) dy = 1; }
  const ang = Math.atan2(dy, dx);
  const m = 46, hw = S.W / 2 - m, hh = S.H / 2 - m;
  const k = Math.min(hw / Math.abs(Math.cos(ang) || 1e-6), hh / Math.abs(Math.sin(ang) || 1e-6));
  const x = S.cx + Math.cos(ang) * k, y = S.cy + Math.sin(ang) * k;
  g.save(); g.translate(x, y); g.rotate(ang);
  g.fillStyle = '#e9c483';
  g.beginPath(); g.moveTo(16, 0); g.lineTo(-8, -11); g.lineTo(-3, 0); g.lineTo(-8, 11); g.closePath(); g.fill();
  g.restore();
  const { alt } = azAltFromEnu(v);
  g.font = '600 12px "IBM Plex Sans Variable", system-ui, sans-serif'; g.textAlign = 'center';
  g.fillStyle = '#e9c483';
  g.fillText(alt < 0 ? 'bajo el horizonte' : targetName(t), x - Math.cos(ang) * 30, y - Math.sin(ang) * 30 + 4);
  g.textAlign = 'left';
}

function targetName(t) {
  if (t.kind === 'body') return S.bodies.find(b => b.id === t.id)?.es || '';
  if (t.kind === 'star') { const n = S.sky.names[String(S.sky.stars[t.i][4])] || {}; return n.es || n.n || ''; }
  if (t.kind === 'const') return t.c.es;
  if (t.kind === 'dso') return t.d.n || t.d.id;
  if (t.kind === 'sat') { const m = S.satMeta[t.idx]; return m?.norad === 25544 ? 'ISS' : m?.name || ''; }
  if (t.kind === 'plane') return t.a.flight || t.a.hex;
  return '';
}

function drawReticle() {
  const g = ctx2d, a = S.aim, cx = S.cx, cy = S.cy;
  // thin crosshair with an open centre, outlined so it reads over the camera image
  const seg = [[6, 0, 15, 0], [-6, 0, -15, 0], [0, 6, 0, 15], [0, -6, 0, -15]];
  for (const [w, c] of [[3, 'rgba(0,0,0,.45)'], [1.25, a ? '#e9c483' : 'rgba(255,255,255,.8)']]) {
    g.strokeStyle = c; g.lineWidth = w; g.beginPath();
    for (const [x0, y0, x1, y1] of seg) { g.moveTo(cx + x0, cy + y0); g.lineTo(cx + x1, cy + y1); }
    g.stroke();
  }
  if (!a) return;
  // corner brackets around the aimed object
  const h = Math.max(12, a.r + 7), l = Math.max(5, h * 0.45);
  for (const [w, c] of [[3, 'rgba(0,0,0,.4)'], [1.5, '#e9c483']]) {
    g.strokeStyle = c; g.lineWidth = w; g.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x = a.x + sx * h, y = a.y + sy * h;
      g.moveTo(x - sx * l, y); g.lineTo(x, y); g.lineTo(x, y - sy * l);
    }
    g.stroke();
  }
}

// compass dial, bottom left: north mark turns with the view; a dot marks the selected or searched object
function drawDial() {
  if (!S.V) return;
  const g = ctx2d, x = 40, y = S.dialY || S.H - 120, R = 24, { az } = curAz();
  g.fillStyle = 'rgba(10,12,17,.88)'; g.beginPath(); g.arc(x, y, R + 4, 0, Math.PI * 2); g.fill();
  g.strokeStyle = 'rgba(255,255,255,.14)'; g.lineWidth = 1; g.stroke();
  for (let d = 0; d < 360; d += 30) {
    const t = (d - az - 90) * D2R, main = d % 90 === 0;
    g.strokeStyle = d === 0 ? '#e9c483' : main ? 'rgba(255,255,255,.6)' : 'rgba(255,255,255,.25)';
    g.lineWidth = d === 0 ? 2 : 1;
    g.beginPath(); g.moveTo(x + Math.cos(t) * (R - (main ? 6 : 4)), y + Math.sin(t) * (R - (main ? 6 : 4))); g.lineTo(x + Math.cos(t) * R, y + Math.sin(t) * R); g.stroke();
  }
  const tn = (-az - 90) * D2R;
  g.font = '600 10px "IBM Plex Sans Variable", system-ui, sans-serif'; g.textAlign = 'center'; g.fillStyle = '#e9c483';
  g.fillText('N', x + Math.cos(tn) * (R - 12), y + Math.sin(tn) * (R - 12) + 3.5);
  g.textAlign = 'left';
  // where you are looking: fixed pointer at the top
  g.fillStyle = '#e8ebf1'; g.beginPath(); g.moveTo(x, y - R + 1); g.lineTo(x - 4, y - R + 8); g.lineTo(x + 4, y - R + 8); g.closePath(); g.fill();
  const obj = S.selected || S.target, v = obj && vecOf(obj);
  if (v) {
    const t = (azAltFromEnu(v).az - az - 90) * D2R;
    g.fillStyle = '#e9c483'; g.beginPath(); g.arc(x + Math.cos(t) * (R + 4), y + Math.sin(t) * (R + 4), 3, 0, Math.PI * 2); g.fill();
  }
}

// compass tape along the top edge
function drawTape() {
  if (!S.V) return;
  const g = ctx2d, y0 = S.tapeTop || 0, H = 36, B = 40, W = S.W, cx = W / 2;
  const { az } = curAz(), ppd = Math.max(4, W / 100);
  g.fillStyle = 'rgba(10,12,17,.93)'; g.fillRect(0, 0, W, y0 + B);
  g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(0, y0 + B - 1, W, 1);
  const span = cx / ppd + 5, names = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  g.textAlign = 'center';
  for (let d = Math.ceil((az - span) / 5) * 5; d <= az + span; d += 5) {
    const x = cx + (d - az) * ppd, n = ((d % 360) + 360) % 360;
    const major = n % 15 === 0, card = n % 45 === 0;
    g.fillStyle = card ? 'rgba(255,255,255,.7)' : major ? 'rgba(255,255,255,.4)' : 'rgba(255,255,255,.2)';
    g.fillRect(Math.round(x), y0 + H - (card ? 11 : major ? 8 : 5), 1, card ? 11 : major ? 8 : 5);
    if (card) {
      g.font = "600 13px 'IBM Plex Sans Variable', system-ui, sans-serif";
      g.fillStyle = n === 0 ? '#e9c483' : '#e8ebf1';
      g.fillText(names[n / 45], x, y0 + 17);
    } else if (major) {
      g.font = "11px 'IBM Plex Mono', ui-monospace, monospace";
      g.fillStyle = 'rgba(232,235,241,.5)';
      g.fillText(String(n), x, y0 + 16);
    }
  }
  g.textAlign = 'left';
  g.fillStyle = '#e9c483'; g.fillRect(Math.round(cx) - 1, y0 + H - 14, 2, 14);
}
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

// ---------- aiming: the object closest to the reticle ----------
function objKey(o) {
  if (!o) return '';
  return o.kind + ':' + (o.kind === 'star' ? o.i : o.kind === 'const' ? o.c.id : o.kind === 'dso' ? o.d.id : o.kind === 'body' ? o.id : o.kind === 'sat' ? o.idx : o.kind === 'plane' ? o.a.hex : '');
}
function aimName(o) {
  if (o.kind === 'star') { const s = S.sky.stars[o.i], n = S.sky.names[String(s[4])] || {}; const c = S.sky.constById.get(n.c); return n.es || n.n || (n.b && c ? `${n.b} ${c.gen}` : `HIP ${s[4]}`); }
  return targetName(o);
}
function aimFacts(o) {
  if (o.kind === 'body') { const b = S.bodies.find(x => x.id === o.id); return b.kind === 'sun' ? 'No lo mires directamente' : `${b.kind === 'planet' ? 'Planeta' : 'Luna'}, magnitud ${fmt.num(b.mag, 1)}`; }
  if (o.kind === 'star') { const s = S.sky.stars[o.i], n = S.sky.names[String(s[4])] || {}; const c = S.sky.constById.get(n.c); return `${c ? 'Estrella de ' + c.es : 'Estrella'}, magnitud ${fmt.num(s[2], 1)}`; }
  if (o.kind === 'const') return `Constelación, ${o.c.la}`;
  if (o.kind === 'dso') { const t = o.d.t ? o.d.t[0].toUpperCase() + o.d.t.slice(1) : 'Cielo profundo'; return o.d.m != null ? `${t}, magnitud ${fmt.num(o.d.m, 1)}` : t; }
  if (o.kind === 'sat') {
    const m = S.satMeta[o.idx], l = satLive(o.idx);
    const k = { stations: 'Estación espacial', visual: 'Satélite', starlink: 'Starlink', gnss: 'Satélite de navegación' }[m.group] || 'Satélite';
    return l ? `${k} a ${fmt.num(l.height)} km, ${l.lit ? 'iluminado' : 'en sombra'}` : k;
  }
  if (o.kind === 'plane') {
    const a = o.a, alt = a.altFt != null ? `${fmt.num(a.altFt * 0.3048 / 1000, 1)} km de altura` : '';
    const rt = a.flight ? routeIfReady(a.flight) : null;
    if (rt && checkRoute(rt, a)) return `De ${rt.origin.city} a ${rt.destination.city}${alt ? ', ' + alt : ''}`;
    return [a.type || 'Avión', alt, a.gs ? `${fmt.num(a.gs * 1.852)} km/h` : null].filter(Boolean).join(', ');
  }
  return '';
}
const aimEl = $('#aim');
function updateAim(now) {
  const R = clamp(Math.min(S.W, S.H) * 0.09, 34, 70);
  let best = null, bestScore = Infinity, cur = null;
  for (const p of S.picks) {
    const d = Math.hypot(p.x - S.cx, p.y - S.cy);
    if (d > R + Math.min(p.r, 20)) continue;
    const score = d - p.prio * 6;
    if (score < bestScore) { bestScore = score; best = p; }
    if (S.aimKey && objKey(p.obj) === S.aimKey) cur = { p, score };
  }
  // hysteresis: keep the current target unless another one is clearly better
  if (cur && best && best !== cur.p && cur.score - bestScore < 10) best = cur.p;
  S.aim = best;
  const key = best ? objKey(best.obj) : '';
  const hide = !best || !!S.selected || document.querySelector('.panel.open');
  if (key !== S.aimKey) {
    S.aimKey = key;
    if (best && best.prio >= 2.5 && S.mode === 'ar' && navigator.vibrate) { try { navigator.vibrate(8); } catch { /* */ } }
    S.aimT = 0;
  }
  if (best && now - (S.aimT || 0) > 500) {
    S.aimT = now;
    aimEl.querySelector('.aim-n').textContent = aimName(best.obj);
    aimEl.querySelector('.aim-m').textContent = aimFacts(best.obj);
    S.aimSize = [aimEl.offsetWidth, aimEl.offsetHeight];
  }
  if (best && !hide) placeAim(best);
  aimEl.classList.toggle('show', !hide);
}
// The label sits under the object's corner brackets (above them near the bottom), inside the screen.
function placeAim(a) {
  const [w, h] = S.aimSize || [200, 50], gap = Math.max(12, a.r + 7) + 10;
  let x = a.x - w / 2, y = a.y + gap;
  const bottom = (S.dockTop || S.H) - 70;
  if (y + h > bottom) y = a.y - gap - h;
  x = clamp(x, 12, S.W - w - 12); y = clamp(y, (S.tapeTop || 0) + 48, bottom);
  const p = S.aimPos;
  S.aimPos = p && Math.hypot(p[0] - x, p[1] - y) < 80 ? [p[0] + (x - p[0]) * 0.4, p[1] + (y - p[1]) * 0.4] : [x, y];
  aimEl.style.transform = `translate(${S.aimPos[0].toFixed(1)}px, ${S.aimPos[1].toFixed(1)}px)`;
}
aimEl.addEventListener('click', () => { if (S.aim) select(S.aim.obj); });

// ---------- automatic calibration ----------
const autocal = new AutoCal(video);
let lastCalToast = 0;
function runAutoCal(now) {
  if (S.mode !== 'ar' || !S.camera || !S.Vraw || !video.videoWidth) return;
  const vw = video.videoWidth, vh = video.videoHeight;
  const fRaw = (Math.max(vw, vh) / 2) / Math.tan(store.fovCam * D2R / 2) * S.scale0;
  autocal.step({
    now, V: S.Vraw, f: fRaw, cx: S.cx, cy: S.cy, W: S.W, H: S.H, scale: S.scale0, bodies: S.bodies,
    project: projectWith,
    calibrate: store.autoCal && S.zoom === 1,
    alt: Math.asin(clamp(-S.Vraw[8], -1, 1)) / D2R,
    sunAlt: S.sunAlt ?? 0,
    stars: brightStars,
    exposure: () => { try { const st = S.track?.getSettings?.(); return st && st.exposureTime ? { t: st.exposureTime, iso: st.iso } : null; } catch { return null; } },
    onIndoor: setIndoor,
    fovFromF: f => 2 * Math.atan((Math.max(vw, vh) / 2) / (f / S.scale0)) / D2R,
    onFov: (deg, first) => {
      const before = store.fovCam;
      store.fovCam = Math.round((first ? deg : before + (deg - before) * 0.3) * 2) / 2;
      save(); syncSettings();
      if (first && Math.abs(store.fovCam - before) >= 1) { toast(`Campo de visión ajustado a ${store.fovCam}°`); track('auto_calibration', { calibration_kind: 'fov' }); }
    },
    onHeading: (d, name) => {
      store.calib = clamp(((store.calib + d + 540) % 360) - 180, -180, 180);
      orient.userOffset = store.calib; save(); syncSettings();
      if (now - lastCalToast > 30000) { lastCalToast = now; track('auto_calibration', { calibration_kind: name === 'Sol' ? 'sun' : name === 'Luna' ? 'moon' : 'stars' }); toast(`Brújula ajustada con ${name === 'Sol' ? 'el Sol' : name === 'Luna' ? 'la Luna' : 'las estrellas'}`); }
    },
  });
}

// Bright stars and planets above the horizon, for the star-pattern compass correction (cached 1 s).
let brightCache = { t: 0, list: [] };
function brightStars() {
  const now = Date.now();
  if (now - brightCache.t < 1000) return brightCache.list;
  const sky = S.sky, list = [], w = [0, 0, 0];
  for (let i = 0; i < sky.stars.length && sky.stars[i][2] < 3; i++) {
    eqToEnu(sky.starVec, i * 3, w);
    if (w[2] > 0.1) list.push(azAltFromEnu(w));
  }
  for (const b of S.bodies) if (b.kind === 'planet' && b.mag < 1.5 && b.alt > 5) list.push({ az: b.az, alt: b.alt });
  brightCache = { t: now, list };
  return list;
}

function setIndoor(v) {
  S.indoor = v;
  $('#indoor').hidden = !v;
  document.body.classList.toggle('indoor', v);
}

let last = performance.now();
function frame(t) {
  const dt = Math.min(100, t - last); last = t;
  requestAnimationFrame(frame);
  if (!S.sky || document.hidden) return;
  const now = Date.now();
  if (now - S.eqT > 1000) { S.eqM = eqjToEnu(new Date(now), S.lat, S.lon, S.h); S.eqT = now; }
  if (now - S.bodyT > 2000) { S.bodies = solarSystem(new Date(now), S.lat, S.lon, S.h); S.sunAlt = S.bodies[0].alt; S.bodyT = now; }
  computeView(dt);
  animateTo(dt);
  const g = ctx2d;
  g.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  labelGrid = new Set();
  S.picks = [];
  skyBackground();
  if (store.layers.grid) drawGrid();
  if (store.layers.const) drawConstellations();
  drawSelection();
  if (store.layers.planets) drawBodies();
  if (store.layers.aircraft) drawPlanes(now);
  drawSats(now);
  if (store.layers.dso) drawDso();
  if (store.layers.stars) drawStars();
  drawGround();
  drawTarget();
  updateAim(t);
  drawReticle();
  drawTape();
  drawDial();
  runAutoCal(t);
  if (t - (S.statusT || 0) > 250) { S.statusT = t; updateStatus(); }
}

// ---------- readout ----------
function updateStatus() {
  if (!S.V) return;
  const { az, alt } = curAz();
  $('#az').textContent = `${Math.round((az + 360) % 360)}° ${cardinal(az)}`;
  $('#alt').textContent = `${alt >= 0 ? '+' : ''}${Math.round(alt)}°`;
  $('#locNow').textContent = S.loc === 'gps' ? `GPS, precisión ${Math.round(S.locAcc || 0)} m` : S.loc === 'manual' ? `${fmt.num(S.lat, 3)}, ${fmt.num(S.lon, 3)}` : 'Aproximada (Madrid)';
  $('#calState').hidden = S.indoor || !(S.mode === 'ar' && orient.accuracy != null && (orient.accuracy < 0 || orient.accuracy > 25));
}

// ---------- interaction ----------
const pointers = new Map();
let gesture = null;
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now() });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    gesture = { pinch: Math.hypot(a.x - b.x, a.y - b.y), fov: S.fov, zoom: S.zoom };
  }
  S.anim = null;
});
canvas.addEventListener('pointermove', e => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (pointers.size === 2 && gesture) {
    const [a, b] = [...pointers.values()];
    const k = Math.hypot(a.x - b.x, a.y - b.y) / gesture.pinch;
    if (S.mode === 'ar') S.zoom = clamp(gesture.zoom * k, 1, 8);
    else S.fov = clamp(gesture.fov / k, 8, 110);
    return;
  }
  if (S.mode !== 'ar' && pointers.size === 1) {
    if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) >= 8) S.framed = null; // a real drag: the user owns the view now
    S.yaw = (S.yaw - dx / S.f / D2R + 360) % 360;
    S.pitch = clamp(S.pitch + dy / S.f / D2R, -85, 89.5);
  }
});
const endPointer = e => {
  const p = pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  if (pointers.size < 2) gesture = null;
  if (!p || pointers.size) return;
  if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < 8 && performance.now() - p.t0 < 500) tap(e.clientX, e.clientY);
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', e => { pointers.delete(e.pointerId); gesture = null; });
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const k = Math.exp(e.deltaY * 0.0015);
  if (S.mode === 'ar') S.zoom = clamp(S.zoom / k, 1, 8); else S.fov = clamp(S.fov * k, 8, 110);
}, { passive: false });
window.addEventListener('keydown', e => {
  if (e.target.closest('input')) return;
  const step = e.shiftKey ? 15 : 4;
  if (e.key === 'ArrowLeft') S.yaw = (S.yaw - step + 360) % 360;
  else if (e.key === 'ArrowRight') S.yaw = (S.yaw + step) % 360;
  else if (e.key === 'ArrowUp') S.pitch = clamp(S.pitch + step, -85, 89.5);
  else if (e.key === 'ArrowDown') S.pitch = clamp(S.pitch - step, -85, 89.5);
  else if (e.key === '+' || e.key === '=') S.fov = clamp(S.fov / 1.2, 8, 110);
  else if (e.key === '-') S.fov = clamp(S.fov * 1.2, 8, 110);
  else if (e.key === 'Escape') { closePanels(); closeSheet(); }
  else if (e.key === '/') { e.preventDefault(); openPanel('search'); }
});
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function tap(x, y) {
  let best = null, bestScore = Infinity;
  for (const p of S.picks) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d > Math.max(24, p.r + 12)) continue;
    const score = d - p.prio * 4;
    if (score < bestScore) { bestScore = score; best = p; }
  }
  if (best) select(best.obj);
  else { closeSheet(); closePanels(); }
}

// ---------- detail sheet ----------
const sheet = $('#sheet'), sheetBody = $('#sheetBody');
function select(obj) {
  if (S.framed !== obj) S.framed = null;
  S.selected = obj;
  S.target = null;
  S.satTrack = null;
  if (!obj) { sheet.classList.remove('open'); sheet.setAttribute('aria-hidden', 'true'); return; }
  closePanels();
  if (obj.kind === 'sat') worker.postMessage({ type: 'track', idx: obj.idx });
  renderInfo(sheetBody, obj, {
    sky: S.sky, lat: S.lat, lon: S.lon, h: S.h, now: new Date(), bodies: S.bodies, satMeta: S.satMeta,
    arMode: S.mode === 'ar', vec: vecOf, satLive,
    planeLive: hex => planes.positions().find(p => p.a.hex === hex) || null,
    onTrack: (idx, fn) => { S.trackCb = { idx, fn }; },
    onCalibrate: calibrateOn,
  });
  sheet.classList.add('open'); sheet.setAttribute('aria-hidden', 'false');
  sheet.scrollTop = 0;
  track('open_object', { object_kind: obj.kind });
}
// closing the sheet re-centres the object it showed (manual mode), since the sheet had pushed it aside
// Closing the sheet re-centres the object only if lookAt had shifted the view for it and the user has not moved since.
function closeSheet() { const o = S.framed; S.framed = null; select(null); if (o) lookAt(o); }
$('#sheetClose').addEventListener('click', closeSheet);

function calibrateOn(obj) {
  const v = vecOf(obj);
  if (!v) return;
  const want = azAltFromEnu(v).az, have = curAz().az;
  let d = ((want - have + 540) % 360) - 180;
  store.calib = clamp(((store.calib + d + 540) % 360) - 180, -180, 180);
  orient.userOffset = store.calib;
  save(); syncSettings();
  toast(`Brújula corregida ${d > 0 ? '+' : ''}${d.toFixed(1)}°`);
}

// ---------- smooth camera moves (manual mode) ----------
function lookAt(obj) {
  const v = vecOf(obj);
  if (!v) return;
  const { az, alt } = azAltFromEnu(v);
  if (S.mode === 'ar') return;
  // Frame the object in the part of the screen the detail sheet leaves free.
  let dx = 0, dy = 0;
  if (sheet.classList.contains('open')) {
    // final position (the sheet may still be sliding in)
    if (S.W >= 820) dx = (S.W - 12 - sheet.offsetWidth) / 2 - S.cx;
    else dy = ((S.tapeTop || 0) + 40 + (S.dockTop || S.H) - sheet.offsetHeight) / 2 - S.cy;
  }
  const fz = S.f || 500;
  S.framed = dx || dy ? obj : null; // the view was shifted to clear the sheet
  S.anim = { yaw: (az - Math.atan(dx / fz) / D2R + 360) % 360, pitch: clamp(alt + Math.atan(dy / fz) / D2R, -20, 89) };
}
function animateTo(dt) {
  if (!S.anim || S.mode === 'ar') return;
  const k = 1 - Math.pow(0.0015, dt / 1000);
  const dy = ((S.anim.yaw - S.yaw + 540) % 360) - 180, dp = S.anim.pitch - S.pitch;
  S.yaw = (S.yaw + dy * k + 360) % 360; S.pitch += dp * k;
  if (Math.abs(dy) < 0.05 && Math.abs(dp) < 0.05) S.anim = null;
}

// ---------- panels ----------
function openPanel(name) {
  const p = $(`#panel-${name}`);
  const isOpen = p.classList.contains('open');
  closePanels();
  if (isOpen) return;
  select(null);
  p.classList.add('open'); p.setAttribute('aria-hidden', 'false');
  if (name === 'search') { searchTracked = false; const i = $('#q'); i.value = ''; renderSearch(''); setTimeout(() => i.focus(), 50); }
}
function closePanels() { document.querySelectorAll('.panel.open').forEach(p => { p.classList.remove('open'); p.setAttribute('aria-hidden', 'true'); }); }
document.querySelectorAll('[data-panel]').forEach(b => b.addEventListener('click', () => openPanel(b.dataset.panel)));
document.querySelectorAll('.panel .close').forEach(b => b.addEventListener('click', closePanels));

// Layers
document.querySelectorAll('#panel-layers input[type=checkbox]').forEach(cb => {
  cb.checked = !!store.layers[cb.name];
  cb.addEventListener('change', () => {
    store.layers[cb.name] = cb.checked; save();
    if (['stations', 'visual', 'starlink', 'gnss'].includes(cb.name)) worker.postMessage({ type: 'enabled', enabled: satEnabled() });
    if (cb.name === 'aircraft') { planes.enabled = cb.checked; if (cb.checked) planes.start(); else planes.stop(); }
  });
});

// Settings
function syncSettings() {
  $('#calib').value = store.calib; $('#calibVal').textContent = `${store.calib > 0 ? '+' : ''}${Number(store.calib).toFixed(1)}°`;
  $('#fov').value = store.fovCam; $('#fovVal').textContent = `${store.fovCam}°`;
  $('#autoCal').checked = store.autoCal;
  $('#night').checked = store.night; document.body.classList.toggle('night', store.night);
  $('#lat').value = store.manualLoc ? store.manualLoc.lat : '';
  $('#lon').value = store.manualLoc ? store.manualLoc.lon : '';
  $('#decl').textContent = `${orient.declination.toFixed(1)}°`;
}
$('#calib').addEventListener('input', e => { store.calib = Number(e.target.value); orient.userOffset = store.calib; save(); syncSettings(); });
$('#fov').addEventListener('input', e => { store.fovCam = Number(e.target.value); save(); syncSettings(); });
$('#autoCal').addEventListener('change', e => { store.autoCal = e.target.checked; autocal.reset(); save(); syncSettings(); });
$('#night').addEventListener('change', e => { store.night = e.target.checked; save(); syncSettings(); });
$('#resetCalib').addEventListener('click', () => { autocal.reset(); store.calib = 0; store.fovCam = DEFAULTS.fovCam; orient.userOffset = 0; save(); syncSettings(); });
$('#locForm').addEventListener('submit', e => {
  e.preventDefault();
  const lat = parseFloat($('#lat').value.replace(',', '.')), lon = parseFloat($('#lon').value.replace(',', '.'));
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) { toast('Coordenadas no válidas'); return; }
  store.manualLoc = { lat, lon }; save(); stopGeolocation();
  setLocation(lat, lon, 0, 'manual'); syncSettings(); toast('Ubicación guardada');
});
$('#useGps').addEventListener('click', () => { store.manualLoc = null; save(); syncSettings(); startGeolocation(); toast('Usando la ubicación del dispositivo'); });

// Search
function norm(s) { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
function searchIndex() {
  if (S.searchIdx && S.searchIdx.sats === S.satMeta.length) return S.searchIdx.list;
  const sky = S.sky, list = [];
  for (const b of S.bodies) list.push({ name: b.es, kind: b.kind === 'planet' ? 'Planeta' : b.kind === 'moon' ? 'Satélite natural' : 'Estrella', obj: { kind: 'body', id: b.id }, rank: 0 });
  S.satMeta.forEach((m, idx) => {
    if (m.norad !== 25544 && /^ISS[ (]/.test(m.name)) return; // modules of the same station
    if (m.group === 'stations' || m.group === 'visual') list.push({ name: m.norad === 25544 ? 'ISS, Estación Espacial Internacional' : m.name, kind: m.group === 'stations' ? 'Estación espacial' : 'Satélite', obj: { kind: 'sat', idx }, rank: m.norad === 25544 ? 0 : 2 });
  });
  sky.stars.forEach((s, i) => { const n = sky.names[String(s[4])]; if (n && (n.n || n.es)) list.push({ name: n.es || n.n, alt: n.n, kind: `Estrella, magnitud ${fmt.num(s[2], 1)}`, obj: { kind: 'star', i }, rank: 1 + s[2] / 10 }); });
  for (const c of sky.const) list.push({ name: c.es, alt: c.la, kind: 'Constelación', obj: { kind: 'const', c }, rank: 1.5 });
  for (const d of sky.dso) list.push({ name: d.n ? `${d.n} (${d.id})` : d.id, alt: d.ngc, kind: d.t, obj: { kind: 'dso', d }, rank: 2 + d.m / 20 });
  S.searchIdx = { sats: S.satMeta.length, list };
  return list;
}
function renderSearch(q) {
  const ul = $('#results'); ul.replaceChildren();
  const nq = norm(q.trim());
  let items = searchIndex();
  if (nq) items = items.filter(it => norm(it.name).includes(nq) || (it.alt && norm(it.alt).includes(nq)));
  else items = items.filter(it => it.rank < 1.2);
  if (store.aboveOnly) items = items.filter(it => { const v = vecOf(it.obj); return v && v[2] > -0.005; });
  // aircraft in range, by callsign or registration (positions change, so they are not indexed).
  // Only the first few matches ask for their route, so a short query does not fan out requests.
  const pendingRoutes = [];
  if (nq.length >= 2 && store.layers.aircraft) {
    let asked = 0;
    for (const p of planes.positions()) {
      const a = p.a, cs = a.flight || a.reg || a.hex.toUpperCase();
      if (!norm(cs).includes(nq) && !(a.reg && norm(a.reg).includes(nq))) continue;
      if (store.aboveOnly) { const v = vecOf({ kind: 'plane', a }); if (!v || v[2] <= -0.005) continue; }
      let rt = null;
      if (a.flight && asked < 6) {
        asked++;
        rt = routeIfReady(a.flight);
        if (rt === undefined) pendingRoutes.push(getRoute(a.flight));
      }
      const kind = rt && checkRoute(rt, a) ? `Avión, de ${rt.origin.city} a ${rt.destination.city}` : `Avión${a.type ? ' ' + a.type : ''}`;
      items.push({ name: cs, kind, obj: { kind: 'plane', a }, rank: 0.5 });
    }
  }
  const score = it => it.rank - (nq && norm(it.name).startsWith(nq) ? 3 : 0);
  items.sort((a, b) => score(a) - score(b)).slice(0, 40).forEach(it => {
    const v = vecOf(it.obj), alt = v ? azAltFromEnu(v).alt : null;
    const li = document.createElement('li');
    const btn = document.createElement('button');
    const n = document.createElement('span'); n.className = 'r-name'; n.textContent = it.name;
    const h = document.createElement('span'); const up = alt != null && alt >= 0;
    h.className = up ? 'r-alt' : 'r-alt below'; h.textContent = up ? `${Math.round(alt)}°` : 'Bajo el horizonte';
    const k = document.createElement('span'); k.className = 'r-kind'; k.textContent = it.kind || '';
    btn.append(n, h, k);
    btn.addEventListener('click', () => { closePanels(); select(it.obj); S.target = it.obj; lookAt(it.obj); });
    li.append(btn); ul.append(li);
  });
  if (!ul.children.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Sin resultados'; ul.append(li); }
  // flight routes arrive asynchronously: refresh once they are in, if the same search is still open
  if (pendingRoutes.length) Promise.all(pendingRoutes).then(() => setTimeout(() => {
    if ($('#panel-search').classList.contains('open') && $('#q').value === q) renderSearch(q);
  }, 0));
}
let searchTracked = false; // one event per opening of the search panel, never the query text
$('#q').addEventListener('input', e => {
  renderSearch(e.target.value);
  if (!searchTracked && e.target.value.trim()) { searchTracked = true; track('search_used'); }
});
$('#above').checked = store.aboveOnly;
$('#above').addEventListener('change', e => { store.aboveOnly = e.target.checked; save(); renderSearch($('#q').value); });

// ---------- messages ----------
let toastTimer;
function toast(msg) {
  const t = $('#banner');
  t.querySelector('span').textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 4200);
}

// ---------- modes ----------
function setMode(mode) {
  S.mode = mode;
  document.body.dataset.mode = mode;
  $('#modeBtn span').textContent = mode === 'ar' ? 'Mover' : 'Cámara';
  $('#modeBtn').setAttribute('aria-label', mode === 'ar' ? 'Cambiar a modo manual' : 'Cambiar a realidad aumentada');
  if (mode !== 'ar') { S.wantAR = false; stopCamera(); S.zoom = 1; video.style.transform = ''; }
}

async function startAR() {
  // iOS: the motion permission must be requested synchronously in the click handler, first.
  S.wantAR = true;
  const motion = orient.requestPermission().then(() => orient.start());
  const cam = startCamera();
  startGeolocation();
  // Some browsers expose requestPermission without needing it: listen anyway and let the data decide.
  let denied = false;
  try { await motion; } catch { denied = true; orient.start(); }
  setMode('ar');
  cam.catch(() => { if (S.mode === 'ar') toast('Sin cámara: verás el cielo dibujado, guiado por los sensores.'); });
  setTimeout(() => {
    if (S.mode === 'ar' && !orient.target) {
      toast(denied ? 'Sin permiso para los sensores de movimiento: arrastra para mirar el cielo.' : 'Este dispositivo no envía orientación: arrastra para mirar el cielo.');
      setMode('manual');
    }
  }, 3000);
}

$('#startAR').addEventListener('click', async () => { track('start_app', { start_mode: 'camera' }); $('#intro').hidden = true; await startAR(); });
$('#startManual').addEventListener('click', () => { track('start_app', { start_mode: 'manual' }); $('#intro').hidden = true; setMode('manual'); startGeolocation(); });
$('#modeBtn').addEventListener('click', async () => {
  if (S.mode === 'ar') { setMode('manual'); const { az, alt } = curAz(); S.yaw = az; S.pitch = clamp(alt, -20, 89); }
  else await startAR();
});

// Device without orientation sensors (desktop): make manual the obvious choice.
const touch = matchMedia('(pointer: coarse)').matches;
document.body.classList.toggle('desk', !touch);
$('#startDesk').addEventListener('click', () => $('#startManual').click());

document.addEventListener('visibilitychange', () => {
  if (document.hidden) planes.stop(); else if (store.layers.aircraft) planes.start();
});

// ---------- boot ----------
setMode('manual');
syncSettings();
loadCatalog().then(sky => {
  S.sky = sky;
  sky.col = sky.stars.map(s => bvColor(s[3]));
  document.body.classList.add('ready');
  if (store.layers.aircraft) planes.start();
  requestAnimationFrame(frame);
}).catch(e => toast(e.message));
