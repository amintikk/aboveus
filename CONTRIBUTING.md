# Contributing to AboveUs

Thanks for taking the time. AboveUs is a small personal project, so a few clear conventions keep it
easy to maintain.

## Issues

- **Bugs.** Say what you expected and what happened, with device, operating system and browser
  (for example "Pixel 8, Android 15, Chrome 131"). Wrong positions are much easier to fix with the
  time, your approximate location (a city is enough) and the object involved.
- **Compass or alignment problems.** Mention whether the "Brújula imprecisa" or indoor notice was
  showing, and the compass correction, vertical correction, field of view and "Última alineación"
  values from the settings panel.
- **Ideas.** Open an issue before writing a large feature, so we can agree on the approach first.

Please do not post your exact coordinates in public issues.

## Pull requests

1. Keep each pull request focused on one change.
2. Run the checks below and mention the result in the description.
3. For visible changes, include a screenshot or short recording from a phone if you can.
4. Update `docs/ARCHITECTURE.md` (and the Spanish page `tecnologia/index.html`) when you change an
   algorithm, a threshold or a data flow they describe.

## Code style

- **Plain JavaScript, no framework.** ES modules, no TypeScript, no UI library. New dependencies
  need a good reason; prefer a few lines of code.
- **Icons only from Lucide.** In HTML write `<i data-icon="name"></i>` (optionally with a `class`);
  the Vite plugin in `vite.config.js` inlines the SVG at build time. In JavaScript, import from
  `lucide-static/icons/<name>.svg?raw`.
- **No emojis and no decorative characters** in the interface: no arrows, bullets or separators
  typed as Unicode symbols. Use Lucide icons or layout instead.
- **Interface copy is in Spanish.** Natural, concrete and short. Code, comments and repository
  documents are in English.
- **Strict Content Security Policy.** No inline `<script>` (JSON-LD excepted), no `style`
  attributes, no inline event handlers (`onclick` and similar), no `eval`. Styles go in CSS files and
  behaviour in modules. Any new external origin must be added to the policy in `deploy/nginx.conf`,
  which should be rare.
- **Privacy.** Precise location, camera frames and sensor readings must not leave the device. New
  external data goes through a caching proxy in `deploy/nginx.conf`, never straight from the browser
  to a third-party API. The existing exceptions are Wikipedia summaries and the opt-in analytics in
  `src/site/consent.js`. Analytics events must never include location, callsigns, object names or
  search text.
- **Typography.** IBM Plex Sans and IBM Plex Mono only.
- **Performance.** The render loop runs every frame on phones: avoid allocations, DOM access and
  layout reads inside it.

## Checks

```sh
npm run build                 # must succeed
npm test                      # every line must end in OK
# or one by one:
node tests/skycal.test.mjs    # sky alignment (src/app/skycal.js, src/app/autocal.js)
node tests/indoor.test.mjs    # indoor detection
node tests/autocal.test.mjs   # field of view from image motion, slower
```

Please avoid running `npm run dev` in a reload loop: its proxy fetches satellite data from CelesTrak
on every page load without caching, and CelesTrak blocks clients that download the same data more
often than every 2 hours. See the warning in the README.

## Licence

By contributing you agree that your contribution is released under the project's
[MIT licence](LICENSE).
