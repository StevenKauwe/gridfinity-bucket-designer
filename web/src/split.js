// Where bins and baseplates are cut to fit the print bed.

export function splitAxisOnBaseCells({ baseStart, baseCount, bodyStart, bodySize, bedSize, cell }) {
  if (baseCount <= 0) {
    throw new Error("Naive split requires at least one base cell per axis");
  }
  const maxCells = Math.max(1, Math.floor(bedSize / cell));
  const bodyEnd = bodyStart + bodySize;
  const ranges = [];
  let cursor = baseStart;
  const baseEnd = baseStart + baseCount;

  while (cursor < baseEnd) {
    const remaining = baseEnd - cursor;
    let chosen = null;
    for (let cells = Math.min(maxCells, remaining); cells >= 1; cells--) {
      const nextCursor = cursor + cells;
      const partBodyStart = cursor === baseStart ? bodyStart : cursor * cell;
      const partBodyEnd = nextCursor === baseEnd ? bodyEnd : nextCursor * cell;
      const partBodySize = partBodyEnd - partBodyStart;
      if (partBodySize <= bedSize) {
        chosen = { cells, partBodyStart, partBodySize };
        break;
      }
    }
    if (!chosen) {
      throw new Error(
        "Naive split cannot fit this bucket while keeping seams on base-cell boundaries",
      );
    }
    ranges.push([cursor, chosen.cells, chosen.partBodyStart, chosen.partBodySize]);
    cursor += chosen.cells;
  }
  return ranges;
}

export function balancedBaseplateAxisCells(totalCells, bedSize, cell) {
  const maxCells = Math.max(1, Math.floor(bedSize / cell));
  const spanCount = Math.ceil(totalCells / maxCells);
  if (spanCount === 0 && totalCells === 0) return [];
  if (!Number.isSafeInteger(totalCells) || !(spanCount > 0)) return undefined;

  // The minimum number of spans is fixed. With that many spans, equal
  // lengths win if possible; otherwise two distinct lengths are necessary.
  // Floor/ceil of the average fit the bed, maximize the shortest length,
  // and have the smallest possible spread. Put longer spans first to keep
  // the original lexicographic tie-break. Only the winning plan is allocated.
  const short = Math.floor(totalCells / spanCount);
  const longCount = totalCells % spanCount;
  return new Array(spanCount).fill(short).fill(short + 1, 0, longCount);
}
