import { expect, it } from "vitest";
import { optimize } from "../../src/packing.js";

const distance = (a, b) => Math.max(a.x - b.right, b.x - a.right, a.y - b.top, b.y - a.top);
const elbow = { size: [200, 160], footprint: [
  { x: 0, y: 0, right: 200, top: 65 }, { x: 0, y: 65, right: 48, top: 160 },
] };

it("shows the opening even when the original rectangular placement wins", () => {
  const plan = optimize([elbow], 256, 256);
  expect(plan).toMatchObject({ baseline: 1, plates: 1 });
  expect(plan.spots[0].boxes).toHaveLength(2);
});

it("interlocks two concave pieces and respects the printer's excluded corner", () => {
  for (const exclude of [[], [{ x: 0, y: 0, right: 18, top: 24 }]]) {
    const plan = optimize([{ ...elbow, count: 2 }], 256, 256, exclude);
    expect(plan).toMatchObject({ baseline: 2, plates: 1 });
    const [a, b] = plan.spots;
    expect(Math.abs(a.turn - b.turn)).toBe(2);
    for (const r of a.boxes) for (const s of b.boxes) expect(distance(r, s)).toBeGreaterThanOrEqual(6);
    for (const r of [...a.boxes, ...b.boxes]) {
      expect(Math.min(r.x, r.y, 256 - r.top, 256 - r.right)).toBeGreaterThanOrEqual(2);
      for (const s of exclude) expect(distance(r, s)).toBeGreaterThanOrEqual(1);
    }
  }
});

it("improves rectangular packing too, independently of nesting or splitting", () => {
  const pieces = [{ size: [41.8, 209.8], count: 3 }, { size: [209.8, 167.8] }, { size: [167.8, 125.8] }];
  expect(optimize(pieces, 256, 256)).toMatchObject({ baseline: 3, plates: 2 });
});

it("uses the fitted orientation to reserve edge clearance on a narrow bed", () => {
  // This bin fits only turned; swapping either pair of axes must not change feasibility.
  for (const [size, width, depth] of [
    [[83.8, 209.8], 210, 85], [[209.8, 83.8], 85, 210], [[84, 210], 210, 84],
  ]) {
    const placed = optimize([{ size }], width, depth);
    expect(placed.plates).toBe(1);
    expect(placed.spots[0].turn % 2).toBe(1);
    const [r] = placed.spots[0].boxes;
    expect(r.x).toBeCloseTo((width - size[1]) / 2, 8);
    expect(r.y).toBeCloseTo((depth - size[0]) / 2, 8);
    expect(r.right).toBeCloseTo(width - r.x, 8);
    expect(r.top).toBeCloseTo(depth - r.y, 8);
  }
  const corner = { x: 0, y: 0, right: 8, top: 8 };
  const pair = optimize([{ size: [83.8, 209.8], count: 2 }], 210, 195, [corner]);
  expect(pair.plates).toBe(1);
  const boxes = pair.spots.map((spot) => spot.boxes[0]);
  expect(distance(...boxes)).toBeGreaterThanOrEqual(6 - 1e-6);
  for (const box of boxes) expect(distance(box, corner)).toBeGreaterThanOrEqual(1 - 1e-6);

  const bin = [{ size: [83.8, 209.8] }];
  expect(() => optimize(bin, 209, 85)).toThrow(/won't fit/);
  expect(() => optimize(bin, 210, 85, [{ x: 80, y: 30, right: 90, top: 40 }])).toThrow(/won't fit/);
});

it("keeps every tile and seam count, even with mixed shapes and turns", () => {
  let seed = 1227;
  const dimension = () => 1 + (seed = seed * 16807 % 2147483647) % 5;
  const base = { xs: [4, 4], ys: [5, 4], cell: 42, bedX: 256, bedY: 256 };
  for (let run = 0; run < 20; run++) {
    const pieces = [elbow, elbow, ...Array.from({ length: 9 }, () => ({ size: [dimension() * 42, dimension() * 42] }))];
    const plan = optimize(pieces, 256, 256, [], base);
    expect(plan.plates).toBeLessThanOrEqual(plan.baseline);
    expect(plan.spots).toHaveLength(pieces.length + 4);
    expect(plan.spans.xs.reduce((a, b) => a + b)).toBe(8);
    expect(plan.spans.ys.reduce((a, b) => a + b)).toBe(9);
    expect(Math.max(...plan.spans.xs, ...plan.spans.ys)).toBeLessThanOrEqual(6);
    for (const [i, item] of plan.spots.entries()) for (const a of item.boxes) {
      expect(Math.min(a.x, a.y, 256 - a.right, 256 - a.top)).toBeGreaterThan(1.999);
      for (const previous of plan.spots.slice(0, i)) {
        if (previous.plate === item.plate) for (const b of previous.boxes) expect(distance(a, b)).toBeGreaterThan(5.999);
      }
    }
  }
});
