// Consent for Google Analytics 4 (LSSI art. 22.2). Nothing from Google loads and no cookie is set
// until the visitor accepts. The decision is kept in localStorage with its date and the policy
// version, so it is asked again when the policy changes or after 12 months. Every tab re-reads it
// (storage, pageshow, visibilitychange and before each event), so withdrawing in one tab stops all.
// Google Consent Mode v2: everything denied by default; accepting grants only analytics_storage.
// Analytics only exists on the official host: copies on other hosts (localhost, self-hosting) get none.
import './consent.css';

const GA_ID = 'G-6NXF4P0XMW';
const HOST = 'aboveus.aminox.dev';
const ENABLED = location.hostname === HOST;
const KEY = 'aboveus-consent';
// Policy version (documented in /cookies/). Raise it when the cookie policy changes: everyone is asked again.
const VERSION = 1;
const MAX_AGE = 365 * 24 * 3600 * 1000;
// Our own cookies: aboveus_ga and aboveus_ga_<id>, on aboveus.aminox.dev only, never on .aminox.dev.
const PREFIX = 'aboveus';
const COOKIE_NAMES = [`${PREFIX}_ga`, `${PREFIX}_ga_${GA_ID.slice(2)}`];
// Only origin and path reach Google: no query string, no hash.
const PAGE = location.origin + location.pathname;
let referrer;
try { referrer = document.referrer ? new URL(document.referrer).origin : undefined; } catch { referrer = undefined; }
const PAGE_FIELDS = { page_location: PAGE, ...(referrer && { page_referrer: referrer }) };
// gtag.js only honours the cookie fields through 'set' (in 'config' they were ignored when tested), so both carry them.
const COOKIE_FIELDS = { cookie_domain: HOST, cookie_prefix: PREFIX, cookie_expires: 365 * 24 * 3600, cookie_flags: 'SameSite=Lax;Secure' };
const CONFIG = { allow_google_signals: false, allow_ad_personalization_signals: false, ...COOKIE_FIELDS, ...PAGE_FIELDS };

let loaded = false;
let granted = false;
let banner = null;
// Set when a decision could not be saved: analytics stays off until the page is closed.
let blocked = false;

/** Stored decision: true (accepted), false (rejected) or null (not asked, expired, outdated or invalid). */
function read() {
  if (blocked) return false;
  try {
    const r = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!r || r.v !== VERSION || typeof r.analytics !== 'boolean') return null;
    const age = Date.now() - r.ts;
    if (!Number.isFinite(r.ts) || age < 0 || age >= MAX_AGE) return null;
    return r.analytics;
  } catch {
    return null;
  }
}

function store(analytics) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, analytics, ts: Date.now() }));
    return true;
  } catch {
    try { localStorage.removeItem(KEY); } catch { /* nothing else to do */ }
    return false;
  }
}

function gtag() {
  // gtag.js expects the arguments object itself, not an array.
  // eslint-disable-next-line prefer-rest-params
  window.dataLayer.push(arguments);
}

function enable() {
  if (!ENABLED || blocked) return;
  granted = true;
  window[`ga-disable-${GA_ID}`] = false;
  if (loaded) {
    gtag('consent', 'update', { analytics_storage: 'granted' });
    gtag('config', GA_ID, CONFIG);
    return;
  }
  loaded = true;
  window.dataLayer = window.dataLayer || [];
  window.gtag = gtag;
  gtag('consent', 'default', {
    ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied',
  });
  gtag('set', 'ads_data_redaction', true);
  gtag('set', { ...COOKIE_FIELDS, ...PAGE_FIELDS });
  gtag('consent', 'update', { analytics_storage: 'granted' });
  gtag('js', new Date());
  gtag('config', GA_ID, CONFIG);
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;
  document.head.append(s);
}

function disable() {
  granted = false;
  if (loaded) {
    window[`ga-disable-${GA_ID}`] = true;
    gtag('consent', 'update', { analytics_storage: 'denied' });
  }
  clearOwnCookies();
}

// Deletes only our own cookies, never the _ga cookies of other sites under aminox.dev.
function clearOwnCookies() {
  try {
    for (const c of document.cookie.split(';')) {
      const name = c.split('=')[0].trim();
      if (!COOKIE_NAMES.includes(name)) continue;
      for (const d of ['', HOST, `.${HOST}`]) document.cookie = `${name}=; Max-Age=0; path=/${d ? `; domain=${d}` : ''}`;
    }
  } catch {
    /* cookies blocked: there is nothing to delete */
  }
}

/** Bring this tab in line with the stored decision (it may have changed in another tab). */
function sync() {
  if (!ENABLED) return;
  const c = read();
  if (c === true) { if (!granted) enable(); }
  else if (granted || loaded) disable();
  if (banner && c !== null && !banner.dataset.pending) hide();
}

/** Send a GA4 event. Does nothing without a valid stored consent. Never pass location, coordinates or free text. */
export function track(name, params = {}) {
  if (!ENABLED) return;
  if (read() !== true) { if (granted) disable(); return; }
  if (!granted) enable();
  gtag('event', name, params);
}

function decide(el, analytics) {
  const saved = store(analytics);
  if (saved && analytics) { enable(); hide(); return; }
  disable();
  if (saved) { hide(); return; }
  // Not saved: never act on an older acceptance; tell the user and keep measuring off for this visit.
  blocked = true;
  el.dataset.pending = '1';
  el.querySelector('.consent-actions').remove();
  const p = document.createElement('p');
  p.className = 'consent-now';
  p.setAttribute('role', 'status');
  p.textContent = 'No hemos podido guardar tu elección en este navegador. No mediremos nada durante esta visita.';
  el.append(p);
  setTimeout(hide, 6000);
}

function hide() {
  const el = banner;
  if (!el) return;
  banner = null;
  el.classList.remove('show');
  setTimeout(() => el.remove(), 250);
}

/** Show the consent banner, also to change a previous decision. */
export function openConsent() {
  if (!ENABLED || banner) return;
  const el = document.createElement('section');
  el.className = 'consent';
  el.setAttribute('role', 'region');
  el.setAttribute('aria-labelledby', 'consent-t');
  const cur = read();
  const now = cur === null ? '' : `<p class="consent-now">Ahora mismo la medición está ${cur ? 'activada' : 'desactivada'}.</p>`;
  el.innerHTML = `<h2 id="consent-t">¿Nos dejas medir las visitas?</h2>
<p>Con tu permiso usaremos Google Analytics, que guarda cookies de Google en tu navegador, para saber cuántas personas usan AboveUs y qué partes. No le enviamos tu ubicación ni la imagen de la cámara. Si lo rechazas, no se instala ninguna cookie. <a href="/cookies/">Política de cookies</a></p>${now}
<div class="consent-actions"><button type="button" data-consent="no">Rechazar</button><button type="button" data-consent="yes">Aceptar</button></div>`;
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-consent]');
    if (b) decide(el, b.dataset.consent === 'yes');
  });
  document.body.append(el);
  banner = el;
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));
}

/**
 * Apply the stored decision or ask for one. `after`: an element covering the page (the app intro);
 * the banner waits until it gets the `hidden` attribute.
 */
export function initConsent({ after } = {}) {
  if (!ENABLED) {
    // No analytics here, so there is nothing to choose: hide the "Preferencias de cookies" controls.
    for (const b of document.querySelectorAll('[data-consent-open]')) b.hidden = true;
    return;
  }
  const c = read();
  if (c === true) enable();
  else clearOwnCookies();
  document.addEventListener('click', e => {
    if (e.target.closest('[data-consent-open]')) openConsent();
  });
  addEventListener('storage', e => { if (e.key === KEY || e.key === null) sync(); });
  addEventListener('pageshow', sync);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  if (c !== null) return;
  const ask = () => setTimeout(() => { if (read() === null) openConsent(); }, 600);
  if (after && !after.hidden) {
    const mo = new MutationObserver(() => { if (after.hidden) { mo.disconnect(); ask(); } });
    mo.observe(after, { attributes: true, attributeFilter: ['hidden'] });
  } else ask();
}
