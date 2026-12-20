<img src="assets/icon.svg" width="64" height="64" alt="">

# AboveUs

Point your phone at the sky and see what you are looking at: stars, constellations, planets,
Messier objects, the ISS, Starlink and other satellites, and live aircraft, drawn over the camera
image in the browser. Free, with no ads, no accounts and nothing to install.

**Live site: [aboveus.aminox.dev](https://aboveus.aminox.dev)** (the interface is in Spanish)

![The app in camera mode, aiming at an object](docs/img/app.png)

| Flight route check | Landing page |
|---|---|
| ![Aircraft sheet with its validated route](docs/img/route.png) | ![AboveUs landing page](docs/img/landing.png) |

## Features

- **Augmented reality in the browser.** Camera image plus device orientation; labels stay on their
  objects as you move the phone. Without a camera or sensors (for example on a desktop) the sky is
  drawn and you drag, scroll or use the arrow keys to look around.
- **Sky catalogue.** 5044 stars down to magnitude 6 with their colours, the 88 constellations with
  their figures, the 110 Messier objects (31 of them with a common name), and the Sun, Moon and
  planets with their next rise and set times and the Moon's phase.
- **Satellites.** Space stations, bright satellites, Starlink and (optionally) navigation
  satellites, propagated with SGP4 every second. Each one shows whether it is in sunlight or in
  Earth's shadow, its height and speed, its path across the sky and its next passes over 10 degrees
  in the coming 36 hours.
- **Live aircraft.** ADS-B positions extrapolated between updates, with type, altitude, speed and
  heading. The registered route of a flight is shown only if it matches the aircraft's actual
  position and heading. Flights in range can be found in the search by callsign or registration.
- **Automatic sky alignment.** While you hold the phone still with the Sun, the Moon or a group of
  bright stars in view, the app finds them in the camera image and fits the compass, a vertical
  correction and the field of view to where they really are. Until then, a first field-of-view
  estimate comes from image motion. Pointing the phone at a ceiling is detected and calibration
  pauses.
- **Drawing in step with the camera.** The sky is drawn with the orientation at the moment the
  camera frame on screen was captured, so it does not run ahead of the image when you turn. By day,
  over the camera, only what can really be seen is highlighted, and the Sun and the Moon are drawn
  as rings of their real size so you can check the alignment.
- **Aim and search.** The object nearest the reticle is named on screen; search covers planets,
  stars, constellations, Messier objects, satellites and aircraft in range, and an arrow guides you
  to the result.
- **Object sheets** with positions, physical data and a Spanish Wikipedia summary.
- **Night mode** (red filter), manual location, and manual alignment: drag the drawn sky onto the
  real one (compass and vertical correction) and pinch to adjust the field of view, or use the
  sliders in the settings.

## How it works

Everything that involves your exact location, the camera or the motion sensors runs on your device.
In short:

- Catalogue positions (J2000) are rotated into the local East-North-Up frame once per second with
  astronomy-engine (precession, nutation, Earth rotation), plus atmospheric refraction near the
  horizon.
- The device orientation becomes a smoothed quaternion, corrected from magnetic to true north with
  the World Magnetic Model; on iOS the heading comes from `webkitCompassHeading`.
- A pinhole projection with the camera's field of view, rotated with the screen, puts every object
  on a 2D canvas. Compass, vertical correction and field of view are fitted by least squares to the
  Sun, the Moon or star patterns found in the camera image, analysed on the device.
- A Web Worker propagates satellites with satellite.js; the main thread interpolates between
  positions 2 seconds apart, so motion is smooth at full frame rate.
- Three caching proxies on the server fetch TLEs, aircraft and routes, so upstream services see one
  shared request instead of one per visitor.

The full technical write-up, with the actual thresholds and algorithms, is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). A Spanish version for curious users is published at
[aboveus.aminox.dev/tecnologia/](https://aboveus.aminox.dev/tecnologia/).

## Data sources

| Data | Source | Licence |
|---|---|---|
| Stars, star names, constellations, Messier objects | [d3-celestial](https://github.com/ofrohn/d3-celestial) by Olaf Frohn (Hipparcos, Yale Bright Star Catalogue, IAU) | BSD-3-Clause |
| Satellite orbits (TLE) | [CelesTrak](https://celestrak.org) | Public data, 2 hour refresh limit |
| Aircraft positions | [adsb.lol](https://adsb.lol), fallback [adsb.fi](https://adsb.fi) | ODbL 1.0 (adsb.lol); open non-commercial use (adsb.fi) |
| Flight routes | [adsbdb](https://www.adsbdb.com) | Open API |
| Object summaries and images | [Spanish Wikipedia](https://es.wikipedia.org), Wikimedia Commons | CC BY-SA 4.0 text; per-image licences |
| Magnetic declination | World Magnetic Model, NOAA NCEI and BGS | Public domain |

Libraries: [astronomy-engine](https://github.com/cosinekitty/astronomy) (MIT),
[satellite.js](https://github.com/shashwatak/satellite-js) (MIT),
[geomagnetism](https://github.com/naturalatlas/geomagnetism) (Apache-2.0),
[Lucide](https://lucide.dev) icons (ISC), IBM Plex Sans and Mono (SIL OFL 1.1). Details, versions and
the items whose terms could not be verified are listed in [THIRD_PARTY.md](THIRD_PARTY.md).

## Privacy

- No ads and no accounts. Analytics (Google Analytics 4) load only if you accept them in the
  consent banner, and only record coarse usage events, never your location or what you search for.
- Your precise location, the camera image and the sensor readings never leave the device.
- To find nearby aircraft, the app sends a position **rounded to 0.1 degree** (about 10 km) to its own
  server, which forwards it to adsb.lol (or adsb.fi as a fallback). When you aim at an aircraft, open
  its sheet or it appears in a search result, its callsign is sent the same way to adsbdb to look up
  the route.
- The server's proxies do not forward any of your request headers to those services: no IP address,
  `X-Forwarded-For`, `CF-Connecting-IP`, `Referer` or cookies. They send only their own `Host`,
  `User-Agent` and `Accept`, so the upstream services see the server, not you.
- Opening an object's sheet asks Spanish Wikipedia for that object's summary directly from your
  browser.
- Settings are stored in your browser's `localStorage`.

The hosted site's [privacy policy](https://aboveus.aminox.dev/privacidad/) and
[cookie policy](https://aboveus.aminox.dev/cookies/) are the authoritative description of the data it
processes. Details of every data flow are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#privacy-by-design).

## Local development

Requirements: Node.js 20.19+ or 22.12+ (required by Vite 8) and npm. Python 3 only for the catalogue scripts.

```sh
npm install
npm run build          # writes the static site to dist/
```

`dist/` is a plain static site. You can open it with any static server, for example
`python3 -m http.server 8080 -d dist`, but the `/api/` routes will be missing: the sky, planets and
calibration work, satellites and aircraft do not. For those, serve it with the nginx configuration
described below.

`npm run dev` starts Vite with the development proxies defined in `vite.config.js`:

| Path | Proxied to |
|---|---|
| `/api/tle/<group>` | `https://celestrak.org/NORAD/elements/gp.php?GROUP=<group>&FORMAT=tle` |
| `/api/aircraft/<lat>/<lon>` | `https://api.adsb.lol/v2/point/<lat>/<lon>/135` |
| `/api/route/<callsign>` | `https://api.adsbdb.com/v0/callsign/<callsign>` |

> **Warning: CelesTrak rate limits.** The development proxies have **no cache**. Every load of the
> app downloads four TLE groups (`stations`, `visual`, `starlink`, `gnss`) straight from CelesTrak,
> whatever layers are enabled. CelesTrak asks that the same group is not downloaded more than once
> every 2 hours and answers repeated downloads with HTTP 403, which can get your IP address blocked.
> Avoid reloading the app repeatedly against the dev server; if you need to iterate on the UI, test
> without the satellite data or put a caching proxy in front (the production nginx configuration
> caches each group for 2 hours). `vite preview` uses the same proxies.

Rebuilding the star catalogue (only needed if you change the catalogue format):

```sh
# download the data folder of https://github.com/ofrohn/d3-celestial into ./celestial, then:
npm run catalog                 # python3 scripts/build_catalog.py celestial
python3 scripts/wiki_titles.py  # adds Wikidata-verified Spanish Wikipedia titles
```

`node scripts/icons.mjs` regenerates the PNG icons and the social preview image.

## Self-hosting

[deploy/nginx.conf](deploy/nginx.conf) is the configuration used in production. It serves `dist/`
from `/usr/share/nginx/html`, sets the Content Security Policy and other security headers, and
defines the three caching proxies (TLE cached 2 hours, aircraft 8 seconds per 0.1 degree cell, routes
12 hours) with a per-client rate limit. It contains `http`-level directives, so it is meant to be
included inside the `http` block, as the stock `nginx` Docker image does with `conf.d/*.conf`.

A minimal setup with Docker:

```sh
npm run build
docker network create aboveus
docker run -d --name aboveus --network aboveus -p 8080:80 \
  -v "$PWD/dist:/usr/share/nginx/html:ro" \
  -v "$PWD/deploy/nginx.conf:/etc/nginx/conf.d/default.conf:ro" \
  nginx:alpine
```

Things to adapt:

- `resolver 127.0.0.11` is Docker's embedded DNS, which only exists on user-defined networks (hence
  the `docker network create`). Outside Docker, point it to a resolver nginx can reach.
- The server listens on plain HTTP port 80 and expects a TLS-terminating reverse proxy in front.
  Camera and motion sensors require HTTPS (or `localhost`).
- The `User-Agent` sent upstream mentions aboveus.aminox.dev; set your own contact URL.
- The rate limit is keyed by the `CF-Connecting-IP` header when present (Cloudflare). If your server
  is not behind Cloudflare, key it on `$binary_remote_addr` only, otherwise clients could spoof it.
- **Analytics.** `src/site/consent.js` contains the Google Analytics measurement ID of
  aboveus.aminox.dev. Replace it with your own or remove the analytics (and the Google origins in
  `$csp`) before deploying a copy, so your visitors' data does not end up in someone else's property.
- If you add third-party resources, update the `$csp` policy.

`deploy.sh` is the maintainer's own deployment script (build, `rsync` to a container volume, reload
nginx); use it as an example only.

## Tests

The tests are plain Node scripts with synthetic camera frames, no test framework. `npm test` runs
all three:

```sh
node tests/skycal.test.mjs    # sky alignment with the Sun, the Moon and star patterns (a few seconds)
node tests/indoor.test.mjs    # indoor detection (under a second)
node tests/autocal.test.mjs   # field of view from image motion (slower, up to a couple of minutes)
```

Each check prints `OK` or `FAIL`, and the script exits with code 1 if any check fails. Before opening a pull request, also run `npm run build`.

## Project structure

```text
index.html              landing page
app/index.html          the app
fuentes/, privacidad/, aviso-legal/, tecnologia/, 404.html   static pages (Spanish)
src/app/
  main.js               state, view model, canvas renderer, gestures, aiming, search, panels
  astro.js              catalogue, J2000 to local horizon, refraction, Sun/Moon/planets
  orientation.js        device orientation, iOS compass, magnetic declination, smoothing, view matrix
  sats.worker.js        TLE parsing, SGP4, sunlit test, tracks and passes (Web Worker)
  aircraft.js           ADS-B polling and extrapolation
  routes.js             flight route lookup and plausibility check
  autocal.js            camera-frame analysis: Sun, Moon and star detection, image-motion FOV, indoor detection
  skycal.js             least-squares fit of compass, vertical correction and field of view
  info.js               object sheets and Wikipedia summaries
  app.css
src/site/               shared styles and scripts for the landing and static pages
public/data/sky.json    generated star catalogue
scripts/                catalogue build, Wikipedia titles, icon rasterisation
tests/                  synthetic tests for the calibration code
deploy/nginx.conf       production nginx configuration
vite.config.js          multipage build, Lucide icon inlining, dev proxies
docs/ARCHITECTURE.md    technical write-up
```

## Contributing

Bug reports and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first:
the project has a few firm conventions (plain JavaScript, Lucide icons, Spanish interface, strict
CSP).

## Licence

The code is released under the [MIT licence](LICENSE). Data and libraries from third parties keep
their own licences; see [THIRD_PARTY.md](THIRD_PARTY.md). In particular, `public/data/sky.json` is
derived from d3-celestial and is distributed under its BSD-3-Clause terms.
