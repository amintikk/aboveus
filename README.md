<img src="assets/icon.svg" width="64" height="64" alt="">

# AboveUs

Apunta el móvil al cielo e identifica estrellas, constelaciones, planetas, la ISS, Starlink,
satélites y aviones en realidad aumentada. Gratis, sin publicidad, sin registro ni cookies.
Publicada en https://aboveus.aminox.dev

## Cómo funciona

- `index.html` (landing), `app/index.html` (app), páginas legales; Vite multipágina sin framework.
- `src/app/astro.js`: catálogo J2000 → horizonte local con precesión/nutación y refracción
  (astronomy-engine); Sol, Luna y planetas topocéntricos, salidas/puestas y fases.
- `src/app/orientation.js`: DeviceOrientation (absoluta en Android, `webkitCompassHeading` en iOS)
  → cuaternión suavizado; declinación magnética WMM2025 y calibración manual.
- `src/app/main.js`: proyección pinhole con el FOV de la cámara, render en canvas 2D,
  modo manual (arrastrar/rueda/pinza/teclado), búsqueda con flecha guía, capas y ajustes.
- `src/app/sats.worker.js`: SGP4 (satellite.js) en un Web Worker, iluminación/sombra, trayectoria
  y próximos pasos.
- `src/app/aircraft.js`: aviones ADS-B con extrapolación entre consultas.
- `src/app/info.js`: fichas de detalle y resumen de Wikipedia en español.
- `public/data/sky.json`: generado con `scripts/build_catalog.py` a partir de d3-celestial (BSD-3).

## Desarrollo

```sh
npm install
npm run dev        # proxies /api a CelesTrak y adsb.lol (no abuses: CelesTrak limita a 1 descarga/2 h por grupo)
./deploy.sh        # build y publicación en ~/docker/aboveus
```

Fuentes y licencias de datos: https://aboveus.aminox.dev/fuentes/
