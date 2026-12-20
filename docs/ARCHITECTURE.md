# AboveUs architecture

This document describes how AboveUs turns a phone's camera, motion sensors and a handful of open
data feeds into labels drawn on top of the sky. Every number quoted here comes from the source; file
and function names are given so you can check them.

- [Overview](#overview)
- [Coordinate frames](#coordinate-frames)
- [View model and projection](#view-model-and-projection)
- [Device orientation and the compass](#device-orientation-and-the-compass)
- [Satellites](#satellites)
- [Aircraft](#aircraft)
- [Flight routes and the plausibility check](#flight-routes-and-the-plausibility-check)
- [Automatic calibration](#automatic-calibration)
- [Indoor detection](#indoor-detection)
- [Rendering pipeline](#rendering-pipeline)
- [Aiming, tapping and search](#aiming-tapping-and-search)
- [Catalogue build](#catalogue-build)
- [Privacy by design](#privacy-by-design)
- [Caching proxies](#caching-proxies)
- [Tests](#tests)

## Overview

AboveUs is a static, multipage Vite site written in plain JavaScript with no UI framework. The
whole sky model runs in the browser. A small nginx configuration serves the files and three caching
proxies to open data APIs.

```mermaid
flowchart LR
  subgraph Browser
    M[main.js<br/>state, view, canvas]
    W[sats.worker.js<br/>SGP4]
    O[orientation.js]
    C[autocal.js<br/>skycal.js]
    A[astro.js<br/>astronomy-engine]
    F[aircraft.js / routes.js]
  end
  subgraph Server["nginx (deploy/nginx.conf)"]
    S[static files<br/>incl. data/sky.json]
    T["/api/tle/&lt;group&gt;"]
    AC["/api/aircraft/&lt;lat&gt;/&lt;lon&gt;"]
    R["/api/route/&lt;callsign&gt;"]
  end
  W -- TLE text --> T --> CT[CelesTrak]
  F -- rounded position --> AC --> AL[adsb.lol<br/>fallback adsb.fi]
  F -- callsign --> R --> DB[adsbdb]
  M -- object title --> WP[es.wikipedia.org]
  O --> M
  C --> M
  A --> M
  W -- positions every 1 s --> M
  S --> M
```

| File | Responsibility |
|---|---|
| `src/app/main.js` | Settings, global state `S`, view model, canvas renderer, gestures, aiming, compass tape and dial, search, panels |
| `src/app/astro.js` | Catalogue loading, J2000 to local horizon transform, refraction, Sun/Moon/planets via astronomy-engine, rise/set, Moon phase |
| `src/app/orientation.js` | DeviceOrientation events to a smoothed quaternion, iOS compass handling, magnetic declination and heading correction, a 1 s sensor history, and the view matrix (`viewMatrix`) with the vertical correction |
| `src/app/sats.worker.js` | TLE download and parsing, SGP4 propagation, sunlit test, sky tracks and pass prediction, in a Web Worker |
| `src/app/aircraft.js` | ADS-B feed polling and dead-reckoning between polls |
| `src/app/routes.js` | Route lookup by callsign and the geometric plausibility check |
| `src/app/autocal.js` | Camera-frame analysis: field of view from image motion, finding the Sun, the Moon and star patterns in the image, indoor detection |
| `src/app/skycal.js` | Least-squares fit of the camera model (compass, vertical correction, focal length) to the sky samples |
| `src/app/info.js` | Object detail sheets and Spanish Wikipedia summaries |

## Coordinate frames

All drawing happens in one world frame: local **ENU** (x = East, y = North, z = Up), with unit
vectors for directions. Azimuth is measured from North towards East:

```
e = cos(alt) sin(az),  n = cos(alt) cos(az),  u = sin(alt)
```

(`enuFromAzAlt` and `azAltFromEnu` in `astro.js`.)

### Stars, constellations and deep-sky objects

The catalogue stores right ascension and declination in the J2000 equatorial frame. At load time
`loadCatalog` converts every star, constellation line vertex, constellation label anchor and Messier
object to a J2000 unit vector once, stored in typed arrays (`sky.starVec` is a `Float32Array` of
`3 * n` components).

Once per second `eqjToEnu(date, lat, lon, height)` builds a single 3x3 matrix that takes J2000
vectors to ENU. It wraps astronomy-engine's `Rotation_EQJ_HOR`, which includes precession, nutation
and Earth rotation for the observer. astronomy-engine's horizontal frame is (North, West, Zenith),
so the function reorders and negates columns to get (East, North, Up). Every frame then costs one
matrix-vector product per visible object.

Catalogue positions are J2000 without proper motion; for naked-eye stars the error this introduces
is far below what phone sensors can resolve.

### Atmospheric refraction

`refraction(alt)` uses Saemundsson's formula, in arcminutes:

```
R = 1.02 / tan(h + 10.3 / (h + 5.11))      (h in degrees, R in arcminutes)
```

It returns 0 below -2 degrees and clamps the input to -1.9 degrees. `refract(v)` applies it to a unit
ENU vector in place, but only when the vector's Up component is between -0.04 and 0.35 (roughly
-2.3 to +20.5 degrees of altitude): higher up, refraction is under a few arcminutes and is skipped to
save work. The azimuth is preserved; only the altitude is lifted.

### Sun, Moon and planets

`solarSystem()` runs every 2 seconds. For each body it calls `A.Equator(body, t, observer, ofdate =
true, aberration = true)` (topocentric, apparent) and `A.Horizon(..., 'normal')`, which applies
astronomy-engine's own refraction model. It also returns magnitude and illuminated fraction from
`A.Illumination`. The Sun's altitude drives the sky colour, the star magnitude limit, satellite
visibility decisions and the calibration heuristics.

## View model and projection

The renderer uses a pinhole camera. `S.V` is a row-major 3x3 matrix whose rows are the camera's
right, up and backward axes expressed in ENU. For a world direction `v`:

```
x = V0 . v,  y = V1 . v,  z = V2 . v
visible if z < -0.02
screen_x = cx + f * x / -z
screen_y = cy - f * y / -z
```

with `(cx, cy)` the screen centre. Objects with `z > -0.02` are behind the camera (or within about
1 degree of the image plane) and are culled; their camera-frame `x, y` are kept so the guide arrow
can still point to them.

### Focal length

- **Camera (AR) mode.** The video is drawn with `object-fit: cover`, so the scale from video pixels
  to CSS pixels is `scale = max(W / vw, H / vh)`. The configured field of view `fovCam` (default 66
  degrees) is the angle across the **long side of the camera frame**:
  `f = (max(vw, vh) / 2) / tan(fovCam / 2) * scale`, then multiplied by the pinch zoom (1 to 8). The
  video element is scaled with a CSS transform by the same zoom, so overlay and image stay aligned.
  Without a camera stream the screen's long side is used instead.
- **Manual mode.** `f = (H / 2) / tan(fov / 2)` with `fov` between 8 and 110 degrees (default 70).
  The view matrix is built from yaw and pitch (pitch clamped to -85 .. 89.5 degrees).

### From device orientation to view matrix

`viewMatrix(q, screenAngle, tilt)` in `orientation.js` turns the device quaternion into
`V = Rx(tilt) * Rz(screenAngle) * R^T`. The renderer and the calibration solver share this one
camera model. `R` maps device coordinates to ENU; its transpose maps ENU to the device frame (x right,
y towards the top of the device, z out of the screen). The rear camera looks along the device's -z
axis, which is why visible points have negative `z`. `Rz(screenAngle)` rotates the x and y axes by
`screen.orientation.angle` (falling back to `window.orientation`) so the sky stays upright in
landscape. `Rx(tilt)` is the **vertical correction** (`store.tilt`, degrees, limited to -15 .. 15):
a rotation about the camera's horizontal axis that absorbs accelerometer bias, image stabilisation
or lens mounting. It is positive when the camera really points lower than the sensors say, which
draws the sky higher on screen.

Two view matrices exist in AR mode: `S.V` (smoothed, used for drawing) and `S.Vraw` (unsmoothed,
used by the calibration code so that the smoothing lag does not look like image motion).

### Frame and orientation sync

The camera picture lags the motion sensors by about 0.1 s, so a sky drawn with the latest reading
runs ahead of the image when the phone turns. Where `requestVideoFrameCallback` exists (Chrome,
Safari), `watchFrames()` stores the capture time of the camera frame on screen (`captureTime`) in
`S.frameT`. If it is less than 400 ms old, `computeView()` asks `orient.at(S.frameT)` for the
orientation at that instant and smooths towards it instead of the latest reading. `at(t)`
interpolates (slerp) between the two surrounding entries of a sensor history that covers the last
second, and applies the heading correction in use now; outside the history it returns `null` and
the latest reading is used. Browsers without the callback keep the previous behaviour.

### Horizon and ground

The horizon is a great circle, so it projects to a straight line. `horizonLine()` evaluates the sign
of `n . d` for each screen corner, where `n` is world Up in camera coordinates and `d` the pixel's
ray. `drawGround()` clips the screen rectangle against that line to get the ground polygon and fills
it (translucent over the camera image, opaque in the drawn sky).

## Device orientation and the compass

`orientation.js` listens to `deviceorientationabsolute` when the browser exposes it and to
`deviceorientation` always.

- **Euler angles to quaternion.** The W3C definition is `R = Rz(alpha) * Rx(beta) * Ry(gamma)`
  (intrinsic Z-X'-Y''). `quat.fromEuler` multiplies the three elementary quaternions in that order.
- **Android and other absolute sources.** Once the absolute stream (or an event with
  `absolute === true`) has delivered data, relative events are ignored for as long as absolute ones
  keep arriving within 1 second.
- **iOS.** Safari's `alpha` is relative to an arbitrary start, but `webkitCompassHeading` gives the
  magnetic heading. The code keeps an offset `360 - heading - alpha` and folds it into `alpha`. The
  first sample is taken as is; later samples move the offset by 5% of the difference, and only while
  `|gamma| < 35` degrees, because the reported heading becomes unreliable when the phone is tilted
  sideways. `webkitCompassAccuracy` is stored and the app shows "Brújula imprecisa" when it is
  unknown (negative) or worse than 25 degrees.
- **Permissions.** On iOS, `DeviceOrientationEvent.requestPermission()` must be called inside the
  user gesture, so `startAR()` calls it before anything else is awaited.
- **Magnetic declination.** `geomagnetism` (World Magnetic Model coefficients bundled with the
  package) gives the declination for the current date and position whenever the location changes.
  The final orientation is `aroundZ(-(declination + userOffset)) * q`: a rotation of the world about
  Up that turns magnetic north into true north and applies the user's (or the auto-calibration's)
  heading correction. The same orientation without that correction is kept as `orient.raw`, and the
  last second of raw readings (with event timestamps) as `orient.history`: calibration samples store
  the raw orientation, and the history serves the [frame sync](#frame-and-orientation-sync).
- **Smoothing.** `update(dt, goal)` is called once per animation frame and slerps the displayed
  quaternion towards the latest target (or towards `goal`, the orientation at the camera frame's
  capture time) with `k = clamp(angle / 6 degrees, 0.3, 1) * min(2, dt / 16 ms)`. Small
  jitter is filtered heavily; a fast turn (6 degrees or more of lag) is followed at once.
- If no orientation event arrives within 3 seconds of entering AR mode, the app explains why and
  falls back to manual mode.

## Satellites

### Data and worker

`sats.worker.js` runs in a module Web Worker so propagation never blocks rendering. On `init` it
downloads four CelesTrak groups through the server proxy (`/api/tle/stations`, `visual`,
`starlink`, `gnss`) and parses them with `twoline2satrec` from satellite.js. A satellite that appears
in several groups is kept once, in the first group of that list. A `meta` message sends the names,
NORAD numbers, groups, inclination, period, international designator and TLE epoch to the main
thread once. GNSS is off by default.

The observer position is converted to ECEF with `geodeticToEcf`, together with the local East,
North and Up unit vectors, so a satellite's ECEF position minus the observer's, dotted with those
vectors, gives its ENU direction and range.

### Propagation and the stride layout

Every second, `tick()` propagates each enabled satellite with SGP4/SDP4 at `t0 = now` and at
`t1 = now + 2 s`. Satellites more than slightly below the horizon (Up component below -0.05, about
2.9 degrees) are skipped; those just below it are kept so they appear as soon as they rise. The result is a flat `Float32Array` with 11 numbers per visible satellite:

| Offset | Content |
|---|---|
| 0 | Index into the metadata list |
| 1-3 | ENU unit vector at `t0` |
| 4-6 | ENU unit vector at `t0 + 2 s` |
| 7 | Range from the observer, km |
| 8 | Height above the ellipsoid, km |
| 9 | Inertial speed, km/s |
| 10 | 1 if sunlit, 0 if in Earth's shadow |

The buffer is posted as a transferable, so no copy is made. On the main thread each frame computes
`f = (now - t0) / 2000` and linearly interpolates between the two vectors, then renormalises. Since a
new buffer arrives every second, `f` normally stays between 0 and 0.5, and the motion is smooth at
the display's frame rate while SGP4 runs at most twice per second per satellite (at `t0` and
`t0 + 2 s`; once for satellites skipped below the horizon).

### Sunlit test

`shadowFraction(sunPosition, satellitePosition)` from satellite.js returns how much of the Sun is
hidden by the Earth. The satellite counts as lit when that fraction is below 0.5. Satellites in
shadow are drawn at 45% opacity.

### Tracks and passes

When a satellite is selected, the worker computes its path for 6 minutes either side of now, one
point every 15 seconds, and searches up to 4 passes in the next 36 hours. The time step is 20 seconds,
or 5 minutes for orbits longer than 200 minutes (navigation satellites). A pass is reported when its
maximum elevation reaches 10 degrees. The worker flags a pass as lit if the satellite is sunlit at
any sampled point above the horizon; the sheet (`info.js`) only calls it visible if it is lit **and**
the Sun is more than 6 degrees below the horizon at the moment of maximum elevation, since a sunlit
satellite cannot be seen against a bright sky.

## Aircraft

`aircraft.js` polls `/api/aircraft/<lat>/<lon>` every 8 seconds while the page is visible and the
layer is enabled, and immediately when the observer moves more than 0.05 degrees. Coordinates are
**rounded to 0.1 degree** (about 10 km) before they leave the device; the server asks the upstream
for a 135 nautical mile radius (about 250 km).

Aircraft on the ground are dropped. The geometric altitude is used when present, the barometric one
otherwise. Each record keeps the time of its last position, computed from the feed's own timestamp:
`now` in the response (seconds or milliseconds) minus `seen_pos` (falling back to `seen`). The time
the response arrived is not used, because the caching proxy may serve a copy a few seconds old. If
the feed's `now` is missing, more than 2 s in the future or more than 60 s in the past (clock skew),
the local clock is used instead.

### Extrapolation

Between polls, `positions(now)` dead-reckons every aircraft from its last position:

- `dt = min(30 s, now - t)`; the cap avoids flying stale aircraft across the sky.
- Ground speed (knots x 0.514444 = m/s) along the track, converted with 111 320 m per degree of
  latitude and `111 320 * cos(lat)` per degree of longitude.
- Height plus vertical rate (feet per minute) times `dt`.
- Position to WGS84 ECEF, minus the observer, projected onto ENU.

Aircraft more than 300 km away or with an Up component below -0.02 (about 1.15 degrees below the
horizon) are discarded. On screen the
plane icon is rotated towards the projection of a point 2 km ahead along its track, so it points
where the aircraft is actually going in the camera view.

## Flight routes and the plausibility check

ADS-B gives a callsign but not a route. `routes.js` asks `/api/route/<callsign>` (adsbdb) for the
origin and destination registered for that callsign, once per callsign per session. The callsign
must match `^[A-Z0-9]{3,8}$`. Route databases are keyed by callsign and are sometimes stale or wrong
for a given day, so `checkRoute(route, aircraft)` rejects any route that does not fit the aircraft's
real position and heading:

1. Routes shorter than 20 km are rejected.
2. **Cross-track distance** from the origin-destination great circle (spherical Earth, R = 6371 km):
   rejected if `|xtd| > max(120 km, 15% of the route length)`.
3. **Along-track distance**: rejected if the aircraft is more than 80 km before the origin or more
   than 80 km past the destination.
4. **Heading**: if the track is known and more than 150 km remain, the difference between the track
   and the initial bearing to the destination must be at most 50 degrees. The test is skipped close
   to arrival because aircraft turn a lot on approach.

When a route passes, the sheet shows distance flown, distance remaining and a progress bar; when it
does not, the sheet says that the registered route does not match the current position.

## Automatic calibration

The app draws the sky with three numbers the sensors cannot give exactly:

- **Compass** (`store.calib`, degrees about the vertical): phone magnetometers are often off by
  several degrees.
- **Vertical correction** (`store.tilt`, degrees about the camera's horizontal axis, limited to
  -15 .. 15; see [the view matrix](#from-device-orientation-to-view-matrix)).
- **Focal length**, that is the field of view of the cropped camera picture (`store.fovCam`), which
  browsers do not report.

`autocal.js` analyses the camera image and `skycal.js` fits those three numbers to what it finds.
`AutoCal.step()` runs at most every 90 ms, on a greyscale frame scaled to **160 px wide**
(luma = 0.299 R + 0.587 G + 0.114 B), and only in AR mode with a camera.
[Indoor detection](#indoor-detection) runs on every analysed frame; everything else also requires
auto-calibration to be enabled, zoom at 1, manual alignment not in progress and the phone not to be
indoors. The analysis uses the unsmoothed view `S.Vraw` and the focal length without zoom.

### Field of view from optical flow

The idea: when the phone turns, the sensors say how much it turned; the image shows how far its
content moved in pixels. Their ratio is the error of the focal length in use.

1. Skip frames with little texture: mean absolute gradient (sampled every third pixel) below 2.
2. Split the frame into a 3x3 grid of tiles, each 26% of the frame's width and height.
3. For each tile, take its centre, turn it into a world direction with the **previous** view and
   focal length, and project it with the **current** view. That gives the predicted displacement
   `L` (in analysis pixels) and its direction. Tiles with `L < 2` or `L > 0.25 * width` are skipped.
4. Search along the predicted direction for displacements between `0.45 L` and `2.2 L`, in steps
   of `max(0.25, L / 60)` pixels. The cost is the mean absolute difference between the previous tile
   and the shifted current frame, with each tile's mean removed (robust to exposure changes),
   bilinearly sampled on every second pixel.
5. Reject the tile if the minimum lies at either end of the search range or if it is weak
   (`1 - best / worst < 0.25`). Otherwise refine it to sub-pixel precision with a parabola through
   the three lowest-cost neighbours and record `ratio = measured / predicted`.
6. A frame counts if at least 5 tiles moved and at least 4 gave a ratio, and if the tiles agree: the
   median absolute deviation (MAD) of the ratios must be at most 8% of their median. Disagreement
   means roll, parallax from nearby objects, or noise.
7. The corrected focal length `f * median` is converted to a field of view; values outside 30 to
   120 degrees are discarded. Up to 40 samples are kept.
8. With 10 or more samples whose MAD is under 5% of their median, the estimate is applied: the first
   time in a session it replaces the setting, afterwards it moves the setting 30% of the way. The
   result is rounded to 0.5 degrees and saved.

Because the search starts from the prediction made with the current focal length and the estimate
feeds back into it, the loop converges: once prediction and measurement agree, the ratio is 1.

This estimate is only a first approximation. Once the sky fit below has measured the field of view,
image flow stops for the rest of the session (`AutoCal.skyF`), until calibration is reset.

### Sky alignment: samples

The Sun, the Moon and star patterns are only looked for while the phone is **still**: the sensor
orientation changed by less than 0.35 degrees over the last 300 ms (`trackStillness()` in
`main.js`). Then the camera frame and the orientation belong to the same instant. Each detection
becomes a **sample** that stores the raw sensor orientation (`orient.raw`, without the heading
correction) and the screen angle, plus, for each object found, where it really is on screen and its
true ENU direction. Because the raw orientation is kept, a sample stays valid after any correction
and the fit simply improves as samples accumulate.

**The Sun** (searched at any time when it is at least 2 degrees up). `findSun()` looks in a circle of
18 degrees around where the current model puts it:

1. The saturation threshold is `max(235, peak - 6)`; with no pixel at 235 or more, stop. A frame more
   than 30% saturated is rejected: it has no reliable centre.
2. With an integral image of the saturated mask, find the densest saturated window with a half-width
   of about 1.2 degrees (the disc plus bloom). Bright cloud edges and glare surround the Sun, so the
   densest core is a better cue than the largest blob. If less than half of that window is saturated,
   it is a cloud edge, not the Sun.
3. The centre is the centroid of the saturated pixels within 2.5 core radii of it, computed twice.

**The Moon** (only when the Sun is below -3 degrees and the Moon at least 2 degrees up). `findMoon()`
gives up if no pixel exceeds 235 or more than 4% of the frame does (a bright scene). It flood-fills
from the brightest pixel in the 18 degree circle with a threshold of `max(200, 0.85 * peak)` and
rejects the blob if its compactness (fill ratio of its bounding box times the box's aspect ratio)
is below 0.35 or if it covers more than a disc of about 2.5 degrees radius: lamps and windows are
bigger than the Moon plus its glare.

**Star patterns** (Sun below -8 degrees, every 350 ms). `stars()` analyses a sharper **480 px wide**
frame:

1. **Point sources** (`detectPoints()`). A 15 px box blur computed with an integral image gives the
   local background. Noise is 1.5 times the median absolute residual on a sparse 6 px grid (at
   least 2). A pixel is a candidate if it is at least 60, exceeds the background by
   `max(22, 6 * noise)`, and is the maximum of its 5x5 neighbourhood. Its footprint (pixels above half
   the peak residual within 9x9) must be at most 20 pixels: stars are small, lamps and windows are
   not. The centroid is weighted. The **15 strongest** detections are used.
2. **Catalogue.** Stars brighter than magnitude 3.2 (above about 5 degrees) and planets brighter than
   magnitude 1.5 (above 5 degrees), recomputed at most once per second. Those the current model puts
   on or just around the screen are kept, and the **20 brightest** of them are matched.
3. **Voting** (`matchStars()`). Every detection-catalogue pair within 12 degrees votes for the screen
   shift between model and image in a 2D histogram with 0.7 degree bins. Because the field of view
   may be wrong too, the vote is repeated at seven scales of the model positions (0.84, 0.9, 0.95, 1,
   1.05, 1.11, 1.18). The support of a bin is the smaller of the number of distinct detections and
   distinct catalogue objects in it and its eight neighbours. The best peak over all scales needs a support of at least **4** and a
   margin of at least 2 over the best peak more than 2 bins away.
4. **Refinement.** Starting from the median shift of the winning bin, pairs are matched one to one
   with tolerances of 1, 0.5 and 0.35 degrees, and shift and scale are re-estimated by least squares
   after each round (the scale is only fitted when the stars are spread out, and is limited to
   0.7 .. 1.4). At least 4 pairs must survive every round, and the final rms residual must be under
   0.3 degrees. The matched pairs become one sample.

Samples older than **90 s** are dropped and at most 40 are kept. Their weight decays as
`exp(-age / 45 s)`, since the compass error drifts as you move. A new sample of the same kind of
object taken at a pointing within 1 degree of an earlier one replaces it, so holding still on one
object does not swamp the fit.

### Sky alignment: the fit

`SkyCal.update()` runs at most every 400 ms after a new sample. It needs at least 3 samples (and 3
points), or one star sample with 5 or more stars. `solve()` minimises the weighted squared angular
error between where the model projects each true direction and where it was observed, over heading,
tilt and `log(f)`:

- Gauss-Newton with Levenberg damping and numerical derivatives, up to 12 iterations. Within a
  sample, each point is weighted by `1 / sqrt(points)`, so a sample with many stars does not drown
  the others.
- One round of outlier rejection: points worse than `max(3.5 * median error, 0.6 degrees)` are
  dropped and the fit is repeated.
- The focal length is only fitted when there are at least 4 points and the observed points span at
  least **30% of the shorter screen side**; otherwise a single point or a tight cluster cannot tell
  a heading error from a scale error. If the fitted `f` changes by more than a factor 0.6 .. 1.6, the
  fit is redone with `f` fixed.
- The result is accepted if its rms error is at most **0.5 degrees** and `|tilt| <= 15`.

`onSolve()` in `main.js` applies the result at once (no partial steps), unless all three changes are
negligible (under 0.15 degrees for heading and tilt and 0.3 degrees of field of view). A fitted field
of view is only applied between 30 and 110 degrees. A toast ("Cielo alineado con el Sol / la Luna /
las estrellas") appears for changes over 1 degree (or 2 degrees of field of view), at most every
20 s. The source and time are stored in `store.calInfo` and shown in the settings as "Última
alineación".

### Manual alignment

In Ajustes, "Alinear a mano" (`startAlign()`) freezes automatic calibration and lets the user drag
the drawn sky onto the camera image: a sideways drag turns the compass (scaled by
`1 / cos(altitude)`), an up-down drag changes the vertical correction, and a pinch changes the field
of view (30 .. 110 degrees). "Deshacer" restores the previous values; "Listo" keeps them, clears the
sky samples and records the source as manual (`endAlign()`). From an object's sheet, "Lo tengo en el
centro: calibrar" (`calibrateOn()`) solves heading and vertical correction together from a single
point at the reticle. The settings also have sliders for the compass correction (-45 .. 45
degrees), the vertical correction (-15 .. 15) and the field of view (30 .. 110).

Once per session, about 5 s after the camera starts, if nothing has aligned the sky yet,
`alignHint()` suggests pointing at the Sun (Sun above 3 degrees), the Moon (Sun below -8 and Moon
above 8 degrees) or a zone with bright stars (Sun below -8) and keeping the phone still.

## Indoor detection

Indoors the camera cannot see the sky, nearby steel and electronics deflect the compass, and
calibrating would learn wrong values. `scene()` decides whether the phone is under a roof. It runs on
every analysed frame in AR mode with a camera, even with auto-calibration off (in that case there is
no calibration to pause, but the notice is still shown), and only votes when the camera points more
than **35 degrees** above the horizon, where outdoors there should be nothing but sky.

- **With live exposure data** (some Android browsers expose `exposureTime` and `iso` through the
  video track's `getSettings()`): the data is considered live only once the product of exposure and
  ISO has been seen to vary by more than 1.5 times. Scene luminance is estimated as
  `L = luma / (exposureTime * 1e-4 s * ISO)`. By day (Sun above 3 degrees) `L < 400` votes indoors
  and `L > 1500` outdoors; at night (Sun below -8 degrees) `L > 3` votes indoors and `L < 0.8`
  outdoors.
- **Without it** (iOS, most browsers): at night, mean luma above 105 votes indoors (a lit ceiling)
  and below 70 outdoors. By day, a clearly blue frame (blue at least 12 above red and above 90)
  votes outdoors.
- **Hysteresis.** An accumulator, in seconds, is clamped to -2 .. 3. Each analysed frame adds the
  elapsed time (at most 0.5 s) for an indoor vote, subtracts it for an outdoor vote, and subtracts a
  tenth of it when there is no vote. The indoor state turns on when the accumulator reaches 2.5 and
  off when it falls to 0.5. Starting from 0, switching on takes 2.5 seconds of indoor evidence; after
  a long run of outdoor evidence (accumulator at -2) it takes up to about 4.5 seconds. Switching off
  takes 2 to 2.5 seconds of outdoor evidence (from 2.5, or from the cap of 3). Turning on clears all
  calibration samples and shows a notice.

## Rendering pipeline

Everything is drawn on one 2D canvas, sized to the window at a device pixel ratio capped at 2.5.
`frame()` runs on `requestAnimationFrame` and does nothing while the page is hidden.

1. Every 1 s: rebuild the J2000 to ENU matrix. Every 2 s: recompute Sun, Moon and planets.
2. Update the view model (smoothed orientation, synced with the camera frame when possible, or manual
   yaw/pitch).
3. Draw, in this order: background (cleared over the camera image; otherwise a gradient that follows
   the horizon and the Sun's altitude), optional altitude/azimuth grid, constellation lines (one
   path, one stroke), selected constellation or satellite track, Sun/Moon/planets, aircraft,
   satellites, Messier objects, stars, ground and horizon with cardinal points, target ring or edge
   arrow, aim brackets and reticle, compass tape, compass dial.
4. Run one auto-calibration step and, once per session, the alignment hint.

Choices that keep it fast on phones:

- **Magnitude-sorted stars.** The catalogue is sorted by magnitude, so the star loop stops at the
  first star fainter than the current limit: 4.6 over the camera image, 3.2 in a bright drawn sky
  (Sun above -6 degrees), 6.2 in a dark drawn sky, plus `0.9 * log2(zoom)`.
- **Precomputed data.** Star colours (from B-V) are computed once; directions are typed arrays;
  the J2000 to ENU transform is one matrix shared by all objects for a second.
- **Label occupancy grid.** Labels reserve cells of a 24 px grid; a label that would overlap one
  already drawn is skipped. Priority comes from drawing order. Labels drawn with the `force` flag
  (Sun, Moon, planets, aircraft and space stations) are always drawn and reserve their cells, so they
  can overlap each other or labels drawn before them.
- **Worker for satellites** and transferable buffers, as described above.
- **Almost no per-frame DOM work.** The only element touched every frame is the aim label, moved
  with a CSS transform; its text is rewritten at most every 500 ms.
- Glows are only drawn for stars brighter than magnitude 1.8.
- The Moon is drawn with its real illuminated fraction, its bright limb turned towards the Sun's
  projected position. Over the camera image the Sun and the Moon are drawn instead as rings of their
  real size (0.53 degrees across, at least 9 px in radius) with four short ticks around them, so the
  real disc stays visible and any misalignment can be seen at a glance; the Moon's phase is only
  drawn faintly inside its ring.

### Daylight over the camera

With the camera on and the Sun above -4 degrees (`S.day`), only bright objects can really be seen,
so the drawing follows what the camera shows: only stars brighter than magnitude 1.2 are drawn,
softly and without glows; no deep-sky objects; among satellites only space stations; planets fainter
than magnitude -3.5 (all but Venus) are dimmed; constellation lines are fainter. Objects that are
dimmed this way, or that are below the horizon, are marked in their pick record and, in AR mode, the
aim label never announces them as the object you are pointing at.

## Aiming, tapping and search

Every drawn object pushes a pick record (`x`, `y`, radius, priority, object) into `S.picks`.

- **Aim.** The object nearest the reticle within `clamp(0.09 * min(W, H), 34, 70)` px plus its
  radius (up to 20 px) wins, scored as `distance - 6 * priority`. The current target is kept unless
  another one scores at least 10 points better, so the label does not flicker between neighbours.
  In AR mode, aiming at an important object gives an 8 ms vibration where supported.
- **Tap.** Same idea with radius `max(24, r + 12)` and score `distance - 4 * priority`.
- **Priorities.** Space stations 7, aircraft 6.5, Sun/Moon/planets 6, visual satellites 4,
  Starlink and GNSS 3, named stars about 2, Messier objects 1.2, unnamed stars and constellation
  labels lower.
- **Search** is accent-insensitive (NFD normalisation) over bodies, stations and visual satellites,
  named stars, constellations (Spanish and Latin names) and Messier objects (also by NGC number).
  Aircraft in range are matched live by callsign or registration from two characters on, since
  their positions change too fast to index.
  By default it lists only objects above the horizon. Choosing a result selects it, and in manual
  mode animates the view towards it; in AR mode an arrow at the screen edge points the way.

## Catalogue build

`public/data/sky.json` (about 370 KB) is generated, not edited by hand.

1. `scripts/build_catalog.py <dir>` reads `stars.6.json`, `starnames.json`, `constellations.json`,
   `constellations.lines.json` and `messier.json` from
   [d3-celestial](https://github.com/ofrohn/d3-celestial/tree/master/data). It writes stars as
   compact arrays `[ra, dec, mag, B-V, HIP]` sorted by magnitude (5044 stars to magnitude 6), a
   name table by HIP number (proper name, Spanish name, Bayer and Flamsteed designations), 89
   constellation records for the 88 IAU constellations (Serpens appears twice, as Serpens Caput and
   Serpens Cauda) with Spanish and Latin names, genitive, label anchor and line segments, and the 110
   Messier objects with their type in Spanish; 31 of them have a common name (Spanish where one is
   in use).
2. `scripts/wiki_titles.py` adds Spanish Wikipedia titles (field `w`) and only accepts a title if
   its Wikidata item really is that object: the Hipparcos number in the catalogue codes (P528), or
   celestial coordinates within 0.5 degrees of the star (for articles about a whole system), and the
   Messier code for deep-sky objects. For constellations, a title ending in "(constelación)" is
   accepted as it is (the disambiguated title is specific enough); other titles must be an instance
   of constellation (Q8928). This avoids showing the summary of a homonymous film, ship or person.

`npm run catalog` runs the first script with the default input directory `celestial`.

## Privacy by design

Precise location, camera frames and sensor data never leave the device. All astronomy, satellite
propagation, calibration and rendering happen in the browser.

| What leaves the device | Where | Why |
|---|---|---|
| Position rounded to 0.1 degree (about 10 km) | Own server, then adsb.lol or adsb.fi | Aircraft near you |
| Callsign of an aircraft you aim at, open, or that appears in a search result | Own server, then adsbdb | Its route |
| Name of the TLE group | Own server, then CelesTrak (cached) | Satellite orbits, same for every user |
| Title of an object whose sheet you open | es.wikipedia.org directly, images from upload.wikimedia.org | Summary and picture |
| Only after accepting analytics cookies: page views and a few coarse events | Google Analytics 4, directly from the browser | Usage statistics |

- The proxies do not forward any client request header upstream (`proxy_pass_request_headers
  off`): no IP address, `X-Forwarded-For`, `CF-Connecting-IP`, `Referer` or cookies. They send only
  an explicit `Host`, `User-Agent` and `Accept`, and drop `Set-Cookie` from the responses. CelesTrak,
  adsb.lol, adsb.fi and adsbdb therefore see the server, never the visitor.
- Settings (layers, calibration, field of view, manual location) live in `localStorage` under the
  key `aboveus`.
- Wikipedia images are requested with `referrerPolicy = "no-referrer"`.
- **Analytics are opt-in.** `src/site/consent.js` loads Google Analytics 4 only after the visitor
  accepts in the consent banner (Consent Mode v2, everything denied by default, Google signals and
  ad personalisation off). The events sent by `track()` carry only coarse values: how the app was
  started (camera or manual), the kind of object opened (star, satellite, plane...), that the search
  was used (never the query), and the kind of automatic calibration applied. No location, callsign or
  object name is sent. Declining leaves the app fully functional.
- The Content Security Policy in `deploy/nginx.conf` only allows scripts and styles from the site
  itself (plus Google Tag Manager for the consented analytics script) and network requests to the
  site, Spanish Wikipedia and the Google Analytics endpoints. The HTML has no inline scripts, `style`
  attributes or event handler attributes.
- The hosted site's privacy and cookie pages are the authoritative description of the data
  processing on aboveus.aminox.dev.

## Caching proxies

The app never calls CelesTrak, adsb.lol or adsbdb directly. nginx proxies them under `/api/` for
three reasons: the visitor's IP stays private, every visitor shares a single upstream request, and
the upstream services' usage rules are respected even if the site gets busy.

| Route | Upstream | Cache | Notes |
|---|---|---|---|
| `/api/tle/(stations\|visual\|starlink\|gnss)` | `celestrak.org/NORAD/elements/gp.php?GROUP=...&FORMAT=tle` | 200 for 2 h; 403, 404 and 429 for 30 min | Stale copies are served on errors (including 403 and 429) and refreshed in the background; CelesTrak blocks clients that download the same group more often than every 2 hours |
| `/api/aircraft/<lat>/<lon>` | `api.adsb.lol/v2/point/<lat>/<lon>/135` | 200 for 8 s, per 0.1 degree cell | Falls back to `opendata.adsb.fi` on 429 and 5xx; the URL pattern only accepts one decimal |
| `/api/route/<callsign>` | `api.adsbdb.com/v0/callsign/<callsign>` | 200 and 404 for 12 h; 429 for 5 min | Callsign must match `[A-Z0-9]{3,8}` |

All three use `proxy_cache_lock`, so concurrent misses for the same key wait for one upstream request,
and a per-client rate limit of 2 requests per second (keyed by `CF-Connecting-IP` when present) with
small bursts. Any other `/api/` path returns 404.

## Tests

The tests are plain Node scripts that render synthetic camera frames and feed them to `AutoCal`.
`npm test` runs the three in order:

- `node tests/skycal.test.mjs`: end-to-end sky alignment. The synthetic sensors are off in compass
  and vertical correction and the app assumes a 66 degree field of view while the camera "films" the
  true sky from a series of still pointings. With the Sun (truth +4, +6 degrees, 52 degree field of
  view), the Moon (+5, -3 degrees, 58) and a star pattern (-3, -4 degrees, 60), the fit recovers
  heading and tilt to within about 0.05 degrees and the field of view to within about 0.1 degrees
  (the checks allow 0.3 to 0.35 degrees and 1 to 1.5 degrees). A model that is already right stays
  put, and a cloudy night with a few lamps produces no fit. Takes a few seconds.
- `node tests/indoor.test.mjs`: indoor detection at night (no exposure data) and by day (with
  exposure data), switching on under a ceiling and off again under the sky. Under a second.
- `node tests/autocal.test.mjs`: field of view recovery from image motion (true 70 degrees, assumed
  60) from a textured panorama over 120 simulated frames of 100 ms (12 s). Slower: from about 40
  seconds to a couple of minutes depending on the machine. Environment variables `FA`, `N`, `P` and
  `PA` change the assumed field of view, number of frames, pitch and pitch amplitude.

The sky fit was also checked end to end in a browser with a synthetic camera stream, where it
converged as in the Node tests.

Each check prints `OK` or `FAIL`, and a script exits with code 1 if any of its checks fails.
