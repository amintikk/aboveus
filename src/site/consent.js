// Consent for Google Analytics 4 (LSSI art. 22.2). Nothing from Google loads and no cookie is set
// until the visitor accepts. The decision is kept in localStorage with its date and the policy
// version, so it is asked again when the policy changes or after 12 months.
// Google Consent Mode v2: everything denied by default; accepting grants only analytics_storage.
import './consent.css';

const GA_ID = 'G-6NXF4P0XMW';
const KEY = 'aboveus-consent';
// Raise when the cookie policy changes in a way that needs a new decision.
const VERSION = 1;
const MAX_AGE = 365 * 24 * 3600 * 1000;
// No Google signals or ad personalisation; _ga cookies last one year (as stated in /cookies/).
const CONFIG = { allow_google_signals: false, allow_ad_personalization_signals: false, cookie_expires: 365 * 24 * 3600 };

let loaded = false;
let granted = false;
let banner = null;

/** Stored decision: true (accepted), false (rejected) or null (not asked, expired or outdated). */
function read() {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!r || r.v !== VERSION || typeof r.analytics !== 'boolean') return null;
    if (!(Date.now() - r.ts < MAX_AGE)) return null;
    return r.analytics;
  } catch {
    return null;
  }
}

function store(analytics) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, analytics, ts: Date.now() }));
  } catch {
    /* storage blocked: the banner will ask again on the next visit */
  }
}

function gtag() {
  // gtag.js expects the arguments object itself, not an array.
  // eslint-disable-next-line prefer-rest-params
  window.dataLayer.push(arguments);
}

function enable() {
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
  clearGaCookies();
}

// _ga and _ga_<container> may live on the host or on any parent domain (aboveus.aminox.dev, .aminox.dev).
function clearGaCookies() {
  const parts = location.hostname.split('.');
  const domains = [''];
  for (let i = 0; i < parts.length - 1; i++) {
    const d = parts.slice(i).join('.');
    domains.push(d, `.${d}`);
  }
  for (const c of document.cookie.split(';')) {
    const name = c.split('=')[0].trim();
    if (!name.startsWith('_ga')) continue;
    for (const d of domains) document.cookie = `${name}=; Max-Age=0; path=/${d ? `; domain=${d}` : ''}`;
  }
}

/** Send a GA4 event. Does nothing without consent. Never pass location, coordinates or free text. */
export function track(name, params = {}) {
  if (granted && loaded) gtag('event', name, params);
}

function decide(analytics) {
  store(analytics);
  if (analytics) enable();
  else disable();
  hide();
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
  if (banner) return;
  const el = document.createElement('section');
  el.className = 'consent';
  el.setAttribute('role', 'region');
  el.setAttribute('aria-labelledby', 'consent-t');
  const cur = read();
  const now = cur === null ? '' : `<p class="consent-now">Ahora mismo la medición está ${cur ? 'activada' : 'desactivada'}.</p>`;
  el.innerHTML = `<h2 id="consent-t">¿Nos dejas medir las visitas?</h2>
<p>Con tu permiso, Google Analytics nos dirá cuántas personas usan AboveUs y qué partes. No le enviamos tu ubicación ni la imagen de la cámara. Si lo rechazas, no se instala ninguna cookie. <a href="/cookies/">Política de cookies</a></p>${now}
<div class="consent-actions"><button type="button" data-consent="no">Rechazar</button><button type="button" data-consent="yes">Aceptar</button></div>`;
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-consent]');
    if (b) decide(b.dataset.consent === 'yes');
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
  const c = read();
  if (c === true) enable();
  document.addEventListener('click', e => {
    if (e.target.closest('[data-consent-open]')) openConsent();
  });
  if (c !== null) return;
  const ask = () => setTimeout(() => { if (read() === null) openConsent(); }, 600);
  if (after && !after.hidden) {
    const mo = new MutationObserver(() => { if (after.hidden) { mo.disconnect(); ask(); } });
    mo.observe(after, { attributes: true, attributeFilter: ['hidden'] });
  } else ask();
}
