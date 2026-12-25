import { defaultBucket } from "../../src/models.js";

/** Bounding rectangle of a list of cells. */
export function cellBounds(cells) {
  const xs = cells.map((c) => c[0]), ys = cells.map((c) => c[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x + 1, d: Math.max(...ys) - y + 1 };
}

/** Body that leaves the grid's clearance on every side, so neighbours never bind. */
export function fittedBody(base, grid) {
  const { cell_mm: cell, clearance_mm: gap = 0.25 } = grid;
  return { x: base.x * cell + gap, y: base.y * cell + gap, w: base.w * cell - 2 * gap, d: base.d * cell - 2 * gap };
}

/** A new bin over any set of joined cells. */
export function newBin(id, cells, project) {
  const base = cellBounds(cells);
  const bin = defaultBucket(id, base, fittedBody(base, project.grid), project.defaults);
  bin.cells_xy = cells.map((c) => [...c]);
  return bin;
}
