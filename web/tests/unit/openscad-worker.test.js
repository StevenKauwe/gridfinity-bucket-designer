import { afterEach, expect, test, vi } from "vitest";

const openscad = vi.hoisted(() => vi.fn());
vi.mock("../../vendor/openscad/openscad.js", () => ({ default: openscad }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  openscad.mockReset();
});

async function newWorker(fetch) {
  const scope = { postMessage: vi.fn() };
  const bytes = new Uint8Array(84);
  const fs = { mkdir: vi.fn(), writeFile: vi.fn(), unlink: vi.fn(), readFile: vi.fn(() => bytes) };
  const callMain = vi.fn(() => 0);
  openscad.mockResolvedValue({ FS: fs, callMain });
  vi.stubGlobal("self", scope);
  vi.stubGlobal("fetch", fetch);
  await import("../../src/openscad-worker.js");
  const request = (id, scadPath = "scad/standard.scad") =>
    scope.onmessage({ data: { id, scadPath, params: {} } });
  return { bytes, fs, callMain, request, scope };
}

test("starts independent SCAD reads together, then mounts successful texts in list order", async () => {
  const pending = [];
  const fetch = vi.fn(url => new Promise((resolve, reject) => {
    const path = "/" + String(url).split("/web/").pop();
    pending.push({ path, resolve, reject });
  }));
  const { bytes, fs, callMain, request, scope } = await newWorker(fetch);
  const draw = request(1);

  // The first fetch is still pending when both later wrapper reads begin.
  await vi.waitFor(() => {
    expect(pending.slice(0, 3).map(x => x.path)).toEqual([
      "/scad/standard.scad", "/scad/baseplate.scad", "/scad/overflow.scad",
    ]);
  });
  expect(callMain).not.toHaveBeenCalled();

  const first = pending[0];
  first.resolve({ ok: true, text: async () => first.path });
  // A ready file is written even if the remaining reads have not finished.
  await vi.waitFor(() => expect(fs.writeFile.mock.calls).toEqual([[first.path, first.path]]));
  expect(callMain).not.toHaveBeenCalled();

  const missing = pending[2];
  const disconnected = pending.at(-1);
  const expected = pending.filter(x => x !== missing && x !== disconnected).map(x => x.path);
  for (const p of pending.slice(1).reverse()) {
    if (p === missing) p.resolve({ ok: false });
    else if (p === disconnected) p.reject(new TypeError("Failed to fetch"));
    else p.resolve({ ok: true, text: async () => p.path });
  }
  await draw;
  expect(fs.writeFile.mock.calls).toEqual(expected.map(path => [path, path]));
  expect(callMain).toHaveBeenCalledWith(["-o", "/output/out.stl", "--export-format", "binstl", "/scad/standard.scad"]);
  expect(scope.postMessage).toHaveBeenLastCalledWith({ id: 1, ok: true, bytes }, [bytes.buffer]);

  const firstMountFetches = pending.length;
  fetch.mockRejectedValue(new Error("unexpected remount"));
  await request(2, "scad/baseplate.scad");
  expect(fetch).toHaveBeenCalledTimes(firstMountFetches);
  expect(callMain).toHaveBeenCalledTimes(2);
  expect(openscad).toHaveBeenCalledTimes(1);
});

test("reports the first failed body in mount order and lets a later request remount", async () => {
  let fail = true;
  const fetch = vi.fn(async (url) => ({
    ok: true,
    async text() {
      if (fail && url.endsWith("/scad/standard.scad")) {
        await Promise.resolve();
        await Promise.resolve();
        throw new Error("body read failed");
      }
      if (fail && url.endsWith("/scad/baseplate.scad")) throw new Error("later body failed");
      return url;
    },
  }));
  const { bytes, request, callMain, scope } = await newWorker(fetch);
  await request(1);
  expect(callMain).not.toHaveBeenCalled();
  expect(scope.postMessage).toHaveBeenLastCalledWith({ id: 1, ok: false, message: "body read failed" });

  fail = false;
  await request(2);
  expect(callMain).toHaveBeenCalledTimes(1);
  expect(scope.postMessage).toHaveBeenLastCalledWith({ id: 2, ok: true, bytes }, [bytes.buffer]);
});

test("reports the first body failure without waiting for a later response", async () => {
  let releaseLater;
  let laterStarted = false;
  const later = new Promise((resolve) => { releaseLater = resolve; });
  const fetch = vi.fn(async (url) => {
    if (url.endsWith("/scad/standard.scad")) {
      return { ok: true, async text() { throw new Error("first body failed"); } };
    }
    if (url.endsWith("/scad/baseplate.scad")) {
      laterStarted = true;
      return later;
    }
    return { ok: false };
  });
  const { request, callMain, scope } = await newWorker(fetch);
  const draw = request(1);

  try {
    await vi.waitFor(() => {
      expect(laterStarted).toBe(true);
      expect(scope.postMessage).toHaveBeenCalledWith({ id: 1, ok: false, message: "first body failed" });
    });
    await draw;
    expect(callMain).not.toHaveBeenCalled();
  } finally {
    releaseLater({ ok: false });
    await draw;
  }
});
