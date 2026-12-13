import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { defaultBucket, defaultProject } from "../../src/models.js";

test("preview uses Rust and leaves the exported STL untouched", async ({ page }) => {
  await page.addInitScript(() => {
    window.previewDraws = 0;
    const gl = WebGL2RenderingContext.prototype;
    for (const name of ["drawArrays", "drawElements"]) {
      const draw = gl[name];
      gl[name] = function (...args) {
        window.previewDraws++;
        return draw.apply(this, args);
      };
    }
  });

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
  const overlay = page.locator("#preview-overlay");
  const drawCount = () => page.evaluate(() => window.previewDraws);
  async function expectNoDrawsWhileClosed() {
    await expect(overlay).toBeHidden();
    const draws = await page.evaluate(async () => {
      const before = window.previewDraws;
      for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return window.previewDraws - before;
    });
    expect(draws).toBe(0);
  }

  await page.locator("#previewAll").click();
  await expect(overlay.locator("canvas")).toBeVisible({ timeout: 120000 });
  await expect(overlay.locator(".preview-meta")).toContainText("triangles");
  await expect.poll(drawCount).toBeGreaterThan(0);
  expect(requests.filter((path) => path.endsWith("/wasm/preview-mesh.wasm"))).toHaveLength(1);
  expect(requests.some((path) => path.endsWith("/STLLoader.js"))).toBe(false);
  await overlay.getByRole("button", { name: "Close preview" }).click();
  await expectNoDrawsWhileClosed();
  const previousDraws = await drawCount();

  await page.locator(".move-handle circle").click({ timeout: 10000 });
  await page.locator("#previewStl").click();
  await expect(overlay).toBeVisible();
  await expect(overlay.locator(".preview-meta")).toContainText("sample");
  await expect.poll(drawCount).toBeGreaterThan(previousDraws);
  await page.keyboard.press("Escape");
  await expectNoDrawsWhileClosed();

  expect(await exportHash()).toEqual(original);
  expect(failures).toEqual([]);
});

test("a replacement preview releases the last mesh before decoding; only the latest request attaches", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const THREE = await import("three");
    const { openPreview } = await import("/src/preview.js");
    const n = 37;
    const events = [];
    let attached = 0;
    class ObservedSTL extends Uint8Array {
      subarray(...args) {
        events.push("decode");
        return super.subarray(...args);
      }
    }
    const bytes = new ObservedSTL(84 + 50 * n);
    const dv = new DataView(bytes.buffer);
    dv.setUint32(80, n, true);
    for (let i = 0; i < n; ++i) {
      dv.setFloat32(84 + 50 * i + 24, 1, true);
      dv.setFloat32(84 + 50 * i + 40, 1, true);
    }
    const oldDispose = THREE.BufferGeometry.prototype.dispose;
    const oldAdd = THREE.Scene.prototype.add;
    THREE.BufferGeometry.prototype.dispose = function () {
      if (this.attributes.position?.count === n * 3) events.push("dispose");
      return oldDispose.call(this);
    };
    THREE.Scene.prototype.add = function (...args) {
      attached += args.filter(o => o.isMesh).length;
      return oldAdd.apply(this, args);
    };
    try {
      await openPreview(bytes, "original");
      events.length = 0;
      await openPreview(bytes, "replacement");
      const replacementOrder = [...events];
      attached = 0;
      await Promise.all([openPreview(bytes, "superseded"), openPreview(bytes, "latest")]);
      return { replacementOrder, attached, label: document.querySelector(".preview-meta").textContent };
    } finally {
      THREE.BufferGeometry.prototype.dispose = oldDispose;
      THREE.Scene.prototype.add = oldAdd;
    }
  });
  expect(result.replacementOrder).toEqual(["dispose", "decode"]);
  expect(result.attached).toBe(1);
  expect(result.label).toContain("latest");
});

test("an erased corner stays editable but cannot become a misleading STL", async ({ page }) => {
  const project = defaultProject();
  project.buckets.push(defaultBucket("corner", { x: 0, y: 0, w: 2, d: 2 }, { x: 0, y: 0, w: 84, d: 84 }));
  const cadRequests = [];
  const downloads = [];
  page.on("request", r => {
    const path = new URL(r.url()).pathname;
    if (/\/cache\/standard\/|\/openscad-worker\.js$|\/preview-mesh\.wasm$/.test(path)) cadRequests.push(path);
  });
  page.on("download", d => downloads.push(d.suggestedFilename()));
  await page.goto("/");
  await page.locator("#jsonFile").setInputFiles({
    name: "corner.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)),
  });
  await expect(page.locator(".bucket-cell")).toHaveCount(4);

  await page.locator('#tools [data-tool="erase"]').click();
  await page.locator('.bucket-cell[data-cx="1"][data-cy="1"]').click();
  await expect(page.locator(".bucket-cell")).toHaveCount(3);
  await expect(page.locator("#issues .error")).toContainText("Preview and STL export need a filled rectangle.");

  await page.locator(".move-handle circle").click();
  for (const selector of ["#previewStl", "#previewAll", "#exportStl", "#exportBundle"]) {
    const waiting = page.waitForEvent("dialog", { timeout: 8000 });
    const click = page.locator(selector).click();
    const dialog = await waiting;
    try {
      expect(dialog.message()).toContain("Fill the missing cells or make separate rectangular buckets.");
    } finally {
      await dialog.dismiss();
      await click;
    }
  }
  expect(cadRequests).toEqual([]);
  expect(downloads).toEqual([]);
  await expect(page.locator("#preview-overlay.open")).toHaveCount(0);

  const json = page.waitForEvent("download");
  await page.locator("#exportJson").click();
  const saved = JSON.parse(await readFile(await (await json).path(), "utf8"));
  expect(saved.buckets[0].cells_xy).toEqual([[0, 0], [0, 1], [1, 0]]);
  const direct = await page.evaluate(async (layout) => {
    const { generateBucketStl } = await import("/src/cad.js");
    try {
      await generateBucketStl(layout.buckets[0], layout);
      return "Unexpected STL";
    } catch (err) {
      return err.message;
    }
  }, saved);
  expect(direct).toContain("Preview and STL export need a filled rectangle.");
  expect(cadRequests).toEqual([]);
});
