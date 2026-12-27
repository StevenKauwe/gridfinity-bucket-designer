import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import Module from "../../vendor/manifold/manifold.js";

// Independent readback, including the actual quarter-turn matrices in the
// download. Two nested pieces can have overlapping bounding boxes.
async function checkSpacing(zip, names, plates) {
  const model = await zip.file("3D/3dmodel.model").async("string");
  const objects = new Map([...model.matchAll(/<object id="(\d+)".*?>(.*?)<\/object>/g)].map((m) => [m[1], m[2]]));
  const pieces = new Map();
  for (const [, id, transform] of model.matchAll(/<item objectid="(\d+)" transform="([^"]+)"/g)) {
    const [a, b, , c, d, , , , , x, y] = transform.split(" ").map(Number);
    const mesh = objects.get(objects.get(id).match(/<component objectid="(\d+)"/)[1]);
    const points = [...mesh.matchAll(/<vertex x="([^"]+)" y="([^"]+)"/g)].map(([, u, v]) => [a*u + c*v + x, b*u + d*v + y]);
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    pieces.set(names.get(id), { mesh, points, x: Math.min(...xs), y: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) });
  }
  let wasm;
  const project = ({ mesh, points }) => {
    const triangles = [...mesh.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/g)]
      .map(([, i, j, k]) => [points[i], points[j], points[k]])
      .filter(([[x, y], [u, v], [s, t]]) => (u-x)*(t-y) > (v-y)*(s-x));
    expect(triangles.length).toBeGreaterThan(0);
    return wasm.CrossSection.nonZero(triangles);
  };
  for (const plate of plates) for (const [i, name] of plate.entries()) {
    const p = pieces.get(name);
    for (const other of plate.slice(0, i)) {
      const q = pieces.get(other);
      if (Math.max(p.x - q.right, q.x - p.right, p.y - q.top, q.y - p.top) >= 5.99) continue;
      if (!wasm) { wasm = await Module(); wasm.setup(); }
      const a = project(p), b = project(q), expanded = a.offset(5.99), collision = expanded.intersect(b);
      expect(collision.isEmpty(), name + " near " + other).toBe(true);
      for (const section of [a, b, expanded, collision]) section.delete();
    }
  }
  return pieces;
}

// Exercise the real download. With Studio installed, also check what the native
// importer actually assigned to each bed, with both automatic re-packing steps off.
export async function checkProject(download, model, expected) {
  const zip = await JSZip.loadAsync(download.bytes, { checkCRC32: true });
  const profile = JSON.parse(await zip.file("Metadata/project_settings.config").async("string"));
  expect(profile.printer_model).toBe(`Bambu Lab ${model}`);
  const xml = await zip.file("Metadata/model_settings.config").async("string");
  expect(xml).not.toMatch(/modifier_part|wall_loops|sparse_infill|Join zone/);
  expect(xml.match(/subtype="normal_part"/g)).toHaveLength(expected.flat().length);
  const names = new Map([...xml.matchAll(/<object id="(\d+)"><metadata key="name" value="([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const plates = [...xml.matchAll(/<plate>(.*?)<\/plate>/g)].map((m) =>
    [...m[1].matchAll(/key="object_id" value="(\d+)"/g)].map((v) => names.get(v[1])).sort());
  expect(plates).toEqual(expected);
  expect(new Set(plates.flat()).size).toBe(expected.flat().length);
  const pieces = await checkSpacing(zip, names, plates);
  expect(pieces.size).toBe(expected.flat().length);
  if (!process.env.BAMBU_STUDIO) return;

  const cwd = test.info().outputPath(download.name + "-check");
  const data = join(cwd, "isolated");
  await mkdir(data, { recursive: true });
  const file = join(cwd, download.name);
  await writeFile(file, download.bytes);
  await promisify(execFile)(process.env.BAMBU_STUDIO, [
    "--datadir", data, "--arrange", "0", "--orient", "0", "--slice", "0", "--outputdir", cwd, file,
  ], { cwd, timeout: 180_000, maxBuffer: 8_000_000 });
  const result = JSON.parse(await readFile(join(cwd, "result.json"), "utf8"));
  expect(result.return_code).toBe(0);
  const ids = new Set();
  const [width, depth] = profile.printable_area[2].split("x").map(Number);
  const cols = Math.ceil(Math.sqrt(expected.length));
  expect(result.sliced_plates).toHaveLength(expected.length);
  for (const { id, objects } of result.sliced_plates) {
    expect(objects.map((o) => o.name).sort()).toEqual(expected[id - 1]);
    const dx = (id - 1) % cols * width * 1.2, dy = -Math.floor((id - 1) / cols) * depth * 1.2;
    for (const { id: objectId, name, bbox: b } of objects) {
      expect(ids.has(objectId)).toBe(false);
      ids.add(objectId);
      expect(b.z).toBeCloseTo(0);
      expect(Math.min(b.x - dx, b.y - dy)).toBeGreaterThanOrEqual(-0.001);
      expect(b.x - dx + b.width).toBeLessThanOrEqual(width + 0.001);
      expect(b.y - dy + b.depth).toBeLessThanOrEqual(depth + 0.001);
      const piece = pieces.get(name);
      expect(b.x).toBeCloseTo(piece.x);
      expect(b.y).toBeCloseTo(piece.y);
      expect(b.width).toBeCloseTo(piece.right - piece.x);
      expect(b.depth).toBeCloseTo(piece.top - piece.y);
    }
  }
}
