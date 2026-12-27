# Gridfinity drawer designer

Plan a drawer of Gridfinity bins and download the files to print it. The site is
static: everything runs in the browser, with no build step.

- Bins and baseplates are built directly with [Manifold](https://github.com/elalish/manifold)
  (WASM, in a worker). Dimensions follow
  [kennetek/gridfinity-rebuilt-openscad](https://github.com/kennetek/gridfinity-rebuilt-openscad)
  (MIT), and the unit tests compare them with models it rendered (`tests/fixtures/openscad`).
- A bin bigger than the print bed is cut into pieces that lock together with pins,
  butterflies and wall keys, or is cut flat with no join. The clearances are `FIT` in
  `src/geometry.js`, set from test prints.
- Files are saved as a Bambu Studio project, with the join zones printed solid, or as STL.
- The drawer is kept in the browser and can be saved as a JSON project file.

## Print files

Choose **Print files → Bambu Studio** and check the displayed printer. The default ZIP
includes a 3MF and your editable drawer JSON. Uncheck **Project file (.json)** for the
3MF alone. The setting also defaults on for STL downloads.

Extract the ZIP and **open the 3MF as a project** in Studio. Importing geometry alone
can discard its plates. Each piece, including each copy of a key or baseplate tile,
has its own object. The layout uses rectangular footprints, allows quarter turns and
leaves 6 mm between pieces. Join modifiers stay attached to the matching object.

The built-in choices reference the installed P2S or A1 presets for 256 mm beds and
A1 mini for 180 mm beds. They use a 0.4 mm nozzle, 0.20 mm Standard, PLA Basic and
textured PEI with skirts and brims off. Check the selected presets in Studio before
printing. For other setups choose **Add my settings from a project**. The browser
keeps that settings file locally and embeds it unchanged in the 3MF. Use a template
you trust. The drawer bed controls splits, and the template bed controls packing.
Check custom skirts, brims and sequential printing clearance in Studio.

## Run and test

```bash
cd web
python3 -m http.server 8000   # then open http://127.0.0.1:8000
npm ci
npm test                      # unit tests
npm run e2e:install
npm run test:e2e              # browser tests, on desktop and phone sizes
```

Tests need Node 22.12 or newer. The site itself does not need Node.

To also slice the real desktop and mobile downloads with Bambu Studio, set
`BAMBU_STUDIO` to the absolute path of its CLI executable before running
`npm run test:e2e`. The optional checks use isolated data directories and turn
off automatic arrangement and orientation. They compare native plate membership,
object identities, bed bounds and spacing against the browser preview. The CLI
may fall back to generic settings when it lacks expanded system presets. These
local test slices are for layout verification only.

## Layout

```
index.html, app.js, style.css   the page
src/geometry.js                 bins, joins and baseplates
src/engine.js, engine-worker.js the worker around it
src/viewer.js                   3D view
src/plan.js, layout.js, bins.js the drawer plan and its rules
src/models.js, split.js         project format, and where parts are cut for the bed
src/bambu.js                    Bambu Studio projects
vendor/manifold/                Manifold build
v2/                             forwards the designer's earlier address
```

Pushing to `main` deploys this folder to GitHub Pages; see [DEPLOY.md](DEPLOY.md).
