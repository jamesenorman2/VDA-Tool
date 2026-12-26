# VDA-Tool

Vehicle dynamics assessment for hostile vehicle mitigation: given an approach route
(straights and curves ending at an asset), it computes the maximum speeds six vehicle
classes can reach, with a route sketch, speed-vs-distance chart and speed table.

Static app (vanilla ES modules, hand-rolled SVG; MapLibre vendored for the map page), hosted on Vercel at https://vda-tool.vercel.app and deployed automatically from `main`.

```bash
npm start      # serves http://localhost:8080 (basic calculation); map assessment at /map.html
npm test       # unit tests for the maths and sketch geometry
```

- `src/quickentry.js` – quick-entry/CSV line parser (units, left/right/straight)
- `src/maths.js` – acceleration curves, cornering limits, speed caps (`capAfter`), route traversal, chart subdivision, validation
- `src/sketch.js` – route sketch geometry (drawn in direction of travel; left = driver's left)
- `src/geometry/fillet.js` – drawn polyline → straights and tangent-arc curves (largest-fit or fixed radius per bend)
- `src/geometry/clip.js` – clip a vector at its first line-of-protection crossing; impact angle
- `src/model.js` – project / vector model, migration of the old single-route state, vector → sections
- `map.html`, `src/mapapp.js` – map assessment: basemap (MapTiler with a key, else OpenStreetMap), plan upload with two-point scale, check measurement and alignment, drawing of asset / line of protection / vectors, suggested routes reviewed one at a time, speed along each route in colour and as a chart (`src/profile.js`), measuring, undo and redo, hand-off to the route calculator
- `src/geometry/polygon.js` – polygon/polyline helpers: area, offsets (standoff lines), snapping, simplification
- `src/autogen.js` – automatic attack-vector search: along roads (default, leaving them only for the last 60 m), optionally open ground and round building corners; obstacle-limited bend radii
- `src/osm.js` – OpenStreetMap buildings (including multipolygons), walls, lakes, ponds, rivers and roads via the Overpass API, with fallback servers
- `src/summary.js` – lines of protection split into lettered sections; required protection per section; draft rating designations
- `report.html`, `src/report.js` – assessment report built from the map project: printable (save as PDF) and Word download (docx). A house Word template (.docx) can be loaded on the report page ("Word template…"): the download then uses its page layout, headers, footers and styles, without its front page or contents page. The template is kept in the browser only (IndexedDB) and is never uploaded or committed
- `vendor/pdfjs-3.11.174/`, `vendor/docx-8.5.0/`, `vendor/jszip-3.10.1/` – PDF plan reading and Word export
- `src/frames.js` – local metric frame ↔ longitude/latitude
- `src/calibrate.js` – plan placement, two-point scale, check error, similarity fit
- `src/store.js` – localStorage project + IndexedDB plan images
- `vendor/maplibre-gl-4.7.1/` – vendored MapLibre GL JS (BSD-3-Clause)
- `src/app.js` – UI: settings, data entry (validation, keyboard shortcuts), outputs, print view

Sections are stored nearest-asset first and always shown and entered from the start of the route to the asset. State is kept in `localStorage`. Dark mode is on by default (toggle in the header); every results table, chart and sketch has a copy-for-report button. Standing rules for changes are in `CLAUDE.md`.

Planned map-based workflow: see `docs/spec-map-attack-vectors.md` and `docs/plan-p0-p1.md`.

Checking against NPSA HOVVA (which takes sections from the asset outwards): see `docs/verification/npsa-check.md` (`npm run verify:cases` regenerates it, `npm run verify:compare` compares results).

## Install as an app

The tool installs on Windows, Mac, Android and iPhone. Press **Install app** at the top of the page (Chrome, Edge),
or on an iPhone or iPad use Safari's Share button and *Add to Home Screen*. It opens in its own window at the map.
It works with no connection too: once someone signed in has opened a page, `sw.js` keeps one complete copy of the tool on that
device and uses it only when the network fails. The map picture, place search and OpenStreetMap look-ups still need a connection.
Signing out, or being turned away by the sign-in page, removes the copy; it also stops opening 30 days after the last signed-in
visit. A new page, script or style must be added to `FILES` in `sw.js` (a test checks). Pieces: `site.webmanifest`, `install.js` (the button), `sw.js`, `offline.html`.

## Sign-in

The site is limited to people on a list, shared with the Blast Tool. They sign in on `login.html` with Google, or with a one-time link that an administrator makes on `admin.html` and sends them, and stay signed in for 90 days after their last visit. The list is one private file in Vercel storage; no other service is needed. `middleware.js` enforces it on Vercel; running locally with `npm start` has no sign-in.
