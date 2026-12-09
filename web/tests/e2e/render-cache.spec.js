import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { defaultBucket, defaultProject } from "../../src/models.js";

test("simultaneous cold Preview All and Export STL share one actual CAD job", async ({ page }) => {
  await page.addInitScript(() => {
    window.stlWork = { digests: 0, renders: 0 };
    const digest = SubtleCrypto.prototype.digest;
    SubtleCrypto.prototype.digest = function (algorithm, data) {
      if (new TextDecoder().decode(data).startsWith("scad/standard.scad::")) window.stlWork.digests++;
      return digest.call(this, algorithm, data);
    };
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.scadPath === "scad/standard.scad") window.stlWork.renders++;
      return postMessage.call(this, message, ...args);
    };
  });
  const project = defaultProject();
  project.buckets.push(defaultBucket("sample", { x: 0, y: 0, w: 1, d: 1 }, { x: 0, y: 0, w: 42, d: 42 }));
  const failures = [];
  page.on("pageerror", error => failures.push(error.message));
  page.on("dialog", async dialog => { failures.push(dialog.message()); await dialog.dismiss(); });
  // This case exercises the actual OpenSCAD worker, even if a later release ships this key.
  await page.route("**/cache/standard/**", route => route.fulfill({ status: 404 }));
  await page.goto("/");
  await page.locator("#jsonFile").setInputFiles({
    name: "sample.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)),
  });
  await expect(page.locator(".bucket-cell")).toHaveCount(1);

  const result = page.waitForEvent("download", { timeout: 120_000 });
  await page.evaluate(() => {
    document.querySelector("#previewAll").click();
    document.querySelector("#exportStl").click();
  });
  const bytes = await readFile(await (await result).path());
  const triangles = bytes.readUInt32LE(80);
  expect(triangles).toBeGreaterThan(0);
  expect(bytes.length).toBe(84 + 50 * triangles);
  await expect(page.locator("#preview-overlay.open canvas")).toBeVisible();
  await expect(page.locator(".preview-meta")).toContainText(triangles.toLocaleString("en-US") + " triangles");
  expect(await page.evaluate(() => window.stlWork)).toEqual({ digests: 1, renders: 1 });

  await page.locator(".preview-close").click();
  const again = page.waitForEvent("download");
  await page.locator("#exportStl").click();
  const repeated = await readFile(await (await again).path());
  const sha = data => createHash("sha256").update(data).digest("hex");
  expect(sha(repeated)).toBe(sha(bytes));
  expect(await page.evaluate(() => window.stlWork)).toEqual({ digests: 1, renders: 1 });
  expect(failures).toEqual([]);
});
