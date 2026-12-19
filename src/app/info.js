// Detail sheet content for every kind of object, plus Wikipedia summaries (es.wikipedia.org REST API).
import externalLink from 'lucide-static/icons/external-link.svg?raw';
import { riseSet, moonInfo, constellationAt, bvTemp, spectralClass, azAltFromEnu, sunAltitude } from './astro.js';

const wikiCache = new Map();
const AU = 149597870.7;

export const fmt = {
  time: d => d ? d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : '—',
  day: d => d ? d.toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—',
  num: (n, d = 0) => n == null || Number.isNaN(n) ? '—' : n.toLocaleString('es-ES', { maximumFractionDigits: d, minimumFractionDigits: d }),
  km: km => km >= 1e6 ? `${fmt.num(km / 1e6, 2)} millones de km` : `${fmt.num(km)} km`,
  deg: d => `${fmt.num(d, 1)}°`,
  ra: h => { const hh = Math.floor(h), m = (h - hh) * 60; return `${hh}h ${fmt.num(m, 1)}m`; },
  dec: d => `${d < 0 ? '−' : '+'}${fmt.num(Math.abs(d), 2)}°`,
};

export function cardinal(az) {
  return ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'][Math.round(az / 22.5) % 16];
}

async function wikiSummary(titles) {
  for (const t of titles.filter(Boolean)) {
    if (wikiCache.has(t)) { const c = wikiCache.get(t); if (c) return c; continue; }
    try {
      const r = await fetch(`https://es.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t.replace(/ /g, '_'))}`);
      if (!r.ok) { wikiCache.set(t, null); continue; }
      const j = await r.json();
      if (j.type === 'disambiguation' || !j.extract) { wikiCache.set(t, null); continue; }
      wikiCache.set(t, j);
      return j;
    } catch { return null; }
  }
  return null;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// Builds the sheet; `ctx` = {sky, lat, lon, h, now, vec(obj) -> ENU or null, onTrack, onCalibrate, arMode}
export function renderInfo(root, obj, ctx) {
  root.replaceChildren();
  const head = el('div', 'sheet-head');
  const kicker = el('p', 'sheet-kicker');
  const title = el('h2', 'sheet-title');
  const sub = el('p', 'sheet-sub');
  head.append(kicker, title, sub);
  const facts = el('dl', 'facts');
  const extra = el('div', 'sheet-extra');
  const actions = el('div', 'sheet-actions');
  const wiki = el('div', 'wiki');
  root.append(head, facts, extra, actions, wiki);

  const add = (k, v) => { if (v == null || v === '') return; facts.append(el('dt', null, k), el('dd', null, v)); };
  const pos = () => {
    const v = ctx.vec(obj);
    if (!v) return null;
    const { az, alt } = azAltFromEnu(v);
    return { az, alt };
  };
  const p = pos();
  const posText = p ? `${fmt.deg(p.alt)} de altura · ${cardinal(p.az)} (${fmt.num(p.az)}°)` : null;
  let wikiTitles = [];
  const { sky } = ctx;

  if (obj.kind === 'star') {
    const s = sky.stars[obj.i], n = sky.names[String(s[4])] || {};
    const c = sky.constById.get(n.c);
    const desig = n.b ? `${n.b} ${c ? c.gen : n.c}` : n.f ? `${n.f} ${c ? c.gen : n.c}` : null;
    kicker.textContent = 'Estrella';
    title.textContent = n.es || n.n || desig || `HIP ${s[4]}`;
    sub.textContent = [n.es && n.n && n.es !== n.n ? n.n : null, (n.es || n.n) ? desig : null].filter(Boolean).join(' · ');
    add('Posición', posText);
    add('Constelación', c ? c.es : null);
    add('Magnitud aparente', `${fmt.num(s[2], 2)}${s[2] < 1 ? ' · de las más brillantes' : ''}`);
    add('Tipo espectral aprox.', `${spectralClass(s[3])} · ${fmt.num(Math.round(bvTemp(s[3]) / 100) * 100)} K`);
    add('Índice de color B−V', fmt.num(s[3], 2));
    add('Ascensión recta / Dec. (J2000)', `${fmt.ra(s[0] / 15)} · ${fmt.dec(s[1])}`);
    add('Catálogos', [`HIP ${s[4]}`, n.hd].filter(Boolean).join(' · '));
    const circ = Math.abs(s[1]) > 90 - Math.abs(ctx.lat) && Math.sign(s[1]) === Math.sign(ctx.lat);
    if (circ) add('Visibilidad', 'Circumpolar: nunca se pone desde aquí');
    if (n.es || n.n) wikiTitles = [n.es || n.n, `${n.es || n.n} (estrella)`, n.n];
  } else if (obj.kind === 'const') {
    const c = obj.c;
    kicker.textContent = 'Constelación';
    title.textContent = c.es;
    sub.textContent = c.la !== c.es ? `${c.la} · ${c.id}` : c.id;
    add('Posición del centro', posText);
    const stars = sky.stars.filter(s => (sky.names[String(s[4])] || {}).c === c.id && s[2] < 3.5).slice(0, 5);
    add('Estrellas principales', stars.map(s => { const n = sky.names[String(s[4])]; return n.es || n.n || `${n.b || ''} ${c.gen}`.trim(); }).join(', ') || null);
    wikiTitles = [`${c.es} (constelación)`, `${c.la} (constelación)`, c.es];
  } else if (obj.kind === 'dso') {
    const d = obj.d;
    kicker.textContent = 'Cielo profundo';
    title.textContent = d.n || d.id;
    sub.textContent = [d.n ? d.id : null, d.ngc].filter(Boolean).join(' · ');
    add('Tipo', d.t ? d.t[0].toUpperCase() + d.t.slice(1) : null);
    add('Posición', posText);
    add('Magnitud', d.m != null ? fmt.num(d.m, 1) : null);
    add('Tamaño aparente', d.d ? `${d.d.replace('x', ' × ')}′` : null);
    const con = constellationAt(d.ra / 15, d.de);
    add('Constelación', con ? (sky.constById.get(con) || {}).es : null);
    add('Cómo verlo', d.m < 5 ? 'A simple vista en cielos oscuros' : d.m < 8 ? 'Con prismáticos' : 'Con telescopio');
    wikiTitles = [d.n, d.en, `Messier ${d.id.slice(1)}`, d.ngc];
  } else if (obj.kind === 'body') {
    const b = ctx.bodies.find(x => x.id === obj.id) || obj;
    kicker.textContent = b.kind === 'sun' ? 'Estrella · Sistema solar' : b.kind === 'moon' ? 'Satélite natural' : 'Planeta';
    title.textContent = b.es;
    add('Posición', posText);
    if (b.kind === 'moon') {
      const m = moonInfo(ctx.now);
      sub.textContent = `${m.name} · ${fmt.num(m.illum * 100)} % iluminada`;
      add('Edad lunar', `${fmt.num(m.age, 1)} días`);
      add('Distancia', fmt.km(b.dist * AU));
      add('Próxima luna llena', fmt.day(m.nextFull));
      add('Próxima luna nueva', fmt.day(m.nextNew));
    } else {
      add('Distancia', `${fmt.km(b.dist * AU)} (${fmt.num(b.dist, 3)} UA)`);
      if (b.kind === 'planet') {
        add('Magnitud aparente', fmt.num(b.mag, 1));
        add('Fase iluminada', `${fmt.num(b.phase * 100)} %`);
        add('La luz tarda', `${fmt.num(b.dist * AU / 299792.458 / 60, 1)} min en llegar`);
      }
    }
    const con = constellationAt(b.ra, b.dec);
    if (b.kind !== 'sun') add('Constelación', con ? (sky.constById.get(con) || {}).es : null);
    const rs = riseSet(b.id, ctx.now, ctx.lat, ctx.lon, ctx.h);
    add('Salida', fmt.time(rs.nextRise));
    add('Puesta', fmt.time(rs.nextSet));
    if (b.kind === 'sun') extra.append(el('p', 'warn', 'Nunca mires al Sol directamente ni con prismáticos o telescopio sin filtro solar homologado.'));
    wikiTitles = [b.wiki];
  } else if (obj.kind === 'sat') {
    const m = ctx.satMeta[obj.idx];
    const live = ctx.satLive(obj.idx);
    const isISS = m.norad === 25544;
    kicker.textContent = { stations: 'Estación espacial', visual: 'Satélite brillante', starlink: 'Starlink', gnss: 'Navegación por satélite' }[m.group] || 'Satélite';
    title.textContent = isISS ? 'Estación Espacial Internacional' : m.name;
    sub.textContent = isISS ? `ISS (ZARYA) · NORAD ${m.norad}` : `NORAD ${m.norad} · ${m.intl}`;
    add('Posición', posText || 'Bajo el horizonte ahora');
    if (live) {
      add('Altitud orbital', `${fmt.num(live.height)} km`);
      add('Distancia a ti', `${fmt.num(live.range)} km`);
      add('Velocidad', `${fmt.num(live.speed * 3600)} km/h (${fmt.num(live.speed, 2)} km/s)`);
      const sunAlt = sunAltitude(ctx.now, ctx.lat, ctx.lon);
      add('Iluminación', live.lit ? (sunAlt < -6 ? 'Iluminado por el Sol: puede verse a simple vista si es brillante' : 'Iluminado, pero el cielo está demasiado claro') : 'En la sombra de la Tierra: no visible');
    }
    add('Inclinación', fmt.deg(m.incl));
    add('Periodo orbital', `${fmt.num(m.period, 1)} min`);
    const passes = el('div', 'passes');
    passes.append(el('h3', null, 'Próximos pasos por encima de 10°'), el('p', 'muted', 'Calculando los próximos pasos'));
    extra.append(passes);
    ctx.onTrack(obj.idx, (list) => {
      passes.replaceChildren(el('h3', null, 'Próximos pasos por encima de 10°'));
      if (!list.length) { passes.append(el('p', 'muted', 'Ninguno en las próximas 36 horas.')); return; }
      const ul = el('ul');
      for (const ps of list) {
        const dark = sunAltitude(new Date(ps.maxT), ctx.lat, ctx.lon) < -6;
        ul.append(el('li', null, `${fmt.day(new Date(ps.start))} a ${fmt.time(new Date(ps.end))}, máx. ${fmt.num(ps.max)}°${ps.lit && dark ? ', visible' : ''}`));
      }
      passes.append(ul);
    });
    const nm = m.name.toUpperCase();
    wikiTitles = isISS ? ['Estación Espacial Internacional'] : nm.includes('TIANHE') || nm.startsWith('CSS') ? ['Estación espacial Tiangong']
      : nm.startsWith('STARLINK') ? ['Starlink'] : nm.startsWith('GPS') || nm.startsWith('NAVSTAR') ? ['Sistema de posicionamiento global']
      : nm.startsWith('GALILEO') || nm.startsWith('GSAT0') ? ['Sistema de navegación Galileo', 'Galileo (navegación por satélite)']
      : nm.startsWith('COSMOS') && m.group === 'gnss' ? ['GLONASS'] : nm.startsWith('BEIDOU') ? ['BeiDou'] : nm.startsWith('HST') ? ['Telescopio espacial Hubble'] : [];
  } else if (obj.kind === 'plane') {
    const a = obj.a, live = ctx.planeLive(a.hex);
    kicker.textContent = 'Avión';
    title.textContent = a.flight || a.reg || a.hex.toUpperCase();
    sub.textContent = [a.desc || a.type, a.reg].filter(Boolean).join(' · ');
    add('Posición', posText);
    add('Altitud', a.altFt != null ? `${fmt.num(a.altFt * 0.3048)} m (${fmt.num(a.altFt)} ft)` : null);
    add('Velocidad', a.gs != null ? `${fmt.num(a.gs * 1.852)} km/h` : null);
    add('Rumbo', a.track != null ? `${fmt.num(a.track)}° (${cardinal(a.track)})` : null);
    if (a.vr) add('Vario', `${a.vr > 0 ? 'Subiendo' : 'Bajando'} ${fmt.num(Math.abs(a.vr) * 0.3048)} m/min`);
    if (live) add('Distancia a ti', `${fmt.num(live.dist / 1000, 1)} km`);
    add('Operador', a.op);
    add('Código ICAO', a.hex.toUpperCase());
    add('Squawk', a.squawk && a.emergency && a.emergency !== 'none' ? `${a.squawk} · emergencia: ${a.emergency}` : a.squawk);
    const link = el('a', 'btn ghost', 'Ver ruta en adsb.lol');
    link.href = `https://globe.adsb.lol/?icao=${encodeURIComponent(a.hex)}`;
    link.target = '_blank'; link.rel = 'noopener';
    actions.append(link);
  }

  if (ctx.arMode && p && p.alt > -1) {
    const b = el('button', 'btn ghost', 'Calibrar: lo tengo en el centro');
    b.title = 'Si apuntas al objeto real y lo centras en la retícula, AboveUs corrige la brújula';
    b.addEventListener('click', () => ctx.onCalibrate(obj));
    actions.append(b);
  }

  if (wikiTitles.length) {
    wiki.append(el('p', 'muted', 'Buscando en Wikipedia'));
    wikiSummary(wikiTitles).then(j => {
      if (!root.isConnected) return;
      wiki.replaceChildren();
      if (!j) return;
      if (j.thumbnail?.source) {
        const img = el('img', 'wiki-img'); img.src = j.thumbnail.source; img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
        wiki.append(img);
      }
      wiki.append(el('p', 'wiki-text', j.extract));
      const a = el('a', 'wiki-link', 'Seguir leyendo en Wikipedia');
      a.insertAdjacentHTML('beforeend', externalLink.replace(/<!--.*?-->/s, '').replace('<svg', '<svg aria-hidden="true"').replace(/ class="[^"]*"/, ' class="icon"'));
      a.href = j.content_urls?.mobile?.page || j.content_urls?.desktop?.page || '#';
      a.target = '_blank'; a.rel = 'noopener';
      wiki.append(a, el('p', 'license', 'Texto: Wikipedia, CC BY-SA 4.0'));
    });
  }
}
