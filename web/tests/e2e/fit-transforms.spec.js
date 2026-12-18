import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { defaultBucket, defaultProject } from "../../src/models.js";

const bodyFields = ["X", "Y", "W", "D"];
const keys = ["x", "y", "w", "d"];

const fixture = (baseY) => {
  const project = defaultProject();
  const bucket = defaultBucket("fit", { x: 1, y: baseY, w: 2, d: 1 },
    { x: 42, y: 42 * baseY, w: 84, d: 42 });
  bucket.include_lip = false; // The size oracle does not require a lip.
  project.buckets.push(bucket);
  return { name: "fit.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)) };
};

async function openProject(page, file) {
  await page.locator("#jsonFile").setInputFiles(file);
  await expect(page.locator("#bucketProps")).toBeHidden();
  await page.locator(".move-handle circle").click();
  await expect(page.locator("#bucketProps")).toBeVisible();
}

async function changeNumber(page, id, value) {
  const input = page.locator("#" + id);
  await input.fill(String(value));
  await input.blur();
}

async function saveFile(page, button, path, timeout = 20_000) {
  const pending = page.waitForEvent("download", { timeout });
  await page.locator(button).click();
  await (await pending).saveAs(path);
}

async function capture(page, info, stage) {
  const path = info.outputPath(stage + ".json");
  await saveFile(page, "#exportJson", path);
  const project = JSON.parse(await readFile(path, "utf8"));
  const b = project.buckets[0];
  const fields = [];
  for (const name of bodyFields) fields.push(Number(await page.locator("#propBody" + name).inputValue()));
  const cad = await page.evaluate(async (p) => {
    const { renderGeometry } = await import("/src/cad.js");
    const g = renderGeometry(p.buckets[0], p);
    return [g.body_w, g.body_d, g.base_offset_x, g.base_offset_y];
  }, project);
  return { path, fit: {
    base: keys.map((k) => b.base_cells[k]),
    cells: [...b.cells_xy].sort(([x0, y0], [x1, y1]) => x0 - x1 || y0 - y1),
    body: keys.map((k) => b.body_mm[k]), fields, cad,
  } };
}

function expected(base, body) {
  const [x, y, w, d] = base;
  const cells = [];
  for (let i = 0; i < w; i++) for (let j = 0; j < d; j++) cells.push([x + i, y + j]);
  return { base, cells, body, fields: body, cad: [body[2], body[3], x * 42 - body[0], y * 42 - body[1]] };
}

async function moveOneCell(page) {
  const box = await page.locator(".move-handle circle").boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 63, y - 63, { steps: 8 }); // 42 mm × 1.5 px/mm.
  await page.mouse.up();
}

function stlDimensions(bytes) {
  const triangles = bytes.readUInt32LE(80);
  expect(triangles).toBeGreaterThan(50);
  expect(bytes.length).toBe(84 + 50 * triangles);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < triangles; i++) {
    for (let v = 0; v < 3; v++) {
      for (let a = 0; a < 3; a++) {
        const pos = bytes.readFloatLE(84 + 50 * i + 12 + 12 * v + 4 * a);
        lo[a] = Math.min(lo[a], pos);
        hi[a] = Math.max(hi[a], pos);
      }
    }
  }
  return hi.map((value, a) => Number((value - lo[a]).toFixed(4)));
}

test("drag and rotate keep Gridfinity's default body clearance", async ({ page }, info) => {
  await page.goto("/");
  await openProject(page, fixture(2));
  await page.locator("#setGridfinityDefaults").click();
  const initial = await capture(page, info, "default-initial");

  await moveOneCell(page);
  const moved = await capture(page, info, "default-dragged");
  await page.locator("#rotateRight").click();
  const turned = await capture(page, info, "default-turned");
  await page.locator("#rotateLeft").click();
  const back = await capture(page, info, "default-turn-roundtrip");

  await openProject(page, turned.path);
  const reopened = await capture(page, info, "default-reopened");
  await page.locator("#resetBody").click();
  const reset = await capture(page, info, "default-reset");

  const expectedMoved = expected([2, 1, 2, 1], [84.25, 42.25, 83.5, 41.5]);
  const expectedTurned = expected([2, 1, 1, 2], [84.25, 42.25, 41.5, 83.5]);
  expect([initial, moved, turned, back, reopened, reset].map((s) => s.fit)).toEqual([
    expected([1, 2, 2, 1], [42.25, 84.25, 83.5, 41.5]),
    expectedMoved, expectedTurned, expectedMoved, expectedTurned,
    expected([2, 1, 1, 2], [84, 42, 42, 84]),
  ]);
});

test("an asymmetric body keeps its fitted dimensions and rotates its offsets in the saved project and STL",
  async ({ page }, info) => {
    await page.goto("/");
    await openProject(page, fixture(1));
    const custom = [39.75, 44.5, 89.5, 39.25];
    for (let i = 0; i < bodyFields.length; i++) await changeNumber(page, "propBody" + bodyFields[i], custom[i]);
    const initial = await capture(page, info, "explicit-initial");

    async function moveTo(x, y) {
      await changeNumber(page, "propBaseX", x);
      await changeNumber(page, "propBaseY", y);
    }
    await moveTo(3, 2);
    const moved = await capture(page, info, "explicit-moved");
    await moveTo(1, 1);
    const shiftBack = await capture(page, info, "explicit-move-roundtrip");
    await moveTo(3, 2);

    await page.locator("#rotateRight").click();
    const cw = await capture(page, info, "explicit-cw");
    await page.locator("#rotateLeft").click();
    const turnBack = await capture(page, info, "explicit-opposite-turns");
    await page.locator("#rotateLeft").click();
    const ccw = await capture(page, info, "explicit-ccw");
    await page.locator("#rotateRight").click();
    for (let i = 0; i < 4; i++) await page.locator("#rotateRight").click();
    const fullTurn = await capture(page, info, "explicit-four-turns");

    await openProject(page, cw.path);
    const reopened = await capture(page, info, "explicit-reopened");
    const stlPath = info.outputPath("explicit-cw.stl");
    await saveFile(page, "#exportStl", stlPath, 150_000);
    const dimensions = stlDimensions(await readFile(stlPath));
    await page.locator("#resetBody").click();
    const reset = await capture(page, info, "explicit-reset");

    const expectedInitial = expected([1, 1, 2, 1], custom);
    const expectedMoved = expected([3, 2, 2, 1], [123.75, 86.5, 89.5, 39.25]);
    const expectedCW = expected([3, 2, 1, 2], [126.25, 81.75, 39.25, 89.5]);
    const expectedCCW = expected([3, 2, 1, 2], [128.5, 80.75, 39.25, 89.5]);
    const expectedReset = expected([3, 2, 1, 2], [126, 84, 42, 84]);
    expect({
      fits: [initial, moved, shiftBack, cw, turnBack, ccw, fullTurn, reopened, reset].map((s) => s.fit),
      dimensions,
    }).toEqual({
      fits: [expectedInitial, expectedMoved, expectedInitial, expectedCW, expectedMoved, expectedCCW,
        expectedMoved, expectedCW, expectedReset],
      dimensions: [39.25, 89.5, 42],
    });
  });
