// Drawer layout rules. Pure functions over the project, no DOM.
import { bucketCellSet, cellKey, isCellsRectangular, rotateBucketCells90, translateBucketCells } from "../../src/models.js";
import { balancedBaseplateAxisCells, splitAxisOnBaseCells } from "../../src/split.js";
import { BIN_GAP, cellBounds, fittedBody, newBin } from "./bins.js";
import { MIN_HEIGHT, cellGroups } from "./geometry.js";

export const UNIT = 7;
export const MAX_HEIGHT = 210;
const EPS = 0.01;

export function gridSize({ drawer, grid }) {
  const cols = Math.max(0, Math.floor(drawer.width_mm / grid.cell_mm + 1e-6));
  const rows = Math.max(0, Math.floor(drawer.depth_mm / grid.cell_mm + 1e-6));
  return {
    cols, rows,
    spareX: drawer.width_mm - cols * grid.cell_mm,
    spareY: drawer.depth_mm - rows * grid.cell_mm,
  };
}

export const binAt = (project, x, y) => project.buckets.findLast((b) => b.cells_xy.some((c) => c[0] === x && c[1] === y));

/** Can these cells be used, ignoring one bin (the one being changed)? */
export function cellsFree(project, cells, exceptId) {
  const { cols, rows } = gridSize(project);
  const taken = new Set();
  for (const b of project.buckets) if (b.id !== exceptId) for (const k of bucketCellSet(b)) taken.add(k);
  return cells.every(([x, y]) => x >= 0 && y >= 0 && x < cols && y < rows && !taken.has(cellKey(x, y)));
}

/** Drawer edges with leftover space that this bin sits against. */
export function reachable(project, bin) {
  const { cols, rows, spareX, spareY } = gridSize(project);
  const b = bin.base_cells;
  return { x: spareX >= 1 && b.x + b.w === cols ? spareX : 0, y: spareY >= 1 && b.y + b.d === rows ? spareY : 0 };
}

export function isReaching(project, bin) {
  const cell = project.grid.cell_mm, { base_cells: b, body_mm: m } = bin;
  return m.x + m.w > (b.x + b.w) * cell + EPS || m.y + m.d > (b.y + b.d) * cell + EPS;
}

function standardBody(project, bin, gap = BIN_GAP, reach = bin.reach !== false) {
  const body = fittedBody(bin.base_cells, project.grid, gap);
  const spare = reach ? reachable(project, bin) : { x: 0, y: 0 };
  return { ...body, w: body.w + spare.x, d: body.d + spare.y };
}

const sameBody = (a, b) => ["x", "y", "w", "d"].every((k) => Math.abs(a[k] - b[k]) < 1e-6);

/** Has nobody typed a size of their own for this bin? */
export const isStandard = (project, bin) => sameBody(bin.body_mm, standardBody(project, bin));

/**
 * Rebuild the body around the bin's cells. At a drawer edge with leftover
 * space it takes that space too, unless `reach` was switched off.
 */
export function refit(project, bin) {
  bin.base_cells = cellBounds(bin.cells_xy);
  bin.body_mm = standardBody(project, bin);
}

export function moveBin(project, bin, dx, dy) {
  const standard = isStandard(project, bin), reaching = isReaching(project, bin);
  translateBucketCells(bin, dx, dy, project.grid.cell_mm);
  const spare = reachable(project, bin);
  if (standard || (reaching && !(spare.x || spare.y))) refit(project, bin);
}

const shift = (cells, dx, dy) => cells.map(([x, y]) => [x + dx, y + dy]);

/** Nearest offset where the cells fit, or null. */
export function nearestSpot(project, cells, exceptId) {
  const { cols, rows } = gridSize(project);
  const b = cellBounds(cells);
  let best = null;
  for (let y = 0; y + b.d <= rows; y++) for (let x = 0; x + b.w <= cols; x++) {
    const d = [x - b.x, y - b.y], far = Math.hypot(...d);
    if ((!best || far < best.far) && cellsFree(project, shift(cells, ...d), exceptId)) best = { d, far };
  }
  return best && best.d;
}

export function turnBin(project, bin) {
  const next = structuredClone(bin);
  const rebuild = isStandard(project, bin) || isReaching(project, bin);
  rotateBucketCells90(next, project.grid.cell_mm, 1);
  const spot = nearestSpot(project, next.cells_xy, bin.id);
  if (!spot) return false;
  translateBucketCells(next, ...spot, project.grid.cell_mm);
  if (rebuild) refit(project, next);
  Object.assign(bin, next);
  return true;
}

export function resizeBin(project, bin, w, d) {
  const { x, y } = bin.base_cells;
  for (const [ox, oy] of [[0, 0], [bin.base_cells.w - w, 0], [0, bin.base_cells.d - d]]) {
    const cells = rectCells(x + Math.min(0, ox), y + Math.min(0, oy), w, d);
    if (w > 0 && d > 0 && cellsFree(project, cells, bin.id)) {
      bin.cells_xy = cells;
      refit(project, bin);
      return true;
    }
  }
  return false;
}

export function rectCells(x, y, w, d) {
  const cells = [];
  for (let j = 0; j < d; j++) for (let i = 0; i < w; i++) cells.push([x + i, y + j]);
  return cells;
}

function freeId(project) {
  const ids = new Set(project.buckets.map((b) => b.id));
  let n = project.buckets.length + 1;
  while (ids.has(`bin-${n}`)) n++;
  return `bin-${n}`;
}

function freeName(project, stem) {
  const names = new Set(project.buckets.map((b) => b.name));
  let n = stem === "Bin" ? 1 : 2;
  while (names.has(`${stem} ${n}`)) n++;
  return `${stem} ${n}`;
}

export function addBin(project, cells, settings) {
  const bin = newBin(freeId(project), cells, project);
  bin.name = freeName(project, settings?.name.replace(/ \d+$/, "") || "Bin");
  if (settings) {
    for (const k of ["height_mm", "include_lip", "magnet_holes", "screw_holes", "only_corners_holes", "scoop", "reach", "wall_thickness_mm", "floor_thickness_mm", "corner_radius_mm"]) bin[k] = settings[k];
    bin.split = structuredClone(settings.split);
  }
  refit(project, bin);
  project.buckets.push(bin);
  return bin;
}

export function copyBin(project, bin) {
  const spot = nearestSpot(project, bin.cells_xy);
  return spot && addBin(project, shift(bin.cells_xy, ...spot), bin);
}

/** Remove a cell. Anything left disconnected becomes its own bin. */
export function eraseCell(project, x, y) {
  const bin = binAt(project, x, y);
  if (!bin) return false;
  const [first, ...rest] = cellGroups(bin.cells_xy.filter((c) => c[0] !== x || c[1] !== y));
  if (!first) {
    project.buckets = project.buckets.filter((b) => b !== bin);
    return true;
  }
  bin.cells_xy = first;
  refit(project, bin);
  for (const cells of rest) addBin(project, cells, bin);
  return true;
}

/** Add a free cell to a bin if they share an edge. */
export function growBin(project, bin, x, y) {
  const near = bin.cells_xy.some((c) => Math.abs(c[0] - x) + Math.abs(c[1] - y) === 1);
  if (!near || !cellsFree(project, [[x, y]])) return false;
  bin.cells_xy.push([x, y]);
  refit(project, bin);
  return true;
}

// Solid area of a bin as one rectangle per cell, outer edges moved to the body.
function areas(project, { cells_xy, base_cells: b, body_mm: m }) {
  const cell = project.grid.cell_mm;
  return cells_xy.map(([x, y]) => [
    x === b.x ? m.x : x * cell, y === b.y ? m.y : y * cell,
    x === b.x + b.w - 1 ? m.x + m.w : (x + 1) * cell, y === b.y + b.d - 1 ? m.y + m.d : (y + 1) * cell,
  ]);
}

const hit = (a, b) => a[0] < b[2] - EPS && b[0] < a[2] - EPS && a[1] < b[3] - EPS && b[1] < a[3] - EPS;

export function tooBigForBed({ printer }, bin) {
  return bin.body_mm.w > printer.bed_x_mm + EPS || bin.body_mm.d > printer.bed_y_mm + EPS;
}

export function isSplit(project, bin) {
  return tooBigForBed(project, bin) && !!bin.split?.enabled && bin.split.strategy === "naive";
}

/** Plain-language problems, worst first. `stop` marks ones that make a bad print. */
export function findProblems(project) {
  const { drawer, printer, grid } = project;
  const list = [];
  const say = (bin, stop, text) => list.push({ id: bin?.id, stop, text });
  const { cols, rows } = gridSize(project);
  if (!cols || !rows) say(null, true, `The drawer is smaller than one ${grid.cell_mm} mm cell.`);
  const solid = project.buckets.map((b) => areas(project, b));
  project.buckets.forEach((b, i) => {
    const m = b.body_mm;
    if (!cellsFree({ ...project, buckets: [] }, b.cells_xy) || m.x < -EPS || m.y < -EPS
      || m.x + m.w > drawer.width_mm + EPS || m.y + m.d > drawer.depth_mm + EPS) say(b, true, `${b.name} sticks out of the drawer.`);
    for (let j = i + 1; j < solid.length; j++) {
      if (solid[i].some((p) => solid[j].some((q) => hit(p, q)))) say(b, true, `${b.name} overlaps ${project.buckets[j].name}.`);
    }
    if (drawer.height_mm && b.height_mm > drawer.height_mm) say(b, false, `${b.name} is ${b.height_mm} mm tall. The drawer is ${drawer.height_mm} mm.`);
    if (b.height_mm > printer.bed_z_mm) say(b, true, `${b.name} is taller than your printer can print.`);
    if (tooBigForBed(project, b)) {
      if (!isSplit(project, b)) say(b, false, `${b.name} is bigger than your print bed.`);
      else try {
        splitAxisOnBaseCells({ baseStart: b.base_cells.x, baseCount: b.base_cells.w, bodyStart: m.x, bodySize: m.w, bedSize: printer.bed_x_mm, cell: grid.cell_mm });
        splitAxisOnBaseCells({ baseStart: b.base_cells.y, baseCount: b.base_cells.d, bodyStart: m.y, bodySize: m.d, bedSize: printer.bed_y_mm, cell: grid.cell_mm });
      } catch { say(b, true, `${b.name} can't be split to fit your print bed.`); }
    }
  });
  return list.sort((a, b) => b.stop - a.stop);
}

/** Baseplate pieces as column and row spans, in cells. */
export function plateSpans(project) {
  const { cols, rows } = gridSize(project);
  const { bed_x_mm: x, bed_y_mm: y } = project.printer;
  const cell = project.grid.cell_mm;
  return { xs: balancedBaseplateAxisCells(cols, x, cell) || [], ys: balancedBaseplateAxisCells(rows, y, cell) || [] };
}

export function stepHeight(mm, dir) {
  const units = dir > 0 ? Math.floor(mm / UNIT + 1e-6) + 1 : Math.ceil(mm / UNIT - 1e-6) - 1;
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, units * UNIT));
}

export function describeShape(bin) {
  const { w, d } = bin.base_cells;
  return isCellsRectangular(bin) ? `${w} × ${d}` : `${bin.cells_xy.length} cells`;
}

/**
 * An opened file keeps every bin the size it was saved. Bins that stop short of
 * the drawer edge count as switched off, so later edits don't widen them.
 */
export function keepSizes(project) {
  for (const b of project.buckets) {
    const spare = reachable(project, b);
    if (b.reach === undefined && (spare.x || spare.y) && !isReaching(project, b)) b.reach = false;
  }
  project.bin_gap_mm = BIN_GAP;
}

/** This browser's own drawer from v2's first hour, when bins had a 0.25 mm gap. */
export function updateFirstGap(project) {
  if (project.bin_gap_mm !== undefined) return;
  for (const b of project.buckets) {
    const old = [false, true].some((reach) => sameBody(b.body_mm, standardBody(project, b, 0.25, reach)));
    if (old) refit(project, b);
  }
  project.bin_gap_mm = BIN_GAP;
}

export function exampleProject(empty) {
  const project = structuredClone(empty);
  project.name = "Workshop drawer";
  const r = rectCells;
  for (const [name, cells, units] of [
    ["Drivers", r(0, 0, 5, 2), 6], ["Hex bits", r(5, 0, 2, 2), 3], ["Calipers", r(7, 0, 4, 2), 6],
    ["Tape and glue", [...r(0, 2, 4, 2), ...r(0, 4, 2, 2)], 6],
    ["M3", r(4, 2, 1, 1), 3], ["M4", r(5, 2, 1, 1), 3], ["M5", r(6, 2, 1, 1), 3], ["Washers", r(4, 3, 3, 1), 3],
    ["Pliers", r(7, 2, 4, 4), 6], ["Nuts", r(2, 4, 2, 2), 3], ["Inserts", r(4, 4, 3, 2), 3],
    ["Allen keys", r(0, 6, 4, 2), 6], ["Sandpaper", r(4, 6, 3, 4), 6], ["Batteries", r(7, 6, 4, 2), 6],
  ]) Object.assign(addBin(project, cells), { name, height_mm: units * UNIT });
  return project;
}
