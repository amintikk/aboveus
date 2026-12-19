// Rasterises the PWA icons and the social preview image. Run: node scripts/icons.mjs
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
const svg = readFileSync(new URL('../public/favicon.svg', import.meta.url));
for (const s of [192, 512]) await sharp(svg, { density: 72 * s / 64 }).resize(s, s).png().toFile(new URL(`../public/icon-${s}.png`, import.meta.url).pathname);
const stars = Array.from({ length: 160 }, (_, i) => {
  const x = (i * 7919) % 1200, y = (i * 104729) % 630, r = ((i * 31) % 10) / 10 + 0.4;
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="#dfe6ff" opacity="${0.3 + (i % 7) / 10}"/>`;
}).join('');
const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
<defs><radialGradient id="g" cx=".8" cy="0" r="1"><stop offset="0" stop-color="#1b2a66"/><stop offset=".7" stop-color="#03050d"/></radialGradient></defs>
<rect width="1200" height="630" fill="url(#g)"/>${stars}
<g stroke="#8fb2ff" stroke-opacity=".5" stroke-width="2" fill="none"><path d="M820 200 L880 320 L910 325 L940 330 L1000 210 M880 320 L850 450 M940 330 L990 440 M820 200 L905 170 L1000 210"/></g>
<circle cx="820" cy="200" r="7" fill="#ffc690"/><circle cx="1000" cy="210" r="5" fill="#fff"/><circle cx="990" cy="440" r="7" fill="#cfe0ff"/>
<circle cx="880" cy="320" r="4" fill="#fff"/><circle cx="910" cy="325" r="4" fill="#fff"/><circle cx="940" cy="330" r="4" fill="#fff"/><circle cx="850" cy="450" r="4.5" fill="#fff"/>
<path d="M90 120c2 18 9 27 26 29-17 2-24 11-26 29-2-18-9-27-26-29 17-2 24-11 26-29Z" fill="#ffd38a"/>
<text x="130" y="160" font-family="Georgia, serif" font-size="44" fill="#eef1fb">AboveUs</text>
<text x="80" y="330" font-family="Georgia, serif" font-size="78" fill="#eef1fb">Todo lo que hay</text>
<text x="80" y="420" font-family="Georgia, serif" font-size="78" font-style="italic" fill="#ffd38a">sobre ti.</text>
<text x="80" y="510" font-family="sans-serif" font-size="28" fill="#9aa3bd">Estrellas, planetas, ISS, Starlink y aviones en realidad aumentada</text>
</svg>`;
await sharp(Buffer.from(og)).png().toFile(new URL('../public/og.png', import.meta.url).pathname);
console.log('ok');
