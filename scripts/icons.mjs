// Rasterises the PWA icons and the social preview image. Run: node scripts/icons.mjs
// og.png: real app screenshot (public/img/cielo-jupiter.webp) beside the landing's cream panel with
// the logo and the title. The text comes pre-outlined in scripts/og-title.svg (IBM Plex Sans).
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
const file = p => new URL(`../${p}`, import.meta.url).pathname;
const svg = readFileSync(file('public/favicon.svg'));
for (const s of [192, 512]) await sharp(svg, { density: 72 * s / 64 }).resize(s, s).png().toFile(file(`public/icon-${s}.png`));

const W = 1200, H = 630, PANEL = 520, INK = '#060b16', CREAM = '#f6f4eb';
const glyphs = Object.fromEntries([...readFileSync(file('scripts/og-title.svg'), 'utf8').matchAll(/<path id="(\w+)" d="([^"]+)"/g)].map(m => [m[1], m[2]]));
const panel = `<svg xmlns="http://www.w3.org/2000/svg" width="${PANEL}" height="${H}">
<rect width="${PANEL}" height="${H}" fill="${CREAM}"/>
<g fill="${INK}">
<path transform="translate(124 108)" d="${glyphs.brand}"/>
<path transform="translate(60 442)" d="${glyphs.l1}"/>
<path transform="translate(60 546)" d="${glyphs.l2}"/>
</g></svg>`;
// Crop around Júpiter and its card, keeping the dock so it reads as the app.
const shot = await sharp(file('public/img/cielo-jupiter.webp'))
  .extract({ left: 244, top: 78, width: 952, height: 882 }).resize(W - PANEL, H).toBuffer();
const logo = await sharp(svg, { density: 72 * 52 / 64 }).resize(52, 52).png().toBuffer();
await sharp({ create: { width: W, height: H, channels: 3, background: INK } })
  .composite([
    { input: Buffer.from(panel), left: 0, top: 0 },
    { input: shot, left: PANEL, top: 0 },
    { input: logo, left: 60, top: 70 },
  ])
  .png({ compressionLevel: 9, palette: true, quality: 90 }).toFile(file('public/og.png'));
console.log('ok');
