import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import './site.css';
import './landing.css';
import { initConsent, track } from './consent.js';

initConsent();
// Which call to action opens the app (header copy or footer); nothing is sent without consent.
document.querySelectorAll('a[href="/app/"]').forEach(a => {
  a.addEventListener('click', () => track('open_app', { link_position: a.closest('footer') ? 'footer' : 'intro' }));
});

const shots = document.querySelectorAll('.shots img');
const captions = document.querySelectorAll('figcaption p');
let active = 0;

function show(index) {
  active = (index + shots.length) % shots.length;
  shots.forEach((img, i) => { img.hidden = i !== active; });
  captions.forEach((p, i) => { p.hidden = i !== active; });
}

document.querySelectorAll('figcaption button').forEach((button, i) => {
  button.addEventListener('click', () => show(active + (i ? 1 : -1)));
});
