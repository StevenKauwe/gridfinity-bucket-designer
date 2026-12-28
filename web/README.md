# Gridfinity drawer designer

Plan a drawer of Gridfinity bins and download the files to print it. The site is
static: everything runs in the browser, with no build step.

- Bins and baseplates are built directly with [Manifold](https://github.com/elalish/manifold)
  (WASM, in a worker). Dimensions follow
  [kennetek/gridfinity-rebuilt-openscad](https://github.com/kennetek/gridfinity-rebuilt-openscad)
  (MIT), and the unit tests compare them with models it rendered (`tests/fixtures/openscad`).
- A bin bigger than the print bed is cut into pieces that lock together with pins,
  butterflies and wall keys, or is cut flat with no join. The approved join dimensions are in `src/geometry.js` and
  `src/approved-wall-key.js`, set from the physical fit coupons.
- Files are saved as a Bambu Studio project or individual STLs.
- The drawer is kept in the browser and can be saved as a JSON project file.

## Print files

Choose **Print files → Bambu Studio** and check the displayed printer. The default ZIP
includes a 3MF and your editable drawer JSON. Uncheck **Project file (.json)** for the
3MF alone. The setting also defaults on for STL downloads.

Extract the ZIP and **open the 3MF as a project** in Studio. Importing geometry alone
can discard its plates. Each piece, including each copy of a key or baseplate tile,
has its own object. The designer adds no strength modifiers or per-object wall-count
overrides. The stock 0.20 mm Standard presets use two walls. Imported settings
keep their own wall and infill choices. The 12C single-tooth wall keys get the
verified automatic normal support settings and extra packing room at the lip
end, with the broad exterior face down.

Tap a numbered plate to see the pieces, keys and baseplate tiles on it. The
drawer map and print plates use the same color and number for each bin. Letters
mark its sections, so 2A and 2B are the two pieces of bin 2. Dashed lines show
where to join them. The list also shows where the other pieces and keys are.
Selecting a plate only changes the preview. The 3MF includes every displayed
plate and the colors do not change filament settings.

The Bambu preview and download share one layout. The planner projects the finished
bins onto the bed, covers each arm with conservative rectangles and tries several
orders and quarter turns. This lets a smaller bin use the open corner of an L
while preserving 6 mm between pieces. It also tries moving baseplate seams by
whole cells without adding cuts. The original balanced split wins ties. STL files
keep their balanced splits and the drawer JSON stays unchanged.

The preview reports plates saved against the original largest-first rectangular
layout. The search is bounded, so a better arrangement may still exist.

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
object identities and bounds against the preview and exported transforms. The
browser suite checks spacing on the downloaded meshes, including nested parts. The CLI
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
src/packing.js                  print bed layout and baseplate split choices
vendor/manifold/                Manifold build
v2/                             forwards the designer's earlier address
```

Pushing to `main` deploys this folder to GitHub Pages; see [DEPLOY.md](DEPLOY.md).

## Join fit references

- **Hex B:** 8.40 mm socket ridge, 8.32 mm male ridge at the two bearing bands,
  0.04 mm lateral clearance per flank there, and matching 29.74° surfaces.
  Shorter custom pitches shorten the axial profile with their available reach.
- **01 floor butterfly:** original 3.0 mm wing flare per side, nominal zero clearance,
  seated 0.20 mm below the floor. Its standard cavity is also the common Hex B
  receiver. No identification dots in production exports.
- **12C single-tooth wall key:** exact test profile, original 0.06 mm-per-side C
  rail and blind latch pocket. The solid key has a 0.74 mm CAD retaining shelf, an
  outer print face at 2.80 mm, and the original far-end lip. The snap shoulder
  requires material flex while seating; the assembly preview is not a flex/force
  simulation. The key prints exterior-face down, with supports for its far-end
  lip and no hook supports in the tested P2S 0.20 mm fixture.

The original test geometry is for a lipped 42 mm high, 42 mm pitch bin. Other
heights use their corresponding rail and the same lower snap dimensions where
the lower web and floor footprint fit. Short rails, narrow pitches, and walls
with a large scoop use a matching sliding key rather than forcing the snap into
an untested envelope. Very low walls continue to omit the wall keys. Other
printer profiles and nonstandard bin sizes are not physical fit tests.

The regression fixtures in `tests/fixtures/approved-joins` are rounded meshes
from the actual test 3MFs and their SHA-256 identities. They check the exported
key, the matching original C wall surfaces, the B pin/receiver bearing regions,
the original 01 mating floor recess, and both browser STL and Bambu export paths.
