import { describe, expect, it } from "vitest";
import { defaultBucket, defaultProject } from "../../src/models.js";
import {
  addBin, copyBin, eraseCell, exampleProject, findProblems, growBin, isReaching, keepSizes, moveBin, plateSpans,
  reachable, rectCells, refit, resizeBin, stepHeight, turnBin, updateFirstGap,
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

  it("new bins are 0.1 mm smaller on each side", () => {
    const p = drawer(), b = addBin(p, rectCells(1, 1, 1, 1));
    for (const [k, v] of Object.entries({ x: 42.1, y: 42.1, w: 41.8, d: 41.8 })) expect(b.body_mm[k]).toBeCloseTo(v, 6);
  });

  it("bins reach the drawer edge by default, and moving away gives it back", () => {
    const p = drawer(), b = addBin(p, rectCells(9, 0, 2, 2));
    expect(reachable(p, b)).toEqual({ x: 38, y: 0 });
    expect(b.body_mm.x + b.body_mm.w).toBeCloseTo(499.9, 6);
    expect(findProblems(p)).toEqual([]);
    moveBin(p, b, 0, 3);
    expect(isReaching(p, b)).toBe(true);
    moveBin(p, b, -1, 0);
    expect(b.body_mm.w).toBeCloseTo(83.8, 6);
    moveBin(p, b, 1, 0);
    expect(isReaching(p, b)).toBe(true);
    b.reach = false;
    refit(p, b);
    moveBin(p, b, 0, 1);
    resizeBin(p, b, 2, 3);
    expect(isReaching(p, b)).toBe(false);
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

  it("an opened file keeps every size, and later moves don't change it", () => {
    const p = drawer();
    p.buckets = [[0, 0, 42], [2, 84, 50], [10, 420, 42], [9, 378.25, 41.5]].map(([x, at, w], i) =>
      defaultBucket(`b${i}`, { x, y: i, w: 1, d: 1 }, { x: at, y: i * 42, w, d: 42 }));
    keepSizes(p);
    expect(p.buckets.map((b) => b.body_mm.w)).toEqual([42, 50, 42, 41.5]);
    moveBin(p, p.buckets[0], 1, 5);
    expect(p.buckets[0].body_mm).toEqual({ x: 42, y: 210, w: 42, d: 42 });
    expect(p.buckets[2].reach).toBe(false);
  });

  it("this browser's drawer from the first version of v2 gets the new gap once", () => {
    const p = drawer(), at = (id, x, w, extra = 0) => defaultBucket(id, { x, y: 0, w, d: 1 }, { x: x * 42 + 0.25, y: 0.25, w: w * 42 - 0.5 + extra, d: 41.5 });
    p.buckets = [at("a", 0, 2), at("b", 10, 1), at("c", 4, 1, 5)];
    updateFirstGap(p);
    expect(p.buckets.map((b) => +b.body_mm.w.toFixed(6))).toEqual([83.8, 79.8, 46.5]);
    p.buckets[0].body_mm.w = 83.5;
    updateFirstGap(p);
    expect(p.buckets[0].body_mm.w).toBe(83.5);
  });

  it("steps height in whole units and splits the baseplate", () => {
    expect([stepHeight(42, 1), stepHeight(45, 1), stepHeight(45, -1), stepHeight(14, -1)]).toEqual([49, 49, 42, 14]);
    expect(plateSpans(drawer())).toEqual({ xs: [6, 5], ys: [5, 5] });
  });
});
