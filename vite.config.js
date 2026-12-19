import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const r = p => resolve(import.meta.dirname, p);
export default defineConfig({
  build: {
    target: 'es2020',
    rollupOptions: {
      input: {
        main: r('index.html'), app: r('app/index.html'), privacidad: r('privacidad/index.html'),
        aviso: r('aviso-legal/index.html'), fuentes: r('fuentes/index.html'), notfound: r('404.html'),
      },
    },
  },
  worker: { format: 'es' },
  server: { proxy: {
    '/api/tle': { target: 'https://celestrak.org', changeOrigin: true, rewrite: p => p.replace(/^\/api\/tle\/(\w+)/, '/NORAD/elements/gp.php?GROUP=$1&FORMAT=tle') },
    '/api/aircraft': { target: 'https://api.adsb.lol', changeOrigin: true, rewrite: p => p.replace(/^\/api\/aircraft\/([-\d.]+)\/([-\d.]+)/, '/v2/point/$1/$2/135') },
  } },
});
