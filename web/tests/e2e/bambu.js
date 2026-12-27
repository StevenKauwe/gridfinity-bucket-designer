import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";

// Exercise the real download. With Studio installed, also check what the native
// importer actually assigned to each bed, with both automatic re-packing steps off.
export async function checkProject(download, model, expected) {
  const zip = await JSZip.loadAsync(download.bytes, { checkCRC32: true });
  const profile = JSON.parse(await zip.file("Metadata/project_settings.config").async("string"));
  expect(profile.printer_model).toBe(`Bambu Lab ${model}`);
  const xml = await zip.file("Metadata/model_settings.config").async("string");
  const names = new Map([...xml.matchAll(/<object id="(\d+)"><metadata key="name" value="([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const plates = [...xml.matchAll(/<plate>(.*?)<\/plate>/g)].map((m) =>
    [...m[1].matchAll(/key="object_id" value="(\d+)"/g)].map((v) => names.get(v[1])).sort());
  expect(plates).toEqual(expected);
  expect(new Set(plates.flat()).size).toBe(expected.flat().length);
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
    for (const { id: objectId, bbox: b } of objects) {
      expect(ids.has(objectId)).toBe(false);
      ids.add(objectId);
      expect(b.z).toBeCloseTo(0);
      expect(Math.min(b.x - dx, b.y - dy)).toBeGreaterThanOrEqual(-0.001);
      expect(b.x - dx + b.width).toBeLessThanOrEqual(width + 0.001);
      expect(b.y - dy + b.depth).toBeLessThanOrEqual(depth + 0.001);
      for (const { id: other, bbox: c } of objects) {
        if (other === objectId) continue;
        expect(Math.max(b.x - c.x - c.width, c.x - b.x - b.width, b.y - c.y - c.depth, c.y - b.y - b.depth)).toBeGreaterThan(5.99);
      }
    }
  }
}
