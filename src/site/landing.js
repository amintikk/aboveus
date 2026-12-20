import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import './site.css';
import './landing.css';

const markers = document.querySelectorAll('.scene > button');
const descriptions = document.querySelectorAll('figcaption p');
let active = 0;

function select(index) {
  active = (index + markers.length) % markers.length;
  markers.forEach((marker, i) => {
    marker.setAttribute('aria-pressed', String(i === active));
    descriptions[i].hidden = i !== active;
  });
}

markers.forEach((marker, i) => marker.addEventListener('click', () => select(i)));
document.querySelectorAll('figcaption button').forEach((button, i) => {
  button.addEventListener('click', () => select(active + (i ? 1 : -1)));
});
