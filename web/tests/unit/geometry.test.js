import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import Module from "../../v2/vendor/manifold/manifold.js";
import { defaultProject } from "../../src/models.js";
import { fittedBody, newBin } from "../../v2/src/bins.js";
import { LIP_H, binPieces, buildBaseplate, buildBin, cellGroups, stlBytes, trackObjects, trianglePositions } from "../../v2/src/geometry.js";

let wasm;
beforeAll(async () => { wasm = await Module(); wasm.setup(); });

const project = defaultProject();
const rect = (x, y, w, d) => Array.from({ length: w * d }, (_, i) => [x + (i % w), y + Math.floor(i / w)]);
const bin = (cells, extra = {}) => ({ ...newBin("bin", cells, project), ...extra });
const L = [...rect(0, 2, 4, 2), ...rect(0, 4, 2, 2)];
const overlap = (a, b) => a.intersect(b).volume();

function readStl(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ids = new Map(), verts = [], tris = [];
  for (let i = 0; i < view.getUint32(80, true); i++) {
    const tri = [0, 1, 2].map((j) => {
      const p = [0, 4, 8].map((k) => view.getFloat32(84 + i * 50 + 12 + j * 12 + k, true));
      const id = p.join();
      if (!ids.has(id)) { ids.set(id, verts.length / 3); verts.push(...p); }
      return ids.get(id);
    });
    if (new Set(tri).size === 3) tris.push(...tri);
  }
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris) });
  mesh.merge();
  return new wasm.Manifold(mesh);
}

describe("matches the OpenSCAD library", () => {
  it.each(["default", "plain", "screw", "scoop", "over", "low"])("%s", (name) => {
    const at = new URL(`../fixtures/openscad/${name}`, import.meta.url);
    const reference = readStl(gunzipSync(readFileSync(`${at.pathname}.stl.gz`)));
    const b = JSON.parse(readFileSync(`${at.pathname}.json`));
    const ours = buildBin(wasm, b, 42)[0].translate([-b.body_mm.x, b.body_mm.y + b.body_mm.d, 0]);
    const missing = reference.subtract(ours).volume(), extra = ours.subtract(reference).volume();
    expect((missing + extra) / reference.volume()).toBeLessThan(0.007);
    const a = reference.boundingBox(), c = ours.boundingBox();
    for (const side of ["min", "max"]) for (const i of [0, 1, 2]) expect(Math.abs(a[side][i] - c[side][i])).toBeLessThan(0.03);
  });

  it("plain baseplate keeps its size and sockets", () => {
    const plate = buildBaseplate(wasm, 2, 3, 42);
    expect(plate.genus()).toBe(6);
    expect(plate.boundingBox().max).toEqual([84, 126, 5]);
  });
});

describe("any joined shape", () => {
  const shapes = {
    L, T: [...rect(0, 0, 3, 1), [1, 1]], U: [[0, 0], [0, 1], [1, 1], [2, 1], [2, 0]],
    S: [[0, 0], [1, 0], [1, 1], [2, 1]], ring: rect(0, 0, 3, 3).filter(([x, y]) => x !== 1 || y !== 1),
    pinch: rect(0, 0, 4, 4).filter(([x, y]) => !(x === 1 && y === 1) && !(x === 2 && y === 2)),
  };
  const options = {
    plain: {}, holes: { magnet_holes: true, screw_holes: true }, corners: { magnet_holes: true, only_corners_holes: true },
    scoop: { scoop: 1 }, open: { include_lip: false }, low: { height_mm: 14 },
  };
  for (const [s, cells] of Object.entries(shapes)) for (const [o, extra] of Object.entries(options)) {
    it(`${s}, ${o}: one sound solid`, () => {
      const b = bin(cells, extra);
      const [solid, ...rest] = buildBin(wasm, b, 42);
      expect(rest).toHaveLength(0);
      expect(solid.status()).toBe("NoError");
      expect(solid.decompose()).toHaveLength(1);
      const stl = stlBytes(trianglePositions(solid, true));
      const again = readStl(stl);
      expect(again.status()).toBe("NoError");
      expect(again.volume()).toBeCloseTo(solid.volume(), -1);
      const { min, max } = solid.boundingBox();
      expect(max[0] - min[0]).toBeCloseTo(b.body_mm.w, 2);
      expect(max[1] - min[1]).toBeCloseTo(b.body_mm.d, 2);
      expect(max[2]).toBeCloseTo(b.height_mm, 2);
    });
  }

  it("is the way round it was drawn, not a mirror image", () => {
    const [solid] = buildBin(wasm, bin(L), 42);
    const cell = (x, y) => wasm.Manifold.cube([30, 30, 60]).translate([x * 42 + 6, -(y + 1) * 42 + 6, 0]);
    expect(overlap(solid, cell(0, 5))).toBeGreaterThan(1000);
    expect(overlap(solid, cell(3, 5))).toBe(0);
  });

  it("puts an overhang on the edges where it was drawn", () => {
    const b = bin(rect(10, 9, 1, 1));
    b.body_mm = { ...b.body_mm, w: 79, d: 60 };
    const { min, max } = buildBin(wasm, b, 42)[0].boundingBox();
    expect([min[0], max[0], -max[1], -min[1]].map((v) => +v.toFixed(2))).toEqual([420.1, 499.1, 378.1, 438.1]);
  });

  it("makes separate parts from cells that touch only at a corner", () => {
    expect(cellGroups([[0, 0], [1, 1]])).toHaveLength(2);
    expect(buildBin(wasm, bin([[0, 0], [1, 1]]), 42)).toHaveLength(2);
  });

  it("sits in the baseplate, stacks, and clears a bin in its notch", () => {
    const b = bin(L);
    const [solid] = buildBin(wasm, b, 42);
    const plate = buildBaseplate(wasm, 6, 6, 42).translate([0, -252, 0]);
    // As in the OpenSCAD library, the floor rests on the 0.25 mm ridge tips between sockets.
    expect(overlap(solid.translate([0, 0, 0.26]), plate)).toBeLessThan(0.01);
    expect(overlap(solid.translate([0.6, 0, 0.26]), plate)).toBeGreaterThan(1);
    expect(overlap(solid, solid.translate([0, 0, b.height_mm - LIP_H]))).toBeLessThan(0.01);
    const [notch] = buildBin(wasm, bin(rect(2, 4, 2, 2)), 42);
    expect(solid.minGap(notch, 2)).toBeCloseTo(0.2, 2);
  });
});

describe("splitting for the print bed", () => {
  const size = (s) => { const { min, max } = s.boundingBox(); return max.map((v, i) => +(v - min[i]).toFixed(2)); };
  // Area that would print over thin air: faces flatter than 45 degrees, looking down, above the bed.
  const unsupported = (solid) => {
    const p = trianglePositions(solid);
    let area = 0;
    for (let i = 0; i < p.length; i += 9) {
      const [ax, ay, az, bx, by, bz] = [3, 4, 5, 6, 7, 8].map((k) => p[i + k] - p[i + (k % 3)]);
      const n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx], len = Math.hypot(...n);
      if (len > 1e-9 && n[2] / len < -0.72 && p[i + 2] > 0.1) area += len / 2;
    }
    return area;
  };
  const cases = {
    "5 by 7": [rect(0, 0, 5, 7), {}, 2], wide: [rect(0, 0, 8, 2), {}, 2], L: [[...rect(0, 0, 8, 2), ...rect(0, 2, 2, 6)], {}, 3],
    "both ways, scoop": [rect(0, 0, 7, 7), { scoop: 1 }, 4], "no lip": [rect(0, 0, 3, 8), { include_lip: false }, 2],
    low: [rect(0, 0, 2, 7), { height_mm: 21 }, 2], lowest: [rect(0, 0, 2, 7), { height_mm: 14 }, 2],
    "no spare room": [rect(0, 0, 2, 12), {}, 2], "three long": [rect(0, 0, 2, 13), {}, 3], holes: [rect(0, 0, 7, 1), { magnet_holes: true, screw_holes: true }, 2],
  };
  for (const [name, [cells, extra, count]] of Object.entries(cases)) {
    it(`${name}: pieces fit the bed and each other`, () => {
      const b = bin(cells, extra);
      const whole = buildBin(wasm, b, 42)[0], pieces = binPieces(wasm, b, project);
      expect(pieces).toHaveLength(count);
      for (const p of pieces) {
        expect(p.status()).toBe("NoError");
        expect(Math.max(...size(p).slice(0, 2))).toBeLessThanOrEqual(256);
      }
      for (let i = 0; i < pieces.length; i++) for (let j = 0; j < i; j++) expect(overlap(pieces[i], pieces[j])).toBeLessThan(0.01);
      const all = wasm.Manifold.union(pieces);
      expect(size(all)).toEqual(size(whole));
      // Only glue gaps are missing, and only the tabs are added, above the floor.
      expect(whole.subtract(all).volume()).toBeLessThan(0.004 * whole.volume());
      expect(overlap(all.subtract(whole), wasm.Manifold.cube([2000, 2000, 107], true).translate([0, 0, -46.61]))).toBeLessThan(0.01);
      expect(pieces.reduce((sum, p) => sum + unsupported(p), 0)).toBeLessThan(unsupported(whole) + 1);
    });
  }

  it("the smaller piece slides in along the cut and cannot lift out", () => {
    const [big, small] = binPieces(wasm, bin(rect(0, 0, 5, 7)), project);
    expect(size(big)).toEqual([209.8, 251.9, 42]);
    expect(size(small)).toEqual([209.8, 51.9, 42]);
    for (let d = 0; d <= 12; d += 1) expect(overlap(big, small.translate([0, -d, 0]))).toBeLessThan(0.01);
    for (const move of [[0, 0, 0.5], [0, 0, -0.5], [0.5, 0, 0], [-0.5, 0, 0]]) expect(overlap(big, small.translate(move))).toBeGreaterThan(0.1);
  });

  it("a glued bin still sits in the baseplate and stacks", () => {
    const b = bin(rect(0, 0, 2, 7)), all = wasm.Manifold.union(binPieces(wasm, b, project));
    const plate = buildBaseplate(wasm, 2, 7, 42).translate([0, -7 * 42, -0.26]);
    expect(overlap(all, plate)).toBeLessThan(0.5);
    expect(overlap(all, all.translate([0, 0, b.height_mm - LIP_H]))).toBeLessThan(0.5);
  });
});

it("new bins leave clearance on every side", () => {
  expect(fittedBody({ x: 1, y: 0, w: 2, d: 1 }, project.grid)).toEqual({ x: 42.1, y: 0.1, w: 83.8, d: 41.8 });
});

it("frees what each job builds", async () => {
  const own = await Module();
  own.setup();
  const free = trackObjects(own);
  const b = bin(L, { magnet_holes: true, scoop: 1 });
  let solids;
  const job = () => { solids = binPieces(own, b, project); return free(); };
  const made = job();
  expect(made).toBeGreaterThan(10);
  expect(job()).toBe(made);
  expect(free()).toBe(0);
  expect(() => solids[0].volume()).toThrow();
});
