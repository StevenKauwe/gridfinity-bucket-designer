import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { defaultBucket, defaultProject } from "../../src/models.js";

function stlHeight(bytes) {
  const triangles = bytes.readUInt32LE(80);
  expect(triangles).toBeGreaterThan(0);
  expect(bytes.length).toBe(84 + 50 * triangles);
  let top = -Infinity;
  for (let at = 84; at < bytes.length; at += 50) {
    for (const offset of [20, 32, 44]) top = Math.max(top, bytes.readFloatLE(at + offset));
  }
  return top;
}

test("distinct cold Preview All and Baseplate export finish under an overlapping source load", async ({ page }) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    window.cadJobs = [];
    Worker.prototype.postMessage = function (msg, ...args) {
      if (msg?.scadPath) window.cadJobs.push(msg.scadPath);
      return post.call(this, msg, ...args);
    };
  });

  const failures = [];
  const loads = [];
  page.on("dialog", async dialog => { failures.push(dialog.message()); await dialog.dismiss(); });
  page.on("pageerror", error => failures.push(error.message));
  page.on("request", request => loads.push(new URL(request.url()).pathname));
  // Force cold misses without replacing any of the real model or engine bytes.
  await page.route("**/cache/**", route => route.fulfill({ status:404 }));
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const firstSource = "**/scad/standard.scad";
  await page.route(firstSource, async route => {
    await hold;
    await route.continue();
  }, { times:1 });

  const project = defaultProject();
  project.drawer = {width_mm:41, depth_mm:41, height_mm:80};
  project.grid.cell_mm = 41;
  project.buckets.push({
    ...defaultBucket("unit", {x:0,y:0,w:1,d:1}, {x:0,y:0,w:41,d:41}),
    height_mm:21, include_lip:false,
  });
  await page.goto("/");
  await page.locator("#jsonFile").setInputFiles({
    name:"project.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(project)),
  });
  await expect(page.locator(".bucket-cell")).toHaveCount(1);

  const plateDownload = page.waitForEvent("download", { timeout:115_000 });
  try {
    await Promise.all([
      page.waitForRequest(firstSource, { timeout:30_000 }),
      page.locator("#previewAll").click(),
    ]);
    await page.locator("#exportBaseplate").click();
    await expect.poll(() => page.evaluate(() => window.cadJobs)).toEqual([
      "scad/standard.scad", "scad/baseplate.scad",
    ]);
  } finally {
    release();
  }

  const plate = await plateDownload;
  expect(plate.suggestedFilename()).toBe("baseplate.stl");
  expect(stlHeight(await readFile(await plate.path()))).toBe(5);
  await expect(page.locator("#preview-overlay.open canvas")).toBeVisible();
  expect(loads.filter(path => path.endsWith("/openscad.wasm"))).toHaveLength(1);
  expect(loads.filter(path => path.endsWith("/scad/standard.scad"))).toHaveLength(1);

  await page.locator(".preview-close").click();
  const binDownload = page.waitForEvent("download", { timeout:30_000 });
  await page.locator("#exportStl").click();
  const bin = await binDownload;
  expect(bin.suggestedFilename()).toBe("unit.stl");
  expect(stlHeight(await readFile(await bin.path()))).toBe(21);
  expect(await page.evaluate(() => window.cadJobs)).toHaveLength(2);
  expect(failures).toEqual([]);
});
