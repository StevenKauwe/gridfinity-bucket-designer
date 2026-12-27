import Module from "../vendor/manifold/manifold.js";
import { assembly, binParts, buildBaseplate, looseParts, plateObject, projectObjects, stlBytes, trackObjects, trianglePositions } from "./geometry.js";

let engine;
// A dropped download is forgotten, so the next request tries again.
const ready = () => engine ??= Module().then((wasm) => {
  wasm.setup();
  return { wasm, free: trackObjects(wasm) };
}).catch((error) => { engine = null; throw error; });

const jobs = {
  // Whole bin at its place in the drawer, for the 3D view.
  preview: (wasm, { bucket, project }) => {
    const parts = binParts(wasm, bucket, project), { pieces, loose } = parts;
    const moves = assembly(parts);
    return [...pieces, ...loose.map((l) => l.solid)].map((s, i) => ({ positions: trianglePositions(s), kind: loose[i - pieces.length]?.kind ?? "piece", moves: moves[i] }));
  },
  // One STL per printable piece, each starting at the origin. Keys come once, with how many to print.
  bin: (wasm, { bucket, project }) => {
    const { pieces, loose } = binParts(wasm, bucket, project);
    const stl = (solid) => stlBytes(trianglePositions(solid, true));
    return [
      ...pieces.map((s, i) => ({ label: pieces.length > 1 ? `-part-${i + 1}` : "", bytes: stl(s) })),
      ...looseParts(wasm, loose).map(({ name, solid, count }) => ({ label: `-${name.replaceAll(" ", "-")}-print-${count}`, bytes: stl(solid) })),
    ];
  },
  // The same parts as objects for a Bambu Studio project.
  binObjects: (wasm, { bucket, project }) => projectObjects(wasm, bucket.name, binParts(wasm, bucket, project), bucket.id),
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
