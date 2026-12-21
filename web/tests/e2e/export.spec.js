import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { defaultBucket, defaultProject } from "../../src/models.js";

async function readArchive(page, path, modelEntry, stlEntries) {
  const zip = (await readFile(path)).toString("base64");
  return page.evaluate(async ({ zip, modelEntry, stlEntries }) => {
    // Use the same pinned ZIP reader already loaded by the app. The file being
    // read is the actual completed download, not data intercepted from export.
    const { default: JSZip } = await import("https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm");
    const archive = await JSZip.loadAsync(zip, { base64: true });
    const project = modelEntry && JSON.parse(await archive.file(modelEntry).async("string"));
    const meshes = [];
    for (const entry of stlEntries) {
      const bytes = await archive.file(entry).async("uint8array");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const triangles = view.getUint32(80, true);
      if (!triangles || bytes.length !== 84 + 50 * triangles) {
        throw new Error("Expected a nonempty binary STL in " + entry);
      }
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < triangles; i++) {
        for (let v = 0; v < 3; v++) {
          for (let axis = 0; axis < 3; axis++) {
            const coordinate = view.getFloat32(84 + i * 50 + 12 + v * 12 + axis * 4, true);
            min[axis] = Math.min(min[axis], coordinate);
            max[axis] = Math.max(max[axis], coordinate);
          }
        }
      }
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      meshes.push({ zMin: min[2], zMax: max[2], bounds: [min, max], triangles, sha256 });
    }
    const fileOrder = Object.values(archive.files).filter((f) => !f.dir).map((f) => f.name);
    return { project, meshes, files: [...fileOrder].sort(), fileOrder };
  }, { zip, modelEntry, stlEntries });
}

test("a ZIP export uses one project snapshot even if a later bucket is edited", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const project = defaultProject();
  for (const [id, x] of [["a", 0], ["b", 2]]) {
    const bucket = defaultBucket(id, { x, y: 0, w: 1, d: 1 }, { x: 42 * x, y: 0, w: 42, d: 42 });
    bucket.include_lip = false; // Keep this fixture focused on the height edit.
    project.buckets.push(bucket);
  }

  page.on("dialog", async (dialog) => {
    console.log("Dialog:", dialog.message());
    await dialog.dismiss();
  });
  await page.goto("/");
  const input = page.locator("#jsonFile");
  async function loadProject(model) {
    await input.setInputFiles({
      name: "two-buckets.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(model)),
    });
    await expect(page.locator(".bucket-cell")).toHaveCount(2);
  }
  const bucketB = page.locator('.bucket-cell[data-id="b"]');
  const stl = page.locator("#exportStl");

  // Use a real earlier export to populate the persistent cache for 63 mm.
  // Reload so the first 42 mm lookup is cold and passes through the pause,
  // independently of the OpenSCAD worker's reuse across different shapes.
  const cacheWarmup = structuredClone(project);
  cacheWarmup.buckets[1].height_mm = 63;
  await loadProject(cacheWarmup);
  await bucketB.click({ position: { x: 12, y: 12 } });
  const warm = page.waitForEvent("download", { timeout: 120_000 });
  await stl.click();
  expect((await warm).suggestedFilename()).toBe("b.stl");
  await page.reload();
  await loadProject(project);
  await expect(page.locator("#bucketProps")).toBeHidden();

  // Only delay the start of the first real CAD render. Do not fake any STL,
  // worker output, or app state. A and B initially use the same geometry.
  const firstCadLookup = "**/cache/standard/*.stl.gz";
  let resume;
  const paused = new Promise((resolve) => { resume = resolve; });
  await page.route(firstCadLookup, async (route) => {
    await paused;
    await route.continue();
  }, { times: 1 });

  const bundle = page.locator("#exportBundle");
  const height = page.locator("#propHeight");
  const started = page.waitForRequest(firstCadLookup, { timeout: 15_000 });
  const inFlight = page.waitForEvent("download", { timeout: 150_000 });
  try {
    await bundle.click();
    await started;
    await expect(bundle).toBeDisabled();
    await bucketB.click({ position: { x: 12, y: 12 } });
    await expect(height).toHaveValue("42");
    await height.fill("63");
    await height.blur(); // Enter the same app "change" handler as a live edit.
    await page.locator('.bucket-cell[data-id="a"]').click({ position: { x: 12, y: 12 } });
    await bucketB.click({ position: { x: 12, y: 12 } });
    await expect(height).toHaveValue("63");
  } finally {
    resume();
  }

  const firstPath = testInfo.outputPath("in-flight.zip");
  const firstDownload = await inFlight;
  expect(firstDownload.suggestedFilename()).toBe("gridfinity-project.zip");
  await firstDownload.saveAs(firstPath);
  const next = page.waitForEvent("download", { timeout: 120_000 });
  await bundle.click();
  const nextPath = testInfo.outputPath("after-edit.zip");
  await (await next).saveAs(nextPath);

  const entries = ["stl/a/a.stl", "stl/b/b.stl"];
  const first = await readArchive(page, firstPath, "project.json", entries);
  const second = await readArchive(page, nextPath, "project.json", entries);
  expect(first.files).toEqual(["project.json", ...entries]);
  expect(second.files).toEqual(first.files);

  // A later selected STL export and an all-bucket export still use their
  // existing names/contents and agree with the post-edit archive.
  const selected = page.waitForEvent("download");
  await stl.click();
  const selectedDownload = await selected;
  expect(selectedDownload.suggestedFilename()).toBe("b.stl");
  const selectedHash = createHash("sha256").update(await readFile(await selectedDownload.path())).digest("hex");
  expect(selectedHash).toBe(second.meshes[1].sha256);

  await loadProject(second.project);
  await expect(page.locator("#bucketProps")).toBeHidden();
  const all = page.waitForEvent("download");
  await stl.click();
  const allDownload = await all;
  expect(allDownload.suggestedFilename()).toBe("buckets.zip");
  const current = await readArchive(page, await allDownload.path(), null, ["a.stl", "b.stl"]);
  expect(current.files).toEqual(["a.stl", "b.stl"]);
  expect(current.meshes).toEqual(second.meshes);

  const geometry = [first, second].map(({ project, meshes }) => ({
    projectHeights: project.buckets.map((b) => b.height_mm),
    cells: project.buckets.map((b) => b.cells_xy),
    stlZBounds: meshes.map((m) => [m.zMin, m.zMax]),
  }));
  expect(geometry).toEqual([
    { projectHeights: [42, 42], cells: [[[0, 0]], [[2, 0]]], stlZBounds: [[0, 42], [0, 42]] },
    { projectHeights: [42, 63], cells: [[[0, 0]], [[2, 0]]], stlZBounds: [[0, 42], [0, 63]] },
  ]);
  expect(first.meshes[0]).toEqual(second.meshes[0]);
});

test("exports the 330 by 490 mm baseplate as four ordered, bed-fitting STLs", async ({ page }) => {
  const project = defaultProject();
  project.drawer.width_mm = 330;
  project.drawer.depth_mm = 490;
  const alerts = [];
  page.on("dialog", async (dialog) => {
    alerts.push(dialog.message());
    await dialog.dismiss();
  });

  await page.goto("/");
  await page.locator("#jsonFile").setInputFiles({
    name: "split-baseplate.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)),
  });
  await expect(page.locator("#drawerW")).toHaveValue("330");
  await expect(page.locator("#drawerD")).toHaveValue("490");

  const download = page.waitForEvent("download", { timeout: 120_000 });
  await page.locator("#exportBaseplate").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("baseplate.zip");

  // The whole-cell coverage is 7 × 11. Exact order and bounds are checked
  // on the real downloaded members, not a mocked CAD worker.
  const tiles = [[4, 6], [4, 5], [3, 6], [3, 5]];
  const entries = tiles.map(([w, d]) => `baseplate-${w}x${d}-copy-001.stl`);
  const archive = await readArchive(page, await file.path(), null, entries);
  expect(archive.fileOrder).toEqual(entries);
  expect(archive.meshes.map((m) => m.bounds)).toEqual(
    tiles.map(([w, d]) => [[0, 0, 0], [w * 42, d * 42, 5]]),
  );
  expect(alerts).toEqual([]);
});
