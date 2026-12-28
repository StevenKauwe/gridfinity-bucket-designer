import { readFile } from "node:fs/promises";
import { devices, expect, test } from "@playwright/test";
import JSZip from "jszip";
import { checkProject } from "./bambu.js";

const phone = { ...devices["iPhone 13"], defaultBrowserType: undefined };
delete phone.defaultBrowserType;

let errors;
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/");
  await expect(page.locator("#svg .frame")).toBeVisible();
});
test.afterEach(() => expect(errors).toEqual([]));

const project = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("gridfinity-v2")));
async function spot(page, x, y) {
  return page.evaluate(([cx, cy]) => {
    const m = document.getElementById("svg").getScreenCTM();
    return { x: m.e + (cx + 0.5) * 42 * m.a, y: m.f + (cy + 0.5) * 42 * m.d };
  }, [x, y]);
}
async function drag(page, ...cells) {
  const [first, ...rest] = await Promise.all(cells.map((c) => spot(page, ...c)));
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const p of rest) await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.mouse.up();
}
async function saved(page, click) {
  const [d] = await Promise.all([page.waitForEvent("download"), click()]);
  return { name: d.suggestedFilename(), bytes: await readFile(await d.path()) };
}
const triangles = (b) => b.readUInt32LE(80);

function common() {
  test("draw, move, undo, and keep the drawer after a reload", async ({ page }) => {
    await drag(page, [0, 0], [2, 1]);
    let p = await project(page);
    expect(p.buckets[0].base_cells).toEqual({ x: 0, y: 0, w: 3, d: 2 });
    await drag(page, [1, 1], [4, 4]);
    p = await project(page);
    expect(p.buckets[0].base_cells).toMatchObject({ x: 3, y: 3 });
    await page.locator('[data-act="undo"]').click();
    expect((await project(page)).buckets[0].base_cells).toMatchObject({ x: 0, y: 0 });
    await page.reload();
    await expect(page.locator("#svg .bin")).toHaveCount(1);
  });

  test("refuses to draw or drop one bin over another", async ({ page }) => {
    await drag(page, [0, 0], [1, 1]);
    await drag(page, [3, 0], [4, 1]);
    await drag(page, [6, 0], [4, 0]);
    await expect(page.locator("#toast")).toContainText("can't overlap");
    await drag(page, [3, 0], [1, 0]);
    await expect(page.locator("#toast")).toContainText("already a bin");
    expect((await project(page)).buckets.map((b) => b.base_cells.x)).toEqual([0, 3]);
  });

  test("shape an L and save it quickly the first time", async ({ page }) => {
    await drag(page, [0, 0], [2, 0]);
    await page.locator('[data-act="reshape"]').click();
    await drag(page, [0, 0], [0, 2]);
    expect((await project(page)).buckets[0].cells_xy).toHaveLength(5);
    const at = await spot(page, 2, 0);
    await page.mouse.click(at.x, at.y);
    expect((await project(page)).buckets[0].cells_xy).toHaveLength(4);
    if (await page.locator('[data-act="done"]').isVisible()) await page.locator('[data-act="done"]').click();
    const start = Date.now();
    const file = await saved(page, () => page.locator('[data-act="stl"]').click());
    expect(Date.now() - start).toBeLessThan(5000);
    expect(file.name).toBe("bin-1.stl");
    expect(file.bytes.length).toBe(84 + 50 * triangles(file.bytes));
  });

  test("print files hold every bin, plate piece and the project", async ({ page }) => {
    await page.locator('[data-act="example"]:visible').click();
    await page.locator('[data-act="print"]:visible').click();
    const button = page.locator('[data-act="download"]');
    await expect(button).toHaveText("Download 19 files (.zip)");
    const { bytes, name } = await saved(page, () => button.click());
    expect(name).toBe("workshop-drawer.zip");
    const zip = await JSZip.loadAsync(bytes);
    const names = Object.keys(zip.files);
    expect(names.filter((n) => n.startsWith("baseplate-")).sort()).toEqual(["baseplate-5x5-1.stl", "baseplate-5x5-2.stl", "baseplate-6x5-1.stl", "baseplate-6x5-2.stl"]);
    expect(names).toContain("tape-and-glue.stl");
    expect(names).toContain("workshop-drawer.json");
  });

  test("the example downloads as one Bambu project with independent pieces on ready plates", async ({ page }) => {
    await page.goto("/v2/");
    await page.locator('[data-act="example"]:visible').click();
    await page.locator('[data-act="print"]:visible').click();
    await page.locator('[data-act="format"][data-v="bambu"]').click();
    const printer = page.locator('#print [data-field="stockPrinter"]');
    await expect(printer).toHaveValue("P2S");
    const model = test.info().titlePath.includes("phone") ? "A1" : "P2S";
    await printer.selectOption(model);
    const preview = page.locator(".plate-plan");
    await expect(preview).toContainText("14 bins · 18 parts · 9 plates", { timeout: 30_000 });
    await expect(preview.locator(".plate-grid path")).toHaveCount(18);
    await expect(preview).toContainText("Saves 1 plate");
    const expected = await preview.locator(".plate-grid svg").evaluateAll((beds) => beds.map((bed) =>
      Array.from(bed.querySelectorAll("title"), (t) => t.textContent).sort()));
    expect(expected).toHaveLength(9);
    expect(expected.flat().filter((name) => name.startsWith("Baseplate"))).toHaveLength(4);
    expect(await page.locator("#print").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const cards = preview.locator(".plate-grid button"), contents = preview.locator("#plate-contents");
    const nested = expected.findIndex((names) => names.includes("Tape and glue"));
    if (test.info().titlePath.includes("phone")) await cards.nth(nested).tap();
    else await cards.nth(nested).press("Enter");
    await expect(cards.nth(nested)).toHaveAttribute("aria-pressed", "true");
    await expect(contents).toContainText(`Plate ${nested + 1} · ${expected[nested].length} pieces`);
    for (const name of expected[nested]) await expect(contents).toContainText(name);
    await cards.last().click();
    await page.locator('[data-want="bins"]').uncheck();
    await expect(preview.locator(".plate-grid svg")).toHaveCount(4);
    await expect(preview.locator(".assembly-map")).toHaveCount(0);
    await expect(cards.last()).toHaveAttribute("aria-pressed", "true");
    await expect(contents).toContainText("Plate 4");
    await page.locator('[data-want="bins"]').check();
    await expect(preview.locator(".plate-grid path")).toHaveCount(18);
    const all = await saved(page, () => page.locator('[data-act="download"]').click());
    expect(all.name).toBe("workshop-drawer.zip");
    const bundle = await JSZip.loadAsync(all.bytes, { checkCRC32: true });
    expect(Object.keys(bundle.files).sort()).toEqual(["workshop-drawer.3mf", "workshop-drawer.json"]);
    const drawer = await bundle.file("workshop-drawer.json").async("string");
    expect(JSON.parse(drawer)).toEqual(await project(page));
    await checkProject({ name: "workshop-drawer.3mf", bytes: await bundle.file("workshop-drawer.3mf").async("nodebuffer") }, model, expected);
  });

  test("links split sections, loose keys and seams by bin, even with duplicate names", async ({ page }) => {
    const bins = [0, 1].map((i) => ({
      id: "long-" + i, name: "Parts & tools", base_cells: { x: 0, y: i * 2, w: 7, d: 2 },
      body_mm: { x: 0.1, y: i * 84 + 0.1, w: 293.8, d: 83.8 }, height_mm: 42,
      split: { enabled: true, strategy: "naive", parts: [] },
    }));
    const drawer = { name: "Tools", drawer: { width_mm: 294, depth_mm: 168, height_mm: 60 }, buckets: bins };
    await page.locator("#file").setInputFiles({ name: "p.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(drawer)) });
    await page.locator('[data-act="print"]:visible').click();
    const preview = page.locator(".plate-plan"), cards = preview.locator(".plate-grid button");
    await expect(preview).toContainText("4 bin pieces + 8 keys + 2 baseplate tiles");
    await expect(preview.locator(".assembly-map .seam")).toHaveCount(2);
    await expect(preview.locator(".assembly-map text")).toHaveText(["1A", "1B", "2A", "2B"]);
    const colors = await preview.locator(".assembly-map svg > g").evaluateAll((els) => els.map((el) => el.style.getPropertyValue("--part")));
    expect(new Set(colors).size).toBe(2);
    for (const color of colors) {
      const pieces = preview.locator(`.plate-grid g[style="--part:${color}"]`);
      await expect(pieces).toHaveCount(6);
      await expect(pieces.locator("path")).toHaveCount(6);
      await expect(pieces.locator("text")).toHaveCount(2);
    }
    const keyPlate = cards.filter({ has: page.locator('[data-kind="floor"]') }).first();
    await keyPlate.click();
    await expect(preview.locator("#plate-contents")).toContainText("butterfly key");
    await expect(preview.locator("#plate-contents")).toContainText("Parts & tools");
    await expect(preview.locator('[aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator("#print [data-want=file]")).toBeChecked();
  });

  test("rotates a near-edge bin on an imported rectangular Bambu bed", async ({ page }) => {
    const drawer = { name: "Pens", drawer: { width_mm: 84, depth_mm: 210, height_mm: 80 },
      buckets: [{ id: "tray", name: "Pen tray", base_cells: { x: 0, y: 0, w: 2, d: 5 },
        body_mm: { x: 0.1, y: 0.1, w: 83.8, d: 209.8 }, height_mm: 42 }] };
    await page.locator("#file").setInputFiles({ name: "pens.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(drawer)) });
    const openBins = async () => {
      await page.locator('[data-act="print"]:visible').click();
      await page.locator('[data-act="format"][data-v="bambu"]').click();
      await page.locator('[data-want="plate"]').uncheck();
      await page.locator('[data-want="file"]').uncheck();
    };
    await openBins();
    const button = page.locator('[data-act="download"]');
    const modelXml = async () => {
      await expect(button).toBeEnabled();
      const file = await saved(page, () => button.click());
      expect(file.name).toBe("pens.3mf");
      const zip = await JSZip.loadAsync(file.bytes, { checkCRC32: true });
      return zip.file("3D/3dmodel.model").async("string");
    };
    const stock = await modelXml();
    await openBins();
    const area = ["0x0", "210x0", "210x85", "0x85"];
    const profile = { version: "02.09.02.62", printer_settings_id: "Narrow", print_settings_id: "Standard",
      filament_settings_id: ["PLA"], printable_area: area, printable_height: "100" };
    const own = new JSZip().file("Metadata/project_settings.config", JSON.stringify(profile));
    await page.locator("#settingsFile").setInputFiles({ name: "narrow.3mf", mimeType: "model/3mf", buffer: await own.generateAsync({ type: "nodebuffer" }) });
    await expect(page.locator(".own")).toContainText("210 × 85 mm");
    await expect(page.locator(".plate-plan")).toContainText("1 bin · 1 part · 1 plate");
    const turned = await modelXml();
    // An independent read of the actual export, not packing boxes or preview labels.
    const resources = (xml) => xml.match(/<resources>.*?<\/resources>/)[0];
    expect(resources(turned) === resources(stock)).toBe(true);
    const [, transform] = turned.match(/<item objectid="\d+" transform="([^"]+)"/);
    const [a, b, , c, d, , , , , tx, ty] = transform.split(" ").map(Number);
    expect([a, Math.abs(b), Math.abs(c), d]).toEqual([0, 1, 1, 0]);
    const xy = [...turned.matchAll(/<vertex x="([^"]+)" y="([^"]+)"/g)].map(([, u, v]) => [a*u + c*v + tx, b*u + d*v + ty]);
    expect(xy.length).toBeGreaterThan(50);
    for (const [axis, low, high] of [[0, 0.1, 209.9], [1, 0.6, 84.4]]) {
      const coords = xy.map((p) => p[axis]);
      expect(Math.min(...coords)).toBeCloseTo(low, 3);
      expect(Math.max(...coords)).toBeCloseTo(high, 3);
    }
    await openBins();
    profile.printable_area = ["0x0", "209x0", "209x85", "0x85"];
    const oversize = new JSZip().file("Metadata/project_settings.config", JSON.stringify(profile));
    await page.locator("#settingsFile").setInputFiles({ name: "too-narrow.3mf", mimeType: "model/3mf", buffer: await oversize.generateAsync({ type: "nodebuffer" }) });
    await expect(page.locator(".own")).toContainText("209 × 85 mm");
    await expect(page.locator("#print")).toContainText("won't fit the usable 209 × 85 mm bed");
    await expect(button).toBeDisabled();
  });

  test("shifts a baseplate seam only when it saves a plate", async ({ page }) => {
    const drawer = { name: "Seam", drawer: { width_mm: 336, depth_mm: 252, height_mm: 80 }, grid: { cell_mm: 42, clearance_mm: 0.25 },
      printer: { bed_x_mm: 256, bed_y_mm: 256, bed_z_mm: 256 }, buckets: [
        { id: "a", name: "Bits", base_cells: { x: 0, y: 0, w: 2, d: 2 }, body_mm: { x: 0.1, y: 0.1, w: 83.8, d: 83.8 }, height_mm: 42 }] };
    await page.locator("#file").setInputFiles({ name: "p.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(drawer)) });
    await page.locator('[data-act="print"]:visible').click();
    await page.locator('[data-act="format"][data-v="bambu"]').click();
    const preview = page.locator(".plate-plan");
    await expect(preview).toContainText("1 bin · 3 parts · 2 plates");
    await expect(preview).toContainText("Saves 1 plate");
    await page.locator('[data-want="bins"]').uncheck();
    await expect(preview.locator("title")).toHaveText(["Baseplate 4 by 6", "Baseplate 4 by 6 (2)"]);
    await page.locator('[data-want="bins"]').check();
    await expect(page.locator("#print")).toContainText("5 × 6, 3 × 6");
    await page.locator('[data-want="file"]').uncheck();
    const file = await saved(page, () => page.locator('[data-act="download"]').click());
    expect(file.name).toBe("seam.3mf");
    await checkProject(file, "P2S", [["Baseplate 5 by 6"], ["Baseplate 3 by 6", "Bits"]]);
  });

  test("a split bin explains its join and saves a Bambu Studio project", async ({ page }) => {
    const big = { drawer: { width_mm: 100, depth_mm: 300, height_mm: 80 }, grid: { cell_mm: 42, clearance_mm: 0.25 }, printer: { bed_x_mm: 256, bed_y_mm: 256, bed_z_mm: 256 }, name: "Long", buckets: [
      { id: "a", name: "Pens", base_cells: { x: 0, y: 0, w: 1, d: 7 }, body_mm: { x: 0.1, y: 0.1, w: 41.8, d: 293.8 }, height_mm: 42, split: { enabled: true, strategy: "naive", parts: [] } }] };
    await page.locator("#file").setInputFiles({ name: "p.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(big)) });
    await page.locator('[data-act="pick"][data-id="a"]:visible').click();
    await expect(page.locator(".join")).toContainText("wall keys lock the pieces");
    const stl = await saved(page, () => page.locator('[data-act="stl"]').click());
    expect(Object.keys((await JSZip.loadAsync(stl.bytes)).files).sort()).toEqual(["pens-butterfly-print-1.stl", "pens-part-1.stl", "pens-part-2.stl", "pens-wall-key-print-2.stl"]);
    const one = await saved(page, () => page.locator('[data-act="bambu"]').click());
    expect(one.name).toBe("pens.3mf");
    await checkProject(one, "P2S", [["Pens butterfly", "Pens part 1", "Pens part 2", "Pens wall key", "Pens wall key (2)"]]);
    // The 3D view plays the assembly, and the slider takes it apart again.
    await page.locator('[data-act="assemble"]').click();
    await expect(page.locator("#buildStep")).toHaveText("1. Push the 2 pieces together");
    await expect(page.locator("#buildStep")).toHaveText("Put together", { timeout: 15000 });
    await page.locator("#built").fill("0.5");
    await expect(page.locator("#buildStep")).toHaveText("2. Press the butterfly into the floor");
    await page.locator("#built").fill("0.9");
    await expect(page.locator("#buildStep")).toHaveText("3. Slide the 2 wall keys down from the top");
    // Without a join there are only the pieces.
    await page.locator('[data-act="join"][data-v="none"]').click();
    await expect(page.locator(".join")).toContainText("Flat cuts");
    const flat = await saved(page, () => page.locator('[data-act="stl"]').click());
    expect(Object.keys((await JSZip.loadAsync(flat.bytes)).files).sort()).toEqual(["pens-part-1.stl", "pens-part-2.stl"]);
    await page.locator('[data-act="join"][data-v="lock"]').click();
    await page.locator('[data-act="view"][data-v="plan"]:visible').click();
    await expect(page.locator("#build")).toBeHidden();
    await page.locator('[data-act="print"]:visible').click();
    const button = page.locator('[data-act="download"]');
    await expect(button).toHaveText("Download 2 files (.zip)");
    await page.locator('[data-want="file"]').uncheck();
    await page.locator('[data-act="format"][data-v="stl"]').click();
    await page.locator('[data-act="format"][data-v="bambu"]').click();
    await expect(page.locator('[data-want="file"]')).not.toBeChecked();
    await expect(button).toHaveText("Download long.3mf");
    const own = new JSZip().file("Metadata/project_settings.config", JSON.stringify({ version: "02.09.02.62", printer_settings_id: "My P2S", print_settings_id: "0.20", filament_settings_id: ["My PLA"], curr_bed_type: "Textured PEI Plate" }));
    await page.locator("#settingsFile").setInputFiles({ name: "mine.3mf", mimeType: "model/3mf", buffer: await own.generateAsync({ type: "nodebuffer" }) });
    await expect(page.locator(".own")).toContainText("Textured PEI Plate");
    const all = await saved(page, () => button.click());
    const settings = await (await JSZip.loadAsync(all.bytes)).file("Metadata/model_settings.config").async("string");
    expect(settings).not.toMatch(/modifier_part|wall_loops|sparse_infill|Join zone/);
    expect(settings).toContain("Baseplate");
    expect(await (await JSZip.loadAsync(all.bytes)).file("Metadata/project_settings.config").async("string")).toContain("My PLA");
    // Kept for the next visit, until it is removed.
    await page.reload();
    await page.locator('[data-act="print"]:visible').click();
    await expect(page.locator(".own")).toContainText("My P2S");
    await expect(page.locator('[data-want="file"]')).toBeChecked();
    await page.locator('[data-act="noSettings"]').click();
    await expect(page.locator('#print [data-field="stockPrinter"]')).toHaveValue("P2S");
  });

  test("shows the drawer in 3D and has no sideways scroll", async ({ page }) => {
    await page.locator('[data-act="example"]:visible').click();
    await page.locator('[data-act="view"][data-v="3d"]:visible').click();
    await expect(page.locator("#canvas3d canvas")).toBeVisible();
    await expect(page.locator("#busy3d")).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  common();
  test("opens a project from the first site", async ({ page }) => {
    const first = { drawer: { width_mm: 500, depth_mm: 420, height_mm: 80 }, grid: { cell_mm: 42, clearance_mm: 0.25 }, printer: { bed_x_mm: 256, bed_y_mm: 256, bed_z_mm: 256 }, buckets: [
      { id: "a", name: "<b>x</b>", base_cells: { x: 0, y: 0, w: 1, d: 1 }, body_mm: { x: 0, y: 0, w: 42, d: 42 }, height_mm: 42 }] };
    await page.locator("#file").setInputFiles({ name: "p.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(first)) });
    await expect(page.locator("#toast")).toContainText("saved sizes");
    expect((await project(page)).buckets[0].body_mm).toEqual({ x: 0, y: 0, w: 42, d: 42 });
    await expect(page.locator(".row").first()).toContainText("<b>x</b>");
    await page.locator("#file").setInputFiles({ name: "p.json", mimeType: "application/json", buffer: Buffer.from('{"buckets":[{}]}') });
    await expect(page.locator("#toast")).toContainText("isn't a drawer project");
    expect((await project(page)).buckets).toHaveLength(1);
  });
});
test.describe("phone", () => {
  test.use(phone);
  common();
  test("touch: drag draws a bin, a pinch zooms without drawing", async ({ page, context }) => {
    const cdp = await context.newCDPSession(page);
    const send = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
    const [a, b, c, d] = await Promise.all([[1, 1], [3, 2], [5, 5], [8, 8]].map((p) => spot(page, ...p)));
    await send("touchStart", a); await send("touchMove", { x: (a.x + b.x) / 2, y: a.y }); await send("touchMove", b); await send("touchEnd");
    expect((await project(page)).buckets[0].base_cells).toEqual({ x: 1, y: 1, w: 3, d: 2 });
    await send("touchStart", c); await send("touchStart", c, d);
    await send("touchMove", { x: c.x - 60, y: c.y - 60 }, { x: d.x + 20, y: d.y + 20 }); await send("touchEnd");
    await expect(page.locator("#fit")).toBeVisible();
    expect((await project(page)).buckets).toHaveLength(1);
    await page.locator("#fit").tap();
    await expect(page.locator("#fit")).toBeHidden();
  });
});

test("a dropped engine download recovers on the next try", async ({ page, context }) => {
  let drop = true;
  await context.route("**/manifold.wasm", (route) => (drop ? route.abort() : route.continue()));
  const view = (v) => page.locator(`[data-act="view"][data-v="${v}"]:visible`).click();
  await view("3d");
  await expect(page.getByText("The 3D view couldn't load.")).toBeVisible();
  drop = false;
  errors.length = 0;
  await view("plan");
  await view("3d");
  await expect(page.locator("#canvas3d canvas")).toBeVisible();
});

test("the old /v2 address opens the same saved drawer", async ({ page }) => {
  await page.locator('[data-act="example"]:visible').click();
  await page.evaluate(() => localStorage.setItem("stl-cache:abc", "old"));
  await page.goto("/v2/?a=1#b");
  await expect(page).toHaveURL(/8123\/\?a=1#b$/);
  await expect(page.locator("#title")).toContainText("Workshop drawer");
  expect(await page.evaluate(() => localStorage.getItem("stl-cache:abc"))).toBe(null);
});
