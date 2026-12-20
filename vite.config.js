import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

// Inlines Lucide icons (ISC) at build time: <i data-icon="name" class="..."></i> -> <svg ...>.
function lucideIcons() {
  const cache = new Map();
  const svg = name => {
    if (!cache.has(name)) {
      const raw = readFileSync(resolve(import.meta.dirname, `node_modules/lucide-static/icons/${name}.svg`), 'utf8');
      cache.set(name, raw.replace(/<!--.*?-->\s*/s, '').replace(/\n\s*/g, ' ').replace(/ class="[^"]*"/, '').replace(/ width="24" height="24"/, '').trim());
    }
    return cache.get(name);
  };
  return {
    name: 'lucide-icons',
    transformIndexHtml(html) {
      return html.replace(/<i data-icon="([a-z0-9-]+)"(?: class="([^"]*)")?><\/i>/g,
        (_, name, cls) => svg(name).replace('<svg', `<svg class="icon${cls ? ' ' + cls : ''}" aria-hidden="true" focusable="false"`));
    },
  };
}

// Ships the licences with the site: dist/LICENSE.txt (this project) and dist/THIRD_PARTY.txt
// (THIRD_PARTY.md followed by the licence texts of the libraries bundled into the pages and worker).
function licenceFiles() {
  const read = p => readFileSync(resolve(import.meta.dirname, p), 'utf8').trim();
  const libs = [
    // astronomy-engine ships no LICENSE file; its MIT notice is the header of astronomy.js.
    ['astronomy-engine', () => read('node_modules/astronomy-engine/astronomy.js').match(/MIT License[\s\S]*?SOFTWARE\./)[0].replace(/^ {4}/gm, '')],
    ['satellite.js', () => read('node_modules/satellite.js/LICENSE.md')],
    ['geomagnetism', () => read('node_modules/geomagnetism/LICENSE')],
    ['lucide-static', () => read('node_modules/lucide-static/LICENSE')],
    ['@fontsource-variable/ibm-plex-sans (IBM Plex Sans)', () => read('node_modules/@fontsource-variable/ibm-plex-sans/LICENSE')],
    ['@fontsource/ibm-plex-mono (IBM Plex Mono)', () => read('node_modules/@fontsource/ibm-plex-mono/LICENSE')],
  ];
  return {
    name: 'licence-files',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source: read('LICENSE') + '\n' });
      const texts = libs.map(([name, text]) => `### ${name}\n\n${text()}\n`).join('\n');
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY.txt',
        source: `${read('THIRD_PARTY.md')}\n\n## Licence texts of the bundled libraries\n\n${texts}` });
    },
  };
}

const r = p => resolve(import.meta.dirname, p);
export default defineConfig({
  plugins: [lucideIcons(), licenceFiles()],
  build: {
    target: 'es2020',
    rollupOptions: {
      input: {
        main: r('index.html'), app: r('app/index.html'), privacidad: r('privacidad/index.html'),
        aviso: r('aviso-legal/index.html'), fuentes: r('fuentes/index.html'), notfound: r('404.html'),
        cookies: r('cookies/index.html'),
        tecnologia: r('tecnologia/index.html'),
      },
    },
  },
  worker: { format: 'es' },
  server: { proxy: {
    '/api/tle': { target: 'https://celestrak.org', changeOrigin: true, rewrite: p => p.replace(/^\/api\/tle\/(\w+)/, '/NORAD/elements/gp.php?GROUP=$1&FORMAT=tle') },
    '/api/aircraft': { target: 'https://api.adsb.lol', changeOrigin: true, rewrite: p => p.replace(/^\/api\/aircraft\/([-\d.]+)\/([-\d.]+)/, '/v2/point/$1/$2/135') },
    '/api/route': { target: 'https://api.adsbdb.com', changeOrigin: true, rewrite: p => p.replace(/^\/api\/route\//, '/v0/callsign/') },
  } },
});
