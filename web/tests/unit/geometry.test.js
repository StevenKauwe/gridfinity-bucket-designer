import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import Module from "../../vendor/manifold/manifold.js";
import { defaultProject } from "../../src/models.js";
import { fittedBody, newBin } from "../../src/bins.js";
import { bambuFiles, layOut, planPlates, readSettings, stockSettings } from "../../src/bambu.js";
import { ASSEMBLY, assembly, LIP_H, binParts, binPieces, buildBaseplate, buildBin, cellGroups, joinLimit, plateObject, projectObjects, stlBytes, trackObjects, trianglePositions } from "../../src/geometry.js";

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
    // The legacy extended OpenSCAD fixture has flat, vertically cropped feet.
    // Its upper shell is still the oracle; the corrected lower taper has its
    // own independent section and stacking tests in extended-stacking.test.js.
    const upper = name === "over" ? wasm.Manifold.cube([2000,2000,100], true).translate([0,0,54.77]) : null;
    const aMatch = upper ? reference.intersect(upper) : reference;
    const bMatch = upper ? ours.intersect(upper) : ours;
    const missing = aMatch.subtract(bMatch).volume(), extra = bMatch.subtract(aMatch).volume();
    // Keep the original absolute error allowance (0.7% of the full fixture).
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
  const union = (list) => wasm.Manifold.union(list);
  // Islands that would start in mid-air: layer outlines with nothing under them.
  const floating = (solid) => {
    const top = solid.boundingBox().max[2];
    let n = 0;
    for (let z = 0.3; z < top; z += 0.2) {
      const below = solid.slice(z - 0.2).offset(0.3, "Round", 2, 16);
      n += solid.slice(z).decompose().filter((p) => p.area() > 0.02 && p.intersect(below).area() < 0.01).length;
    }
    return n;
  };
  const cases = {
    "5 by 7": [rect(0, 0, 5, 7), {}, 2], wide: [rect(0, 0, 8, 2), {}, 2], L: [[...rect(0, 0, 8, 2), ...rect(0, 2, 2, 6)], {}, 3],
    "both ways, scoop": [rect(0, 0, 7, 7), { scoop: 1 }, 4], "no lip": [rect(0, 0, 3, 8), { include_lip: false }, 2],
    low: [rect(0, 0, 2, 7), { height_mm: 21 }, 2], lowest: [rect(0, 0, 2, 7), { height_mm: 14 }, 2],
    "no spare room": [rect(0, 0, 2, 12), {}, 2], "three long": [rect(0, 0, 2, 13), {}, 3], holes: [rect(0, 0, 7, 1), { magnet_holes: true, screw_holes: true }, 2],
  };
  for (const [name, [cells, extra, count]] of Object.entries(cases)) {
    it(`${name}: parts fit the bed, each other and the drawer`, () => {
      const b = bin(cells, extra);
      const whole = buildBin(wasm, b, 42)[0], { pieces, loose } = binParts(wasm, b, project);
      expect(pieces).toHaveLength(count);
      for (const p of pieces) {
        expect(p.status()).toBe("NoError");
        expect(Math.max(...size(p).slice(0, 2))).toBeLessThanOrEqual(256);
        expect(floating(p)).toBe(0);
      }
      const parts = [...pieces, ...loose.map((l) => l.solid)];
      // The physically tested snap shoulder intentionally compresses as it seats.
      // Bound the rigid preview interference to the floor-level catch; every other
      // surface must clear. This is not a claim about printed material force.
      for (let i = 0; i < parts.length; i++) for (let j = 0; j < i; j++) {
        const key = loose[i - pieces.length], hit = parts[i].intersect(parts[j]);
        if (key?.rail?.lock === "single-tooth" && j < pieces.length && hit.volume() > 0.01) {
          expect(hit.volume()).toBeLessThan(0.5);
          expect(hit.boundingBox().max[2]).toBeLessThanOrEqual(7.01);
        } else expect(hit.volume()).toBeLessThan(0.01);
      }
      // The outside, and so the baseplate and stacking, stay as they were.
      // Holes right beside a cut are left out, so compare with a bin that has none.
      const plain = buildBin(wasm, { ...b, magnet_holes: false, screw_holes: false }, 42)[0];
      const all = union(parts), { min, max } = whole.boundingBox();
      expect(size(all)).toEqual(size(whole));
      expect(all.subtract(plain).intersect(wasm.Manifold.cube([2000, 2000, 200], true).translate([0, 0, -93.01])).volume()).toBeLessThan(0.01);
      expect(all.boundingBox().min[0]).toBeCloseTo(min[0], 3);
      if (b.include_lip) expect(overlap(all, whole.translate([0, 0, max[2] - LIP_H]))).toBeLessThan(0.5); // bins without a lip don't stack
    }, 60_000);
  }

  it("the pieces slide straight together, with rods that fill their slots, and hold in every direction", () => {
    const { pieces: [big, small], loose } = binParts(wasm, bin(rect(0, 0, 2, 7)), project);
    for (let d = 0; d <= 12; d += 1) expect(overlap(big, small.translate([0, -d, 0]))).toBeLessThan(0.01);
    // Four rods, each still about 5 mm wide just short of its 8 mm.
    const { min, max } = small.boundingBox(), tips = wasm.Manifold.cube([84, 0.1, 6]).translate([min[0], max[1] - 7.9, 0.5]);
    expect(big.intersect(tips).volume()).toBeGreaterThan(4 * 5 * 0.1 * 6);
    const rest = union([small, ...loose.map((l) => l.solid)]);
    for (const v of [[0, -0.5, 0], [0, 0, 0.8], [0, 0, -0.8], [0.5, 0, 0], [-0.5, 0, 0]]) expect(overlap(big, rest.translate(v))).toBeGreaterThan(3);
  });

  it("every unit along a cut gets a floor key, and only the outer walls get wall keys", () => {
    const count = (cells, kind) => binParts(wasm, bin(cells), project).loose.filter((l) => l.kind === kind).length;
    for (const w of [1, 3, 5]) expect([count(rect(0, 0, w, 7), "floor"), count(rect(0, 0, w, 7), "wall")]).toEqual([w, 2]);
  });

  it("a wall key slides down from the top and only its snap tooth contacts during seating", () => {
    for (const [cells, side, include_lip] of [[rect(0, 0, 2, 7), 0, true], [rect(0, 0, 2, 7), 0, false], [rect(0, 0, 7, 2), 1, true]]) {
      const b = bin(cells, { include_lip }), { pieces, loose } = binParts(wasm, b, project), all = union(pieces);
      // The key on the low side of the bin, whose inside is toward +x or +y.
      const [key] = loose.filter((l) => l.kind === "wall").map((l) => l.solid).sort((p, q) => p.boundingBox().min[side] - q.boundingBox().min[side]);
      for (const up of [40,30,20,10,5,2,1,0.5,0]) {
        const hit = all.intersect(key.translate([0,0,up]));
        if (up <= 1 && hit.volume() > 0.01) {
          expect(hit.volume()).toBeLessThan(1.5);
          expect(hit.boundingBox().max[2]).toBeLessThanOrEqual(7.01);
        } else expect(hit.volume()).toBeLessThan(0.01);
      }
      expect(overlap(all, key.translate([side ? 0 : 0.5, side ? 0.5 : 0, 0]))).toBeGreaterThan(5);
      if (!include_lip) continue;
      // Over the length of the key, the lip is as full as a whole bin's but for the clearance.
      const { min, max } = key.boundingBox(), a = 1 - side, top = b.height_mm;
      const span = [0, 0, 8], from = [0, 0, top - 7];
      span[side] = 4; from[side] = min[side] - 1.5; span[a] = max[a] - min[a] - 1; from[a] = min[a] + 0.5;
      const volume = (s) => s.intersect(wasm.Manifold.cube(span).translate(from)).volume();
      expect(volume(union([all, key])) / volume(buildBin(wasm, b, 42)[0])).toBeGreaterThan(0.85);
    }
  });

  it("a bin without the join gets flat cuts and nothing loose", () => {
    const b = bin(rect(0, 0, 2, 7)), flat = { ...b, split: { ...b.split, join: "none" } };
    const { pieces, loose } = binParts(wasm, flat, project);
    expect([pieces.length, loose.length]).toEqual([2, 0]);
    expect(overlap(...pieces)).toBeLessThan(0.01);
    const [cut, other] = pieces.map((p) => p.boundingBox()).sort((p, q) => q.max[1] - p.max[1]);
    expect(cut.min[1]).toBeCloseTo(other.max[1], 3);
    expect(joinLimit(flat, project)).toBe(null);
  });

  it("the 3D assembly clears every rigid part, except the local compliant snap", () => {
    for (const [cells, extra] of [[rect(0, 0, 2, 7), {}], [rect(0, 0, 7, 7), {}], [rect(0, 0, 2, 13), {}]]) {
      const parts = binParts(wasm, bin(cells, extra), project), solids = [...parts.pieces, ...parts.loose.map((l) => l.solid)], moves = assembly(parts);
      expect(moves.length).toBe(solids.length);
      const steps = ASSEMBLY.filter((s) => moves.some((m) => m.some(([step]) => step === s)));
      for (let t = 0; t <= steps.length; t += 0.25) {
        const at = solids.map((s, i) => moves[i].reduce((p, [step, ...by]) => { const left = 1 - Math.min(1, Math.max(0, t - steps.indexOf(step))); return p.translate(by.map((v) => v * left)); }, s));
        const pieces = at.slice(0, parts.pieces.length);
        for (let i = 0; i < pieces.length; i++) for (let j = 0; j < i; j++) expect(overlap(pieces[i], pieces[j])).toBeLessThan(0.01);
        const all = union(pieces);
        parts.loose.forEach(({ kind, rail }, i) => {
          if (kind !== "wall") return;
          const hit = all.intersect(at[pieces.length + i]);
          if (rail?.lock === "single-tooth" && hit.volume() > 0.01) {
            expect(hit.volume()).toBeLessThan(1.5);
            expect(hit.boundingBox().max[2]).toBeLessThanOrEqual(7.01);
          } else expect(hit.volume()).toBeLessThan(0.01);
        });
      }
    }
  }, 30_000); // Several dozen Manifold booleans; allow slower hosted runners.

  it("says when a join has to be left out", () => {
    expect(joinLimit(bin(rect(0, 0, 5, 7)), project)).toBe(null);
    expect(joinLimit(bin(rect(0, 0, 2, 12)), project)).toBe("room");
    for (const include_lip of [true, false]) for (const height_mm of [14, 21, 42]) {
      const b = bin(rect(0, 0, 2, 7), { height_mm, include_lip });
      const keys = binParts(wasm, b, project).loose.filter((l) => l.kind === "wall");
      expect(joinLimit(b, project)).toBe(!keys.length ? "low" : keys.some((l) => l.rail.lock === "slide") ? "slide" : null);
    }
  });
});

describe("Bambu Studio projects", () => {
  it("covers a finished L, including its lip, while leaving the missing corner free", () => {
    const parts = binParts(wasm, bin(L, { include_lip: true, magnet_holes: true }), project);
    const [object] = projectObjects(wasm, "L", parts);
    const shadow = parts.pieces[0].project(), { min } = shadow.bounds();
    const cover = wasm.CrossSection.union(object.footprint.map(({ x, y, right, top }) =>
      wasm.CrossSection.square([right - x, top - y]).translate([x + min[0], y + min[1]])));
    expect(shadow.subtract(cover.offset(0.001)).area()).toBeLessThan(0.001);
    expect(cover.area()).toBeLessThan(0.8 * object.size[0] * object.size[1]);
    const small = projectObjects(wasm, "Small", binParts(wasm, bin(rect(0, 0, 2, 2)), project));
    const plan = planPlates([object, ...small], project.printer);
    expect(plan).toMatchObject({ baseline: 2, plates: 1 });
    const [a, b] = plan.items;
    const shape = shadow.translate(min.map((v, i) => -v - object.size[i] / 2)).rotate(90 * a.turn).translate([a.x, a.y]);
    const square = wasm.CrossSection.square(small[0].size, true).translate([b.x, b.y]);
    expect(shape.offset(5.99).intersect(square).isEmpty()).toBe(true);
  });

  it("uses a stock project when no template exists and preserves uploaded settings exactly", () => {
    const text = JSON.stringify({ version: "02.09.02.62", printer_settings_id: "P2S", print_settings_id: "0.20", filament_settings_id: ["PLA"], curr_bed_type: "Textured PEI Plate", printable_area: ["0x0", "256x0", "256x256", "0x256"] });
    const own = readSettings(text);
    expect(own.names).toEqual(["P2S", "0.20", "PLA", "Textured PEI Plate"]);
    expect(own.bed).toEqual([256, 256]);
    const objects = [plateObject(wasm, 1, 1, 42)];
    const files = (o) => Object.fromEntries(bambuFiles(objects, project.printer, o).map((f) => [f.name, f.text]));
    expect(files(own)["Metadata/project_settings.config"]).toBe(text);
    expect(files(own)["3D/3dmodel.model"]).toContain(">BambuStudio-02.09.02.62<");
    const stock = JSON.parse(files()["Metadata/project_settings.config"]);
    expect(stock).toMatchObject({
      printer_settings_id: "Bambu Lab P2S 0.4 nozzle", nozzle_diameter: ["0.4"],
      printable_area: ["0x0", "256x0", "256x256", "0x256"], filament_type: ["PLA"],
      filament_extruder_variant: ["Direct Drive Standard"], filament_self_index: ["1"],
    });
    expect(stock).not.toHaveProperty("machine_start_gcode");
    expect(files()["3D/3dmodel.model"]).toContain(`>BambuStudio-${stock.version}<`);
    for (const bad of [undefined, "x", "{}", text.replace("02.09.02.62", "<b>")]) expect(() => readSettings(bad)).toThrow("no printer settings");
  });

  it("uses the template bed, keeps out of its excluded corner and rejects unsafe sizes", () => {
    const p = { bed_x_mm: 180, bed_y_mm: 180, bed_z_mm: 180 };
    const mini = stockSettings(p);
    expect(mini.names[0]).toContain("A1 mini");
    expect(() => stockSettings(p, "P2S")).toThrow("matching");
    expect(() => stockSettings({ ...p, bed_y_mm: 200 })).toThrow("matching");
    const profile = readSettings(JSON.stringify({ ...JSON.parse(mini.text), bed_exclude_area: ["0x0", "18x0", "18x28", "0x28"] }));
    const objects = [plateObject(wasm, 1, 1, 42)];
    const { width, depth, items: [tile] } = planPlates(objects, project.printer, profile);
    expect([width, depth]).toEqual([180, 180]);
    expect(tile.x - 21 >= 18 || tile.y - 21 >= 28).toBe(true);
    expect(() => planPlates([plateObject(wasm, 5, 5, 42)], project.printer, mini)).toThrow("won't fit");
    expect(() => planPlates(objects, project.printer, { ...mini, height: 4 })).toThrow("height");
    expect(() => layOut(Array(37).fill([160, 160]), 180, 180)).toThrow("36 plates");
  });

  it("uses the tall space beside a tile and rotates a long part into it", () => {
    const spots = layOut([[180, 200], [150, 60]], 256, 256);
    expect(spots[1]).toMatchObject({ plate: 0, rotated: true });
    expect(spots[1].x - spots[0].x).toBeGreaterThanOrEqual(126);
  });

  it("lays parts out inside the bed without touching", () => {
    const sizes = [[210, 252], [210, 52], [42, 42], [42, 42], [25, 24], [25, 24], [251.9, 251.9]];
    const spots = layOut(sizes, 256, 256);
    spots.forEach(({ plate, x, y }, i) => {
      const [w, d] = sizes[i];
      expect(Math.min(x - w / 2, y - d / 2)).toBeGreaterThanOrEqual(0);
      expect(Math.max(x + w / 2, y + d / 2)).toBeLessThanOrEqual(256);
      spots.slice(0, i).forEach((o, j) => {
        if (o.plate === plate) expect(Math.max(Math.abs(o.x - x) - (w + sizes[j][0]) / 2, Math.abs(o.y - y) - (d + sizes[j][1]) / 2)).toBeGreaterThan(5);
      });
    });
  });

  it("leaves walls and infill to the profile on all bin sections and loose keys", () => {
    const b = bin(rect(0, 0, 2, 7), { name: "A <b>" });
    const objects = [...projectObjects(wasm, b.name, binParts(wasm, b, project)), { ...plateObject(wasm, 2, 2, 42), count: 2 }];
    expect(objects.map((o) => o.count ?? 1)).toEqual([1, 1, 2, 2, 2]);
    const files = Object.fromEntries(bambuFiles(objects, project.printer).map((f) => [f.name, f.text]));
    const settings = files["Metadata/model_settings.config"], model = files["3D/3dmodel.model"];
    expect(settings).not.toMatch(/modifier_part|Join zone|sparse_infill|wall_loops/);
    expect(model.match(/<mesh>/g)).toHaveLength(8);
    expect(settings).not.toContain("<b>");
    const ids = [...model.matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(8);
    const assigned = [...settings.matchAll(/key="object_id" value="(\d+)"/g)].map((m) => m[1]);
    expect(assigned.sort()).toEqual(ids.sort());
    expect(settings.match(/key="instance_id" value="0"/g)).toHaveLength(8);
    expect(settings.match(/subtype="normal_part"/g)).toHaveLength(8);
    // Every index in the model names a vertex that exists.
    for (const [, vertices, triangles] of model.matchAll(/<vertices>(.*?)<\/vertices><triangles>(.*?)<\/triangles>/g)) {
      const n = vertices.split("<vertex").length - 1;
      for (const [, v] of triangles.matchAll(/v\d="(\d+)"/g)) if (+v >= n) throw new Error(`vertex ${v} of ${n}`);
    }
  });
});

it("new bins leave clearance on every side", () => {
  expect(fittedBody({ x: 1, y: 0, w: 2, d: 1 }, project.grid)).toEqual({ x: 42.1, y: 0.1, w: 83.8, d: 41.8 });
});

it("frees what each job builds", async () => {
  const own = await Module();
  own.setup();
  const free = trackObjects(own);
  let solids;
  const job = () => {
    solids = binPieces(own, bin(L, { magnet_holes: true, scoop: 1 }), project);
    projectObjects(own, "L", { pieces: solids, loose: [] });
    projectObjects(own, "bin", binParts(own, bin(rect(0, 0, 2, 7)), project));
    return free();
  };
  const made = job();
  expect(made).toBeGreaterThan(10);
  expect(job()).toBe(made);
  expect(free()).toBe(0);
  expect(() => solids[0].volume()).toThrow();
});
