# Gridfinity Bucket Designer — browser-only build

Pure-static port of the Python/FastAPI app. All rendering happens in the
browser via [openscad-wasm](https://github.com/openscad/openscad-wasm). Deploy
to GitHub Pages, open from anywhere — no backend.

## Performance & caching

`openscad-wasm` 2022.03.20 uses CGAL booleans, which run **5–10× slower in
the browser than native OpenSCAD on Apple Silicon** (typical 1×1 bin: ~1 s
native, ~5–10 s WASM). Three caching tiers paper over this:

1. **In-memory cache** — same-session repeats skip hashing and cache I/O. It
   retains up to 32 meshes or 24 MiB of STL buffers, whichever fills first.
2. **localStorage cache** — best-effort persistence across reloads, subject to
   the browser's storage quota.
3. **Precomputed CDN cache** — `web/cache/<scad-stem>/<sha256>.stl.gz`. Run
   `uv run python web/scripts/precompute.py` once locally; the default
   matrix (1×1..6×6 bins at 3u/6u/8u, magnets on/off, baseplates 1×1..6×6
   = 216 + 36 STLs, ~94 MB after gzip −9) gets prebuilt and committed
   alongside the static site. Browser fetches the gzip, decompresses via
   `DecompressionStream`, and caches the inflated STL — so first-time
   exports are also instant for any covered config.

Edit `web/scripts/precompute.py` to extend the matrix (more heights,
scoop variants, etc.) — the JS side keys on a SHA-256 hash that both Python
and JavaScript compute identically. Concurrent requests for the same mesh
share all lookup and CAD work. Clearing the cache does not cancel a pending
preview or export, but its result cannot repopulate the cleared cache. Distinct cold renders run one at\na time in disposable OpenSCAD workers. The page reuses downloaded source\nfiles and the compiled WASM, but never reuses an OpenSCAD runtime or heap.

## Run locally

```bash
cd web
python3 -m http.server 8000
# open http://127.0.0.1:8000
```

(Any static file server works — `npx serve`, `caddy`, etc. The site needs to
be served over HTTP/HTTPS for `import.meta.url` and the WASM `fetch` to
resolve correctly; opening `index.html` via `file://` won't work.)

## Tests

The test tooling needs a supported Node release (Node 22.12 or newer on the
Node 22 line, or Node 24+ LTS). The deployed static site does not need Node.

```bash
cd web
npm ci
npm test          # unit tests for validation, splitting, CAD, and preview
npm run e2e:install
npm run test:e2e  # browser-based WASM render parity tests (Playwright)
```

E2E tests boot a local http server, drive headless Chromium, and run the
exact same CAD pipeline (`generateBucketStl`, `generateBaseplateStl`,
`naiveSplitBucket`) the deployed site uses. Each test renders real STLs and
verifies the binary header (`84 + n_tris*50` bytes).

## Layout

```
web/
  index.html
  app.js                browser entry — same UI as ../frontend, no /api fetches
  style.css
  src/
    models.js           defaultProject + defaultBucket helpers
    validate.js         port of backend/validate.py
    split.js            port of naive split logic
    cad.js              dispatcher — renderGeometry, generateBucketStl
    openscad.js         openscad-wasm wrapper (mounts SCAD FS, runs callMain)
  scad/                 our SCAD wrappers (standard.scad, baseplate.scad, overflow.scad)
  vendor/
    gridfinity-rebuilt-openscad/   kennetek SCAD library, MIT
    openscad/           openscad.wasm + JS loader (2022.03.20 official build)
  tests/
    unit/               Vitest tests (no browser needed)
    e2e/                Playwright tests (real WASM renders)
  package.json
```

## Feature parity with the Python service

| Feature                                  | Python service     | Web build |
| ---------------------------------------- | ------------------ | --------- |
| Drawer/grid/printer settings             | ✅                  | ✅         |
| Draw / select / edit / delete tools      | ✅                  | ✅         |
| Body overflow editing                    | ✅                  | ✅         |
| Validation (collisions, bounds, bed)     | `backend/validate` | `src/validate.js` |
| Naive split with sealed cut walls        | `backend/main`     | `src/split.js` |
| STL export (single + zip)                | `/api/export/stl`  | JSZip in browser |
| Baseplate export with split              | `/api/export/baseplate` | JSZip in browser |
| Project bundle export                    | `/api/export/bundle` | JSZip in browser |
| JSON import / export                     | ✅                  | ✅         |
| Undo / redo                              | ✅                  | ✅         |

## Deploy to GitHub Pages

Push `web/` to GitHub on `main`. The workflow at
`.github/workflows/deploy-pages.yml` uploads `web/` as the Pages artifact.

In your repo settings → Pages, set the source to **GitHub Actions** (not a
branch). After the first deploy, the site will be at
`https://<user>.github.io/<repo>/`.

> **Note about routing:** because the workflow uploads only `web/` as the
> artifact, the deployed site root is the contents of `web/`. So
> `index.html` is at `/`, `src/cad.js` is at `/src/cad.js`, etc. — exactly
> matching the local dev setup.

## OpenSCAD-WASM notes

- Release: `2022.03.20` (the most recent prebuilt). Renders the kennetek
  Gridfinity library correctly; if the library ever requires newer SCAD
  features, swap the `.wasm` for a fresh build from
  https://github.com/openscad/openscad-wasm.
- Bundle is ~7.7 MB (`openscad.wasm`) + ~120 KB (loader). Cached on first
  visit by the browser.
- All SCAD includes are mounted into the WASM filesystem at the same paths
  they use locally (`/scad/...`, `/vendor/gridfinity-rebuilt-openscad/...`),
  so the `use <../vendor/...>` directives resolve identically.

## Rust/WASM preview mesh

**Preview 3D** and **Preview All** decode binary STL faces in a small Rust/WASM
kernel. It emits a single interleaved position/normal buffer for WebGL and
computes mesh bounds in the same pass. The input STL, OpenSCAD worker, export
and editor are unchanged. The browser requests the 1,534-byte module only when
a preview starts, in parallel with the CAD work. Its fixed linear memory is
320 KiB; the final geometry still requires 72 bytes per triangle. Unsupported
WASM/SIMD, ASCII, and Magics-color files use the original Three.js path.

On headless Chromium 142 (Linux, software-rendered), median CPU mesh-preparation
times for three shipped STL fixtures were:

| Triangles | Original Three.js | Rust/WASM |
| ---: | ---: | ---: |
| 760 | 0.23 ms | 0.07 ms |
| 25,608 | 10.27 ms | 2.10 ms |
| 143,020 | 51.10 ms | 11.20 ms |

Four warmups and 15 alternating paired samples per fixture; small cases
batched. These are not whole-CAD-render or GPU frame timings. For an actual
1×1 bucket, a baseline/candidate Chromium run produced identical preview
pixels and identical downloaded STL bytes.

- `npm test` checks every vertex/normal bit and the bounds against the pinned
  Three.js loader, including a 143,020-triangle input. Fallback cases are
  covered too.
- `npm run test:e2e` exercises import → preview → export in the real browser.
- `npm run bench:preview` repeats the diagnostic benchmark; timing is not a CI gate.
- Rebuild the shipped binary with `../rust/preview-mesh/build.sh` from `web/`.
  With rustup installed, the build uses its pinned toolchain and WASM target.
  A static checkout can be served directly without installing Rust.
