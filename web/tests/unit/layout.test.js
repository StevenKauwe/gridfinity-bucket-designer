import { describe, expect, it } from "vitest";
import { defaultBucket, defaultProject } from "../../src/models.js";
import {
  addBin, addClearance, copyBin, eraseCell, exampleProject, findProblems, growBin, isReaching, moveBin, plateSpans,
  reachable, rectCells, refit, resizeBin, stepHeight, turnBin,
} from "../../v2/src/layout.js";

const drawer = () => defaultProject(); // 11 by 10 cells with 38 mm spare on the right
const taken = (p) => p.buckets.flatMap((b) => b.cells_xy.map((c) => c.join()));

describe("drawer layout", () => {
  it("the example fits with nothing overlapping", () => {
    const p = exampleProject(drawer());
    expect(p.buckets).toHaveLength(14);
    expect(new Set(taken(p)).size).toBe(taken(p).length);
    expect(findProblems(p)).toEqual([]);
  });

  it("an L and a bin in its notch are not reported as overlapping", () => {
    const p = drawer();
    addBin(p, [...rectCells(0, 0, 3, 1), ...rectCells(0, 1, 1, 2)]);
    addBin(p, rectCells(1, 1, 2, 2));
    expect(findProblems(p)).toEqual([]);
    p.buckets[1].body_mm.x -= 5;
    expect(findProblems(p)).toMatchObject([{ stop: true, text: "Bin 1 overlaps Bin 2." }]);
  });

  it("reaching the edge uses the gap, and moving away gives it back", () => {
    const p = drawer(), b = addBin(p, rectCells(9, 0, 2, 2));
    expect(reachable(p, b)).toEqual({ x: 38, y: 0 });
    refit(p, b, true);
    expect(b.body_mm.x + b.body_mm.w).toBe(499.75);
    expect(findProblems(p)).toEqual([]);
    moveBin(p, b, 0, 3);
    expect(isReaching(p, b)).toBe(true);
    moveBin(p, b, -1, 0);
    expect(b.body_mm.w).toBe(83.5);
  });

  it("erasing the middle leaves two bins with the same settings", () => {
    const p = drawer(), b = addBin(p, rectCells(0, 0, 3, 1));
    b.height_mm = 21;
    eraseCell(p, 1, 0);
    expect(p.buckets.map((x) => [x.base_cells.x, x.base_cells.w, x.height_mm])).toEqual([[0, 1, 21], [2, 1, 21]]);
    eraseCell(p, 0, 0);
    expect(p.buckets).toHaveLength(1);
  });

  it("grows only into free cells that touch the bin", () => {
    const p = drawer(), b = addBin(p, [[0, 0]]);
    addBin(p, [[1, 0]]);
    expect(growBin(p, b, 1, 0)).toBe(false);
    expect(growBin(p, b, 1, 1)).toBe(false);
    expect(growBin(p, b, 0, 1)).toBe(true);
  });

  it("resizes toward free space and refuses when boxed in", () => {
    const p = drawer(), b = addBin(p, rectCells(10, 0, 1, 1));
    expect(resizeBin(p, b, 2, 1)).toBe(true);
    expect(b.base_cells).toEqual({ x: 9, y: 0, w: 2, d: 1 });
    addBin(p, [[8, 0]]);
    expect(resizeBin(p, b, 3, 1)).toBe(false);
  });

  it("turns and copies into free space, never on top of a bin", () => {
    const p = drawer(), b = addBin(p, rectCells(0, 9, 3, 1));
    expect(turnBin(p, b)).toBe(true);
    copyBin(p, b);
    expect(new Set(taken(p)).size).toBe(6);
    expect(findProblems(p)).toEqual([]);
    const full = drawer(), all = addBin(full, rectCells(0, 0, 11, 10));
    expect(turnBin(full, all)).toBe(false);
    expect(copyBin(full, all)).toBeNull();
  });

  it("gives bins from the first site clearance but keeps custom sizes", () => {
    const p = drawer();
    p.buckets = [defaultBucket("a", { x: 0, y: 0, w: 1, d: 1 }, { x: 0, y: 0, w: 42, d: 42 }), defaultBucket("b", { x: 2, y: 0, w: 1, d: 1 }, { x: 84, y: 0, w: 50, d: 42 })];
    expect(addClearance(p)).toBe(1);
    expect(p.buckets.map((b) => b.body_mm.w)).toEqual([41.5, 50]);
  });

  it("steps height in whole units and splits the baseplate", () => {
    expect([stepHeight(42, 1), stepHeight(45, 1), stepHeight(45, -1), stepHeight(14, -1)]).toEqual([49, 49, 42, 14]);
    expect(plateSpans(drawer())).toEqual({ xs: [6, 5], ys: [5, 5] });
  });
});
