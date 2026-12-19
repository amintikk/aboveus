import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import './site.css';

// Coordenadas ilustrativas en el espacio del SVG, independientes del mapa de la app.
const patterns = [
  ['Orión', 'Ori', 'M160 121 227 91 308 134 268 231 345 350 150 377 213 211Z M213 211 240 221 268 231 M160 121 120 65 139 18 M120 65 99 24 M308 134 374 148 401 115 M393 65 401 115 396 170 376 207',
    [[160,121,'Betelgeuse',-14,-19],[345,350,'Rigel',16,6],[308,134,'Bellatrix',12,-16],[150,377,'Saiph',-16,6]]],
  ['Osa Mayor', 'UMa','M56 126 130 106 192 147 241 212 407 180 385 293 264 305 241 212',
    [[56,126,'Alkaid',12,-18],[130,106,'Mizar',12,-17],[407,180,'Dubhe',12,-15],[385,293,'Merak',14,8]]],
  ['Casiopea', 'Cas','M57 128 127 290 248 163 339 236 432 85',
    [[57,128,'Segin',12,-18],[127,290,'Ruchbah',12,25],[339,236,'Schedar',13,22],[432,85,'Caph',-10,-18]]]
];

const sky = document.querySelector('#sky');
let current = 0;
function draw() {
  const [name, abbr, path, labels] = patterns[current];
  document.querySelector('#name').textContent = name;
  document.querySelector('#abbr').textContent = abbr;
  const points = new Set(path.match(/\d+ \d+/g));
  sky.innerHTML = '<path d="'+path+'" fill="none" stroke="#ffe2ad" stroke-width="1.3"/>';
  for (const point of points) {
    const [x,y] = point.split(' ').map(Number);
    const label = labels.find(([a,b]) => a === x && b === y);
    const r = label ? 4.7 : 3;
    sky.innerHTML += `<g transform="translate(${x} ${y})"><circle class="light" r="${r*2}"/><circle fill="#fffbed" r="${r}"/></g>`;
  }
  for (const [x,y,text,dx,dy] of labels) {
    sky.innerHTML += `<text x="${x+dx}" y="${y+dy}" text-anchor="${dx<0?'end':'start'}">${text}</text>`;
  }
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches && sky.animate)
    sky.animate([{opacity:0},{opacity:1}], {duration:450});
}
document.querySelectorAll('.selector button').forEach((button,i) => {
  button.addEventListener('click', () => {
    current = (current + (i ? 1 : -1) + patterns.length) % patterns.length;
    draw();
  });
});
draw();
