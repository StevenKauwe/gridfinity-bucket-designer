import Module from "../vendor/manifold/manifold.js";
import { binParts, buildBaseplate, joinKey, plateObject, projectObjects, stlBytes, trackObjects, trianglePositions, wallClip } from "./geometry.js";

let engine;
// A dropped download is forgotten, so the next request tries again.
const ready = () => engine ??= Module().then((wasm) => {
  wasm.setup();
  return { wasm, free: trackObjects(wasm) };
}).catch((error) => { engine = null; throw error; });

const jobs = {
  // Whole bin at its place in the drawer, for the 3D view.
  preview: (wasm, { bucket, project }) => {
    const { pieces, keys, clips } = binParts(wasm, bucket, project);
    return [...pieces, ...keys, ...clips].map((s, i) => ({ positions: trianglePositions(s), loose: i >= pieces.length }));
  },
  // One STL per printable piece, each starting at the origin. Keys and clips are all alike.
  bin: (wasm, { bucket, project }) => {
    const { pieces, keys, clips } = binParts(wasm, bucket, project);
    const stl = (solid) => stlBytes(trianglePositions(solid, true));
    return [
      ...pieces.map((s, i) => ({ label: pieces.length > 1 ? `-part-${i + 1}` : "", bytes: stl(s) })),
      ...(keys.length ? [{ label: `-key-print-${keys.length}`, bytes: stl(joinKey(wasm)) }] : []),
      ...(clips.length ? [{ label: `-clip-print-${clips.length}`, bytes: stl(wallClip(wasm)) }] : []),
    ];
  },
  // The same parts as objects for a Bambu Studio project.
  binObjects: (wasm, { bucket, project }) => projectObjects(wasm, bucket.name, binParts(wasm, bucket, project)),
  plateObjects: (wasm, { w, d, cell }) => [plateObject(wasm, w, d, cell)],
  plate: (wasm, { w, d, cell }) => [trianglePositions(buildBaseplate(wasm, w, d, cell))],
  baseplate: (wasm, { w, d, cell }) => [stlBytes(trianglePositions(buildBaseplate(wasm, w, d, cell), true))],
};

self.onmessage = async ({ data: { id, job, args } }) => {
  try {
    const { wasm, free } = await ready();
    let parts;
    try { parts = jobs[job](wasm, args); } finally { free(); }
    self.postMessage({ id, parts }, parts.map((p) => (p.positions ?? p.bytes ?? p).buffer).filter(Boolean));
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
