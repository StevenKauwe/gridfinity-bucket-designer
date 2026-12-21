import { describe, expect, it } from "vitest";
import { naiveSplitBucket, balancedBaseplateAxisCells } from "../../src/split.js";
import { defaultProject, defaultBucket } from "../../src/models.js";

function project() {
  return defaultProject();
}

function bucket(id, baseW, bodyW, bodyD = 42) {
  const b = defaultBucket(
    id,
    { x: 0, y: 0, w: baseW, d: 1 },
    { x: 0, y: 0, w: bodyW, d: bodyD },
  );
  b.split.enabled = true;
  b.split.strategy = "naive";
  return b;
}

describe("naiveSplitBucket", () => {
  it("splits 8-cell into 6+2 for 256mm bed", () => {
    const p = project();
    const b = bucket("wide", 8, 320, 42);
    const parts = naiveSplitBucket(b, p);
    expect(parts.map((x) => x.id)).toEqual(["wide_part-1-1", "wide_part-1-2"]);
    expect(parts.map((x) => x.base_cells.w)).toEqual([6, 2]);
    expect(parts.map((x) => x.base_cells.x)).toEqual([0, 6]);
    expect(parts.map((x) => x.body_mm.x)).toEqual([0, 252]);
    expect(parts.map((x) => x.body_mm.w)).toEqual([252, 68]);
    for (const part of parts) expect(part.body_mm.w).toBeLessThanOrEqual(p.printer.bed_x_mm);
  });

  it("preserves partial edge overhang on the far side only", () => {
    const parts = naiveSplitBucket(bucket("edge", 7, 285, 42), project());
    expect(parts.map((p) => p.base_cells.w)).toEqual([6, 1]);
    // Seams are contiguous.
    expect(parts[0].body_mm.x + parts[0].body_mm.w).toBe(parts[1].body_mm.x);
    // Far edge keeps the overhang.
    expect(parts[1].body_mm.x + parts[1].body_mm.w).toBe(285);
  });

  it("returns single bucket when split not needed", () => {
    const parts = naiveSplitBucket(bucket("ok", 2, 84, 42), project());
    expect(parts.length).toBe(1);
    expect(parts[0].id).toBe("ok");
  });

  it("split parts carry parent geometry and cut box for sealed cuts", () => {
    const b = bucket("wide", 8, 336, 42);
    const parts = naiveSplitBucket(b, project());
    expect(parts[0].parent_body_mm).toEqual(b.body_mm);
    expect(parts[0].parent_base_cells).toEqual(b.base_cells);
    expect(parts[0].cut_box_mm).toEqual([0, 0, 252, 42]);
    expect(parts[1].cut_box_mm).toEqual([252, 0, 336, 42]);
  });
});

describe("balancedBaseplateAxisCells", () => {
  it("uses large repeated spans when possible", () => {
    expect(balancedBaseplateAxisCells(15, 256, 42)).toEqual([5, 5, 5]);
    expect(balancedBaseplateAxisCells(11, 256, 42)).toEqual([6, 5]);
    expect(balancedBaseplateAxisCells(10, 256, 42)).toEqual([5, 5]);
  });

  it("returns a single span when plate fits", () => {
    expect(balancedBaseplateAxisCells(3, 256, 42)).toEqual([3]);
  });
});

// Independent small-case oracle: score every legal axis plan with the
// previous planner's ordering, without assuming an even split.
function exhaustiveBalancedPlan(total, limit) {
  const slots = Math.ceil(total / limit);
  let best = null;
  let bestRank = null;
  function visit(prefix, remaining) {
    if (prefix.length === slots) {
      if (remaining !== 0) return;
      const min = Math.min(...prefix);
      const rank = [new Set(prefix).size, -min, Math.max(...prefix) - min, ...prefix.map((v) => -v)];
      const diff = bestRank && rank.findIndex((v, i) => v !== bestRank[i]);
      if (!bestRank || (diff !== -1 && rank[diff] < bestRank[diff])) {
        best = prefix;
        bestRank = rank;
      }
      return;
    }
    const left = slots - prefix.length - 1;
    for (let cells = 1; cells <= limit; cells++) {
      if (remaining - cells >= left && remaining - cells <= left * limit) {
        visit([...prefix, cells], remaining - cells);
      }
    }
  }
  visit([], total);
  return best;
}

describe("direct baseplate plan parity", () => {
  it("produces the exact old winner for 576 small plans", () => {
    for (let limit = 1; limit <= 12; limit++) {
      for (let total = 1; total <= 48; total++) {
        expect(balancedBaseplateAxisCells(total, limit * 42, 42), `${total} cells, limit ${limit}`)
          .toEqual(exhaustiveBalancedPlan(total, limit));
      }
    }
  });

  it("retains fractional bed rounding and the one-cell floor", () => {
    expect(balancedBaseplateAxisCells(11, 251.99, 42)).toEqual([4, 4, 3]);
    expect(balancedBaseplateAxisCells(11, 252, 42)).toEqual([6, 5]);
    expect(balancedBaseplateAxisCells(3, 41.99, 42)).toEqual([1, 1, 1]);
    expect(balancedBaseplateAxisCells(0, 256, 42)).toEqual([]);
  });

  it("handles a long axis with a combinatorially large old search space", () => {
    const spans = balancedBaseplateAxisCells(1501, 360, 12);
    expect(spans).toEqual([...Array(22).fill(30), ...Array(29).fill(29)]);
  });
});
