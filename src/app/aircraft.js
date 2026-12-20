// Live aircraft from adsb.lol (ODbL), proxied and cached a few seconds by our server (/api/aircraft).
const D2R = Math.PI / 180;
const A_WGS = 6378137, E2 = 6.69437999014e-3;

function ecef(latDeg, lonDeg, h) {
  const φ = latDeg * D2R, λ = lonDeg * D2R, s = Math.sin(φ);
  const N = A_WGS / Math.sqrt(1 - E2 * s * s);
  return [(N + h) * Math.cos(φ) * Math.cos(λ), (N + h) * Math.cos(φ) * Math.sin(λ), (N * (1 - E2) + h) * s];
}

export class AircraftFeed {
  constructor() {
    this.list = [];
    this.fetchedAt = 0;
    this.timer = null;
    this.error = null;
    this.enabled = true;
    this.obs = null;
  }

  setObserver(lat, lon, h = 0) {
    const φ = lat * D2R, λ = lon * D2R;
    const sφ = Math.sin(φ), cφ = Math.cos(φ), sλ = Math.sin(λ), cλ = Math.cos(λ);
    const moved = !this.obs || Math.abs(this.obs.lat - lat) > 0.05 || Math.abs(this.obs.lon - lon) > 0.05;
    this.obs = { lat, lon, h, ecf: ecef(lat, lon, h), E: [-sλ, cλ, 0], N: [-sφ * cλ, -sφ * sλ, cφ], U: [cφ * cλ, cφ * sλ, sφ] };
    if (moved && this.enabled) this.refresh();
  }

  start() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.refresh(), 8000);
    this.refresh();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  async refresh() {
    if (!this.obs || !this.enabled || document.hidden) return;
    // Rounded to 0.1° (~10 km): enough for a 250 km radius and better for privacy and caching.
    const lat = this.obs.lat.toFixed(1), lon = this.obs.lon.toFixed(1);
    try {
      const r = await fetch(`/api/aircraft/${lat}/${lon}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const now = Date.now();
      // Positions are as of the feed's own clock (our proxy may serve a copy a few seconds old):
      // extrapolate from there, not from the moment the response arrived.
      let base = typeof j.now === 'number' ? (j.now < 1e12 ? j.now * 1000 : j.now) : now;
      if (!(base <= now + 2000 && base > now - 60000)) base = now; // clock skew or nonsense: fall back
      this.list = (j.ac || j.aircraft || []).filter(a => typeof a.lat === 'number' && typeof a.lon === 'number' && a.alt_baro !== 'ground')
        .map(a => ({
          hex: a.hex, flight: (a.flight || '').trim(), reg: a.r, type: a.t, desc: a.desc, op: a.ownOp,
          lat: a.lat, lon: a.lon, altFt: typeof a.alt_geom === 'number' ? a.alt_geom : a.alt_baro,
          gs: a.gs, track: a.track, vr: a.geom_rate ?? a.baro_rate, squawk: a.squawk, emergency: a.emergency,
          cat: a.category, t: base - (a.seen_pos ?? a.seen ?? 0) * 1000,
        }));
      this.fetchedAt = now;
      this.error = null;
    } catch (e) { this.error = e.message; }
  }

  // Positions extrapolated to `now`, as ENU unit vectors plus distance.
  positions(now = Date.now()) {
    if (!this.obs || !this.enabled) return [];
    const out = [];
    for (const a of this.list) {
      let lat = a.lat, lon = a.lon;
      const dt = Math.min(30, (now - a.t) / 1000);
      if (a.gs && a.track != null && dt > 0) {
        const d = a.gs * 0.514444 * dt; // metres
        lat += (d * Math.cos(a.track * D2R)) / 111320;
        lon += (d * Math.sin(a.track * D2R)) / (111320 * Math.cos(lat * D2R));
      }
      const hM = (a.altFt || 0) * 0.3048 + (a.vr ? (a.vr * 0.3048 / 60) * dt : 0);
      const p = ecef(lat, lon, hM), o = this.obs;
      const dx = p[0] - o.ecf[0], dy = p[1] - o.ecf[1], dz = p[2] - o.ecf[2];
      const e = dx * o.E[0] + dy * o.E[1] + dz * o.E[2];
      const n = dx * o.N[0] + dy * o.N[1] + dz * o.N[2];
      const u = dx * o.U[0] + dy * o.U[1] + dz * o.U[2];
      const r = Math.hypot(e, n, u);
      if (u / r < -0.02 || r > 300e3) continue;
      out.push({ a, v: [e / r, n / r, u / r], dist: r, hM, ground: Math.hypot(e, n) });
    }
    return out;
  }
}
