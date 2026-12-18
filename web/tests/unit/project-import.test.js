import { expect, test } from "vitest";
import { defaultBucket, defaultProject, parseImportedProject } from "../../src/models.js";

function fixture() {
  const project = defaultProject();
  const bucket = (id, x, height_mm) => ({
    ...defaultBucket(id, { x, y: 0, w: 1, d: 1 }, { x: x * 42, y: 0, w: 42, d: 42 }),
    name: "Same display name",
    height_mm,
  });
  project.buckets = [bucket("short-bin", 0, 21), bucket("tall-bin", 1, 35)];
  return project;
}

test("a project import rejects duplicate IDs on different buckets", () => {
  const project = fixture();
  project.buckets[1].id = project.buckets[0].id;
  expect(() => parseImportedProject(JSON.stringify(project))).toThrow('Duplicate bucket ID "short-bin".');
});

test("an import preserves distinct IDs, allows repeated names, and hydrates legacy cells", () => {
  const project = fixture();
  const legacy = structuredClone(project);
  delete legacy.buckets[1].cells_xy;
  expect(parseImportedProject(JSON.stringify(legacy))).toEqual(project);
});
