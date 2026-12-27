import { describe, expect, it } from "vitest";
import { balancedBaseplateAxisCells, splitAxisOnBaseCells } from "../../src/split.js";

describe("splitAxisOnBaseCells", () => {
  const split = (baseCount, bodySize) => splitAxisOnBaseCells({ baseStart: 0, baseCount, bodyStart: 0, bodySize, bedSize: 256, cell: 42 });
  it("cuts on cell lines and fits the bed", () => {
    expect(split(8, 320)).toEqual([[0, 6, 0, 252], [6, 2, 252, 68]]);
    expect(split(2, 84)).toEqual([[0, 2, 0, 84]]);
  });
  it("keeps an overhang on the far side", () => {
    expect(split(7, 285)).toEqual([[0, 6, 0, 252], [6, 1, 252, 33]]);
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
