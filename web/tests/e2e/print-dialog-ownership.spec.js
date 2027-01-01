import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";

const specimen = (name, height) => ({ name, drawer: { width_mm: 84, depth_mm: 84, height_mm: 80 },
  buckets: [{ id: "sample", name: "Sample", base_cells: { x: 0, y: 0, w: 1, d: 1 },
    body_mm: { x: 0.1, y: 0.1, w: 41.8, d: 41.8 }, height_mm: height }] });
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Compare uncompressed content, including the inner 3MF in a bundle. ZIP
// timestamp fields can differ even when every printable payload is identical.
async function payloads(bytes, prefix = "") {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const items = [];
  for (const name of Object.keys(zip.files).sort()) {
    if (zip.files[name].dir) continue;
    const contents = await zip.file(name).async("nodebuffer");
    const path = prefix + name;
    if (name.endsWith(".3mf")) items.push(...await payloads(contents, path + "/"));
    else items.push({ path, sha: sha(contents) });
  }
  return items;
}

const cases = [{ bundle: false, sameProject: false }, { bundle: true, sameProject: false }, { bundle: false, sameProject: true }];
for (const { bundle, sameProject } of cases) test(`finished ${bundle ? "ZIP" : "3MF"} export leaves a replacement Print files dialog open${sameProject ? " in the same project" : ""}`, async ({ page }, info) => {
  const errors = [], downloads = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("download", d => downloads.push(d.suggestedFilename()));
  await page.goto("/");
  const dialog = page.locator("#print"), button = dialog.locator('[data-act="download"]');
  const imported = async (name, height) => {
    await page.locator("#file").setInputFiles({ name: "drawer.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(specimen(name, height))) });
    await page.waitForFunction(n => JSON.parse(localStorage.getItem("gridfinity-v2")).name === n, name);
  };
  const openFirst = async () => {
    await page.locator('[data-act="print"]:visible').click();
    await dialog.locator('[data-act="format"][data-v="bambu"]').click();
    await dialog.locator('[data-want="plate"]').uncheck();
    if (!bundle) await dialog.locator('[data-want="file"]').uncheck();
    await expect(button).toBeEnabled({ timeout: 60_000 });
  };
  const filename = "first-drawer." + (bundle ? "zip" : "3mf");
  const save = async (d, label) => {
    await d.saveAs(info.outputPath(label + "." + (bundle ? "zip" : "3mf")));
    return readFile(await d.path());
  };
  await imported("First drawer", 42);
  await openFirst();
  // Same job, ordinary completion closes the dialog as before.
  const [control] = await Promise.all([page.waitForEvent("download"), button.click()]);
  expect(control.suggestedFilename()).toBe(filename);
  const expected = await payloads(await save(control, "control"));
  expect(expected.some(f => f.path.endsWith("3D/3dmodel.model"))).toBe(true);
  await expect(dialog).not.toBeVisible();

  await openFirst();
  // Let the actual JSZip compression run, but hold completion at a precise
  // promise barrier. Only that first generation is delayed, not the output.
  await page.evaluate(async () => {
    const { default: JSZip } = await import("jszip");
    const original = JSZip.prototype.generateAsync;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    window.printTestGate = { entered: false, release };
    JSZip.prototype.generateAsync = function (...args) {
      JSZip.prototype.generateAsync = original;
      const real = original.apply(this, args);
      window.printTestGate.entered = true;
      return Promise.all([real, gate]).then(([result]) => result);
    };
  });
  const firstPending = page.waitForEvent("download");
  await button.click();
  await page.waitForFunction(() => window.printTestGate.entered);
  await dialog.locator('[data-act="dismiss"]').click();
  await expect(dialog).not.toBeVisible();

  // The same HTML dialog gets a new job, even if the drawer is unchanged.
  const secondName = sameProject ? "First drawer" : "Second drawer";
  const secondHeight = sameProject ? 42 : 63;
  const secondFilename = sameProject ? "first-drawer.json" : "second-drawer.json";
  if (!sameProject) await imported(secondName, secondHeight);
  await page.locator('[data-act="print"]:visible').click();
  for (const field of ["bins", "plate"]) await dialog.locator(`[data-want="${field}"]`).uncheck();
  await expect(button).toHaveText(`Download ${secondFilename}`);
  await expect(button).toBeEnabled({ timeout: 60_000 });
  await page.evaluate(() => window.printTestGate.release());
  const first = await firstPending;
  expect(first.suggestedFilename()).toBe(filename);
  const actual = await payloads(await save(first, "overlapping"));
  expect(actual).toEqual(expected);
  expect(downloads).toEqual([filename, filename]);
  console.log("Overlapping export content verified:", JSON.stringify({ bundle, sameProject, filename, members: actual.length, payloadsEqual: true, dialogOpen: await dialog.isVisible() }));
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-want="bins"]')).not.toBeChecked();
  await expect(dialog.locator('[data-want="plate"]')).not.toBeChecked();
  await expect(dialog.locator('[data-want="file"]')).toBeChecked();
  await expect(button).toHaveText(`Download ${secondFilename}`);
  const [second] = await Promise.all([page.waitForEvent("download"), button.click()]);
  expect(second.suggestedFilename()).toBe(secondFilename);
  const json = JSON.parse(await readFile(await second.path(), "utf8"));
  expect(json.name).toBe(secondName);
  expect(json.buckets[0].height_mm).toBe(secondHeight);
  await expect(dialog).not.toBeVisible();
  expect(downloads).toEqual([filename, filename, secondFilename]);
  expect(errors).toEqual([]);
});
