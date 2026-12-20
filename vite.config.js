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

const r = p => resolve(import.meta.dirname, p);
export default defineConfig({
  plugins: [lucideIcons()],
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
