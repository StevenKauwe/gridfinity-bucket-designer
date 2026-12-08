import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { defaultBucket, defaultProject } from "../../src/models.js";

test("preview uses Rust and leaves the exported STL untouched", async ({ page }) => {
  const project = defaultProject();
  project.buckets.push(defaultBucket("sample", { x: 0, y: 0, w: 1, d: 1 }, { x: 0, y: 0, w: 42, d: 42 }));
  const requests = [];
  const failures = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  page.on("pageerror", (err) => failures.push(err.message));
  page.on("dialog", async (d) => { failures.push(d.message()); await d.dismiss(); });
  await page.goto("/");
  await page.locator("#jsonFile").setInputFiles({
    name: "sample.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)),
  });
  await expect(page.locator(".bucket-cell")).toHaveCount(1);

  async function exportHash() {
    const result = page.waitForEvent("download");
    await page.locator("#exportStl").click();
    const bytes = await readFile(await (await result).path());
    expect(bytes.length).toBe(84 + 50 * bytes.readUInt32LE(80));
    return createHash("sha256").update(bytes).digest("hex");
  }
  const original = await exportHash();
  expect(requests.some((path) => path.endsWith("/wasm/preview-mesh.wasm"))).toBe(false);
  await page.locator("#previewAll").click();
  await expect(page.locator("#preview-overlay.open canvas")).toBeVisible({ timeout: 120000 });
  await expect(page.locator(".preview-meta")).toContainText("triangles");
  expect(requests.filter((path) => path.endsWith("/wasm/preview-mesh.wasm"))).toHaveLength(1);
  expect(requests.some((path) => path.endsWith("/STLLoader.js"))).toBe(false);
  await page.locator(".preview-close").click();
  expect(await exportHash()).toEqual(original);
  expect(failures).toEqual([]);
});
