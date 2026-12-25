import Module from "../vendor/manifold/manifold.js";
import { binPieces, buildBaseplate, stlBytes, trackObjects, trianglePositions } from "./geometry.js";

let engine;
// A dropped download is forgotten, so the next request tries again.
const ready = () => engine ??= Module().then((wasm) => {
  wasm.setup();
  return { wasm, free: trackObjects(wasm) };
}).catch((error) => { engine = null; throw error; });

const jobs = {
  // Whole bin at its place in the drawer, for the 3D view.
  preview: (wasm, { bucket, project }) => binPieces(wasm, bucket, project).map((s) => trianglePositions(s)),
  // One STL per printable piece, each starting at the origin.
  bin: (wasm, { bucket, project }) => binPieces(wasm, bucket, project).map((s) => stlBytes(trianglePositions(s, true))),
  plate: (wasm, { w, d, cell }) => [trianglePositions(buildBaseplate(wasm, w, d, cell))],
  baseplate: (wasm, { w, d, cell }) => [stlBytes(trianglePositions(buildBaseplate(wasm, w, d, cell), true))],
};

self.onmessage = async ({ data: { id, job, args } }) => {
  try {
    const { wasm, free } = await ready();
    let parts;
    try { parts = jobs[job](wasm, args); } finally { free(); }
    self.postMessage({ id, parts }, parts.map((p) => p.buffer));
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
