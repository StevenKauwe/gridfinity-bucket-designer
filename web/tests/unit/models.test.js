import { describe, expect, it } from "vitest";
import { defaultBucket, recomputeBoundsFromCells, rotateBucketCells90, translateBucketCells } from "../../src/models.js";

const asymmetric = () => defaultBucket("asymmetric",
  { x: 3, y: 2, w: 2, d: 1 }, { x: 123.75, y: 86.5, w: 89.5, d: 39.25 });

describe("fitted bucket transforms", () => {
  it("translates the body by the same distance as its cells on a non-default grid", () => {
    const b = defaultBucket("fit",
      { x: 1, y: 2, w: 2, d: 1 }, { x: 33.25, y: 70.5, w: 72.5, d: 33.75 });
    const before = structuredClone(b);
    translateBucketCells(b, 2, -1, 35);
    expect(b.cells_xy).toEqual([[3, 1], [4, 1]]);
    expect(b.base_cells).toEqual({ x: 3, y: 1, w: 2, d: 1 });
    expect(b.body_mm).toEqual({ x: 103.25, y: 35.5, w: 72.5, d: 33.75 });
    translateBucketCells(b, -2, 1, 35);
    expect(b).toEqual(before);
  });

  it("rotates asymmetric insets and overhangs with the anchored base in either direction", () => {
    const b = asymmetric();
    const before = structuredClone(b);
    rotateBucketCells90(b, 42, 1);
    expect(b.base_cells).toEqual({ x: 3, y: 2, w: 1, d: 2 });
    expect(b.cells_xy).toEqual([[3, 2], [3, 3]]);
    expect(b.body_mm).toEqual({ x: 126.25, y: 81.75, w: 39.25, d: 89.5 });
    rotateBucketCells90(b, 42, -1);
    expect(b).toEqual(before);
    rotateBucketCells90(b, 42, -1);
    expect(b.cells_xy).toEqual([[3, 3], [3, 2]]);
    expect(b.body_mm).toEqual({ x: 128.5, y: 80.75, w: 39.25, d: 89.5 });
    rotateBucketCells90(b, 42, 1);
    expect(b).toEqual(before);
  });

  it("four quarter-turns preserve the same fit and placement", () => {
    const b = asymmetric();
    const before = structuredClone(b);
    for (let i = 0; i < 4; i++) rotateBucketCells90(b, 42, 1);
    expect(b).toEqual(before);
  });

  it("keeps deliberate cell-topology rebuilds snapped to the new grid bounds", () => {
    const b = asymmetric();
    b.cells_xy.pop();
    recomputeBoundsFromCells(b, 42);
    expect(b.base_cells).toEqual({ x: 3, y: 2, w: 1, d: 1 });
    expect(b.body_mm).toEqual({ x: 126, y: 84, w: 42, d: 42 });
  });
});
