// Detail sheet content for every kind of object, plus Wikipedia summaries (es.wikipedia.org REST API).
import externalLink from 'lucide-static/icons/external-link.svg?raw';
import planeIcon from 'lucide-static/icons/plane.svg?raw';
import { getRoute, checkRoute } from './routes.js';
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

// File page of a Wikimedia image from its thumbnail URL (…/commons/thumb/a/ab/Name.jpg/320px-Name.jpg).
function imageFilePage(src) {
  const m = /\.wikimedia\.org\/wikipedia\/(commons|es)\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?]+)/.exec(src || '');
  if (!m) return null;
  return `https://${m[1] === 'commons' ? 'commons.wikimedia.org' : 'es.wikipedia.org'}/wiki/File:${m[2]}`;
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
  const title = el('h2', 'sheet-title');
  const sub = el('p', 'sheet-sub');
  head.append(title, sub);
  const facts = el('dl', 'facts');
  const extra = el('div', 'sheet-extra');
  const actions = el('div', 'sheet-actions');
  const wiki = el('div', 'wiki');
  root.append(head, facts, extra, actions, wiki);

  const add = (k, v, mono) => { if (v == null || v === '') return; const row = el('div'); row.append(el('dt', null, k), el('dd', mono ? 'mono' : null, v)); facts.append(row); };
  const pos = () => {
    const v = ctx.vec(obj);
    if (!v) return null;
    const { az, alt } = azAltFromEnu(v);
    return { az, alt };
  };
  const p = pos();
  const addPos = (none) => { if (!p) { add('Posición', none); return; } add(obj.kind === 'plane' || obj.kind === 'sat' ? 'Sobre el horizonte' : 'Altura', fmt.deg(p.alt)); add('Dirección', `${cardinal(p.az)}, ${fmt.num(p.az)}°`); };
  let wikiTitles = [];
  const { sky } = ctx;

  if (obj.kind === 'star') {
    const s = sky.stars[obj.i], n = sky.names[String(s[4])] || {};
    const c = sky.constById.get(n.c);
    const desig = n.b ? `${n.b} ${c ? c.gen : n.c}` : n.f ? `${n.f} ${c ? c.gen : n.c}` : null;
    title.textContent = n.es || n.n || desig || `HIP ${s[4]}`;
    sub.textContent = c ? `Estrella de ${c.es}` : 'Estrella';
    addPos();
    add('Nombre propio', n.es && n.n && n.es !== n.n ? n.n : null);
    add('Designación', (n.es || n.n) ? desig : null);
    add('Magnitud aparente', fmt.num(s[2], 2));
    add('Tipo espectral aprox.', spectralClass(s[3]));
    add('Temperatura aprox.', `${fmt.num(Math.round(bvTemp(s[3]) / 100) * 100)} K`);
    add('Índice de color B−V', fmt.num(s[3], 2));
    add('Ascensión recta', fmt.ra(s[0] / 15), true);
    add('Declinación', fmt.dec(s[1]), true);
    add('Catálogos', [`HIP ${s[4]}`, n.hd].filter(Boolean).join(', '));
    const circ = Math.abs(s[1]) > 90 - Math.abs(ctx.lat) && Math.sign(s[1]) === Math.sign(ctx.lat);
    if (circ) add('Visibilidad', 'Circumpolar: nunca se pone desde aquí');
    if (n.w) wikiTitles = [n.w];
  } else if (obj.kind === 'const') {
    const c = obj.c;
    title.textContent = c.es;
    sub.textContent = 'Constelación';
    add('Nombre latino', c.la);
    add('Abreviatura', c.id);
    addPos();
    const stars = sky.stars.filter(s => (sky.names[String(s[4])] || {}).c === c.id && s[2] < 3.5).slice(0, 5);
    add('Estrellas principales', stars.map(s => { const n = sky.names[String(s[4])]; return n.es || n.n || `${n.b || ''} ${c.gen}`.trim(); }).join(', ') || null);
    wikiTitles = c.w ? [c.w] : [];
  } else if (obj.kind === 'dso') {
    const d = obj.d;
    title.textContent = d.n || d.id;
    sub.textContent = d.t ? d.t[0].toUpperCase() + d.t.slice(1) : 'Cielo profundo';
    add('Catálogos', [d.n ? d.id : null, d.ngc].filter(Boolean).join(', '));
    addPos();
    add('Magnitud', d.m != null ? fmt.num(d.m, 1) : null);
    add('Tamaño aparente', d.d ? `${d.d.replace('x', ' × ')}′` : null);
    const con = constellationAt(d.ra / 15, d.de);
    add('Constelación', con ? (sky.constById.get(con) || {}).es : null);
    add('Cómo verlo', d.m < 5 ? 'A simple vista en cielos oscuros' : d.m < 8 ? 'Con prismáticos' : 'Con telescopio');
    wikiTitles = d.w ? [d.w] : [];
  } else if (obj.kind === 'body') {
    const b = ctx.bodies.find(x => x.id === obj.id) || obj;
    sub.textContent = b.kind === 'sun' ? 'Estrella del sistema solar' : b.kind === 'moon' ? 'Satélite natural' : 'Planeta';
    title.textContent = b.es;
    addPos();
    if (b.kind === 'moon') {
      const m = moonInfo(ctx.now);
      sub.textContent = `${m.name}, ${fmt.num(m.illum * 100)} % iluminada`;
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
    sub.textContent = { stations: 'Estación espacial', visual: 'Satélite brillante', starlink: 'Starlink', gnss: 'Navegación por satélite' }[m.group] || 'Satélite';
    title.textContent = isISS ? 'Estación Espacial Internacional' : m.name;
    addPos('Bajo el horizonte ahora');
    add('Número NORAD', String(m.norad), true);
    add('Designación internacional', m.intl, true);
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
    title.textContent = a.flight || a.reg || a.hex.toUpperCase();
    sub.textContent = a.desc || a.type || 'Avión';
    add('Matrícula', a.reg);
    addPos();
    if (a.flight) {
      const box = el('div', 'route');
      head.after(box);
      getRoute(a.flight).then(rt => {
        if (!root.isConnected || !rt) return;
        const chk = checkRoute(rt, a);
        if (rt.airline) { const row = el('div'); row.append(el('dt', null, 'Aerolínea'), el('dd', null, rt.airline)); facts.prepend(row); }
        if (!chk) {
          box.append(el('p', 'route-note', `La ruta registrada para ${a.flight} (de ${rt.origin.city} a ${rt.destination.city}) no encaja con su posición actual, así que no la damos por buena.`));
          return;
        }
        const end = (ap, cls) => { const d = el('div', cls); d.append(el('strong', null, ap.iata || ''), el('span', null, ap.city)); d.title = ap.name; return d; };
        const ends = el('div', 'route-ends');
        ends.append(end(rt.origin, 'route-end'), end(rt.destination, 'route-end to'));
        const bar = el('div', 'route-bar'), fill = el('span', 'route-fill');
        fill.style.width = `${(chk.progress * 100).toFixed(1)}%`;
        bar.append(fill);
        bar.insertAdjacentHTML('beforeend', planeIcon.replace(/<!--.*?-->/s, '').replace('<svg', '<svg aria-hidden="true"').replace(/ class="[^"]*"/, ' class="icon route-plane"'));
        bar.lastElementChild.style.left = `${(chk.progress * 100).toFixed(1)}%`;
        box.append(ends, bar, el('p', 'route-note', `${fmt.num(chk.flown)} km recorridos, faltan ${fmt.num(chk.remaining)} km`));
      });
    }
    add('Altitud', a.altFt != null ? `${fmt.num(a.altFt * 0.3048)} m (${fmt.num(a.altFt)} ft)` : null);
    add('Velocidad', a.gs != null ? `${fmt.num(a.gs * 1.852)} km/h` : null);
    add('Rumbo', a.track != null ? `${fmt.num(a.track)}° (${cardinal(a.track)})` : null);
    if (a.vr) add('Vario', `${a.vr > 0 ? 'Subiendo' : 'Bajando'} ${fmt.num(Math.abs(a.vr) * 0.3048)} m/min`);
    if (live) add('Distancia a ti', `${fmt.num(live.dist / 1000, 1)} km`);
    add('Operador', a.op);
    add('Código ICAO', a.hex.toUpperCase(), true);
    add('Squawk', a.squawk, true);
    if (a.emergency && a.emergency !== 'none') add('Emergencia', a.emergency);
    const link = el('a', 'btn', 'Ver ruta en adsb.lol');
    link.href = `https://globe.adsb.lol/?icao=${encodeURIComponent(a.hex)}`;
    link.target = '_blank'; link.rel = 'noopener';
    actions.append(link);
  }

  if (ctx.arMode && p && p.alt > -1) {
    const b = el('button', 'btn', 'Lo tengo en el centro: calibrar');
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
      const lic = el('p', 'license', 'Texto: Wikipedia, CC BY-SA 4.0');
      const file = imageFilePage(j.thumbnail?.source);
      if (file) {
        // the picture keeps its own licence: link its file page, where author and licence are listed
        const f = el('a', '', 'autor y licencia'); f.href = file; f.target = '_blank'; f.rel = 'noopener';
        lic.append('. Imagen: ', f);
      }
      wiki.append(a, lic);
    });
  }
}
