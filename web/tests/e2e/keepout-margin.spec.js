import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";

const bins = {
  A: { id: "a", name: "A", base_cells: { x: 0, y: 0, w: 5, d: 5 }, body_mm: { x: 0.1, y: 0.1, w: 200, d: 190 }, height_mm: 42 },
  B: { id: "b", name: "B", base_cells: { x: 6, y: 0, w: 2, d: 5 }, body_mm: { x: 252.1, y: 0.1, w: 50, d: 209.8 }, height_mm: 42 },
};
const profile = { version: "02.09.02.62", printer_settings_id: "Keepout test", print_settings_id: "Standard",
  filament_settings_id: ["PLA"], printable_area: ["0x0", "210x0", "210x195", "0x195"],
  bed_exclude_area: ["0x0", "8x0", "8x8", "0x8"], printable_height: "100" };
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function extract(file, width, depth) {
  const zip = await JSZip.loadAsync(file, { checkCRC32: true });
  const model = await zip.file("3D/3dmodel.model").async("string");
  const settings = await zip.file("Metadata/model_settings.config").async("string");
  const resources = new Map([...model.matchAll(/<object id="(\d+)"[^>]*>(.*?)<\/object>/g)].map(([, id, data]) => [id, data]));
  const names = new Map([...settings.matchAll(/<object id="(\d+)"><metadata key="name" value="([^"]+)"/g)].map(([, id, name]) => [id, name]));
  const plates = [...settings.matchAll(/<plate>(.*?)<\/plate>/g)].map(([, plate]) => [...plate.matchAll(/key="object_id" value="(\d+)"/g)].map(([, id]) => id));
  const cols = Math.ceil(Math.sqrt(plates.length));
  const models = {};
  for (const [, id, transform] of model.matchAll(/<item objectid="(\d+)" transform="([^"]+)"/g)) {
    const [a,b,,c,d,,,,,x,y] = transform.split(" ").map(Number);
    const mesh = resources.get(resources.get(id).match(/<component objectid="(\d+)"/)[1]);
    const plate = plates.findIndex((p) => p.includes(id));
    const dx = x - (plate % cols) * width * 1.2, dy = y + Math.floor(plate / cols) * depth * 1.2;
    const vertices = [...mesh.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/g)].map(([,u,v,z]) => [a*u+c*v+dx,b*u+d*v+dy,+z]);
    expect(vertices.length).toBeGreaterThan(50);
    const bounds = [0,1,2].map((axis) => [Math.min(...vertices.map((v) => v[axis])), Math.max(...vertices.map((v) => v[axis]))]);
    models[names.get(id)] = { plate, bounds, mesh: hash(mesh), turn: [a,b,c,d] };
  }
  return { models, plates: plates.map((p) => p.map((id) => names.get(id)).sort()), profile: JSON.parse(await zip.file("Metadata/project_settings.config").async("string")) };
}

for (const order of [["B","A"],["A"],["A","B"]]) test(`packs ${order.join(" then ")} at a tight imported corner exclusion`, async ({ page }, info) => {
  const errors = [];page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  const project = { name: "Keepout", drawer: { width_mm: 336, depth_mm: 210, height_mm: 80 }, buckets: order.map((id)=>bins[id]) };
  await page.locator("#file").setInputFiles({ name:"keepout.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(project)) });
  await expect(page.locator("#svg .bin")).toHaveCount(order.length);
  const open = async () => {
    await page.locator('[data-act="print"]:visible').click();
    await page.locator('[data-act="format"][data-v="bambu"]').click();
    await page.locator('[data-want="plate"]').uncheck();
    await page.locator('[data-want="file"]').uncheck();
  };
  const button = page.locator('[data-act="download"]');
  const save = async (label) => {
    await expect(button).toBeEnabled({timeout:60_000});
    const [download] = await Promise.all([page.waitForEvent("download"),button.click()]);
    expect(download.suggestedFilename()).toBe("keepout.3mf");
    await download.saveAs(info.outputPath(`${label}.3mf`));
    return readFile(await download.path());
  };
  await open();
  const normal = await extract(await save("stock"),256,256);
  await open();
  const importProfile = async (settings, bed) => {
    const own = new JSZip().file("Metadata/project_settings.config", JSON.stringify(settings));
    await page.locator("#settingsFile").setInputFiles({name:"keepout.3mf",mimeType:"model/3mf",buffer:await own.generateAsync({type:"nodebuffer"})});
    await expect(page.locator(".own")).toContainText(bed);
  };
  await importProfile(profile,"210 × 195 mm");
  await expect.poll(async () => await button.isEnabled() || /won't fit the usable/.test(await page.locator("#print").innerText()), { timeout: 60_000 }).toBe(true);
  expect(await page.locator("#print").innerText()).not.toContain("won't fit the usable");
  await expect(page.locator(".plate-plan")).toContainText(`${order.length} ${order.length===1?"plate":"plates"}`);
  const packed = await extract(await save("imported"),210,195);
  expect(packed.profile).toEqual(profile);
  expect(packed.plates).toHaveLength(order.length);
  expect(Object.keys(packed.models).sort()).toEqual([...order].sort());
  for (const name of order) {
    const { bounds: [[x,right],[y,top],[z,zTop]], mesh } = packed.models[name];
    expect(mesh).toBe(normal.models[name].mesh);
    expect(x).toBeGreaterThanOrEqual(-0.001);expect(right).toBeLessThanOrEqual(210.001);
    expect(y).toBeGreaterThanOrEqual(-0.001);expect(top).toBeLessThanOrEqual(195.001);
    expect(x>=8.999 || y>=8.999).toBe(true);
    expect(z).toBeCloseTo(0,3);expect(zTop).toBeCloseTo(42,3);
    expect(right-x).toBeCloseTo(name==="A"?200:209.8,3);
    expect(top-y).toBeCloseTo(name==="A"?190:50,3);
  }
  if (order.length === 1) {
    // Real editor controls: a piece larger than the bed, and a genuinely
    // blocked exclusion. Both must remain impossible to download as a project.
    await open();
    await importProfile({...profile, printable_area:["0x0","199x0","199x189","0x189"]},"199 × 189 mm");
    await expect(page.locator("#print")).toContainText("won't fit the usable 199 × 189 mm bed");
    await expect(button).toBeDisabled();
    await importProfile({...profile, bed_exclude_area:["0x0","10x0","10x8","0x8"]},"210 × 195 mm");
    await expect(page.locator("#print")).toContainText("won't fit the usable 210 × 195 mm bed");
    await expect(button).toBeDisabled();
  }
  expect(errors).toEqual([]);
  console.log("Read back from actual 3MF:",JSON.stringify({order,models:packed.models,plates:packed.plates}));
});
