import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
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

test("duplicate IDs cannot replace the open project or lose a bucket in exports", async ({ context, page }) => {
  const project = defaultProject();
  project.drawer = { width_mm: 82, depth_mm: 41, height_mm: 80 };
  project.grid.cell_mm = 41;
  const bucket = (id, name, x, height_mm) => ({
    ...defaultBucket(id, { x, y: 0, w: 1, d: 1 }, { x: x * 41, y: 0, w: 41, d: 41 }),
    name, height_mm, include_lip: false,
  });
  const short = bucket("short-bin", "Short bin", 0, 21);
  const tall = bucket("tall-bin", "Tall bin", 1, 35);
  const good = { ...project, buckets: [short, tall] };
  const bad = { ...project, buckets: [short, { ...tall, id: short.id }] };
  const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

  async function load(tab, input) {
    await tab.locator("#jsonFile").setInputFiles({
      name: "project.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
  }
  async function download(tab, id) {
    const pending = tab.waitForEvent("download", { timeout: 120_000 });
    await tab.locator(id).click();
    return await (await pending).path();
  }
  async function reference(input) {
    const tab = await context.newPage();
    try {
      await tab.goto("/", { timeout: 100_000 });
      await load(tab, { ...project, buckets: [input] });
      await expect(tab.locator(`.bucket-cell[data-id="${input.id}"]`)).toHaveCount(1);
      const bytes = await readFile(await download(tab, "#exportStl"));
      expect(bytes.length).toBe(84 + 50 * bytes.readUInt32LE(80));
      let top = -Infinity;
      for (let at = 84; at < bytes.length; at += 50) {
        for (const offset of [20, 32, 44]) top = Math.max(top, bytes.readFloatLE(at + offset));
      }
      expect(top).toBe(input.height_mm);
      return sha(bytes);
    } finally {
      await tab.close();
    }
  }
  // Get two real CAD exports in independent worker lifetimes. Their actual
  // browser cache entries keep this test independent of WASM worker reuse.
  const [shortHash, tallHash] = await Promise.all([reference(short), reference(tall)]);
  expect(shortHash).not.toBe(tallHash);
  await page.goto("/", { timeout: 100_000 });
  await load(page, good);
  await expect(page.locator('.bucket-cell[data-id="tall-bin"]')).toHaveCount(1);

  // Clicking a move handle takes a snapshot, so select first. Then check
  // the redo precondition before testing that the rejected import keeps it.
  await page.locator(".move-handle circle").nth(1).click();
  await expect(page.locator("#propName")).toHaveValue("Tall bin");
  await page.locator("#drawerH").fill("94");
  await page.locator("#drawerH").press("Tab");
  await page.locator("#undoBtn").click();
  await expect(page.locator("#drawerH")).toHaveValue("80");
  await page.locator("#redoBtn").click();
  await expect(page.locator("#drawerH")).toHaveValue("94");
  await page.locator("#undoBtn").click();
  await expect(page.locator("#drawerH")).toHaveValue("80");
  const seen = [];
  const dialogHandler = async (dialog) => {
    seen.push(dialog.message());
    await dialog.dismiss();
  };
  page.on("dialog", dialogHandler);
  await load(page, bad);
  await expect.poll(() => seen, { timeout: 10_000 }).toEqual([
    'Could not load project: Duplicate bucket ID "short-bin". Give each bucket a unique ID.',
  ]);
  page.off("dialog", dialogHandler);
  await expect(page.locator("#propName")).toHaveValue("Tall bin");
  const saved = JSON.parse(await readFile(await download(page, "#exportJson"), "utf8"));
  expect(saved).toEqual(good);
  await page.locator("#redoBtn").click();
  await expect(page.locator("#drawerH")).toHaveValue("94");
  const redone = JSON.parse(await readFile(await download(page, "#exportJson"), "utf8"));
  expect(redone).toEqual({ ...good, drawer: { ...good.drawer, height_mm: 94 } });

  // A corrected file preserves both downloadable geometries and project IDs.
  await load(page, good);
  await expect(page.locator("#drawerH")).toHaveValue("80");
  const zipInventory = (file) => JSON.parse(execFileSync("python3", ["-c", `
import hashlib, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    items = {}
    for item in archive.infolist():
        if item.is_dir():
            continue
        data = archive.read(item)
        items[item.filename] = json.loads(data) if item.filename == "project.json" else hashlib.sha256(data).hexdigest()
print(json.dumps(items))
`, file], { encoding: "utf8" }));
  expect(zipInventory(await download(page, "#exportStl"))).toEqual({
    "short-bin.stl": shortHash, "tall-bin.stl": tallHash,
  });
  expect(zipInventory(await download(page, "#exportBundle"))).toEqual({
    "project.json": good,
    "stl/short-bin/short-bin.stl": shortHash,
    "stl/tall-bin/tall-bin.stl": tallHash,
  });
});
