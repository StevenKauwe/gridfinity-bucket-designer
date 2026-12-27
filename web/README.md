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
