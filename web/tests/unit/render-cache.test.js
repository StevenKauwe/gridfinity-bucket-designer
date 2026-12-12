import { webcrypto } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const renderStl = vi.hoisted(() => vi.fn());
vi.mock("../../src/openscad.js", () => ({ renderStl }));
import { cacheKey, clearRenderCache, generateBaseplateStl, generateBucketStl, renderGeometry } from "../../src/cad.js";
import { defaultBucket, defaultProject } from "../../src/models.js";

const MISS = { ok: false };
const MiB = 1024 * 1024;
const bin = Uint8Array.of(0, 127, 255);
const bin64 = "AH//";
const bucket = defaultBucket("sample", { x: 0, y: 0, w: 1, d: 1 }, { x: 0, y: 0, w: 42, d: 42 });
const project = defaultProject();
const renderBin = () => generateBucketStl(bucket, project);
const baseplate = (i) => ({ gridW: 1 + (i % 6), gridD: 1 + Math.floor(i / 6) });
const renderPlate = (i) => generateBaseplateStl(project, baseplate(i));
const plateKey = (i) => cacheKey("scad/baseplate.scad", {
  gridx: baseplate(i).gridW, gridy: baseplate(i).gridD, cell_mm: project.grid.cell_mm,
  style_plate: 0, style_hole: 0, enable_magnet: false,
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, no) => { resolve = ok; reject = no; });
  return { promise, resolve, reject };
}

function storage() {
  const data = {};
  Object.defineProperties(data, {
    getItem: { value: vi.fn((key) => data[key] ?? null) },
    setItem: { value: vi.fn((key, value) => { data[key] = String(value); }) },
    removeItem: { value: vi.fn((key) => { delete data[key]; }) },
  });
  return data;
}

let digest, fetchMock, saved;
beforeEach(() => {
  digest = vi.fn((algorithm, bytes) => webcrypto.subtle.digest(algorithm, bytes));
  fetchMock = vi.fn(async () => MISS);
  saved = storage();
  vi.stubGlobal("crypto", { subtle: { digest } });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("localStorage", saved);
  renderStl.mockReset();
  renderStl.mockResolvedValue(bin);
  clearRenderCache();
});
afterEach(() => vi.unstubAllGlobals());

describe("browser STL cache", () => {
  it("uses the existing digest; same cold signature hashes, looks up and renders once, then stays hot", async () => {
    const key = await cacheKey("scad/standard.scad", renderGeometry(bucket, project));
    // Existing main's cache key for a standard 42 × 42 bin, with the supportless lip.
    expect(key).toBe("b7155a31d6aab1c11251d737d06645014b3a238c00480bcede930e6d79820cd8");
    digest.mockClear();
    const gate = deferred();
    renderStl.mockReturnValue(gate.promise);
    const work = Promise.all(Array.from({ length: 12 }, renderBin));
    gate.resolve(bin);
    expect(await work).toEqual(Array(12).fill(bin));
    expect(digest).toHaveBeenCalledTimes(1);
    expect(saved.getItem).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname.split("/").at(-1)))
      .toEqual([key + ".stl.gz", key + ".stl"]);
    expect(renderStl).toHaveBeenCalledOnce();
    expect(saved.setItem).toHaveBeenCalledOnce();
    expect(await renderBin()).toBe(bin);
    expect(digest).toHaveBeenCalledTimes(1);
  });

  it("does distinct CAD work for overlapping different signatures", async () => {
    const shorter = { ...bucket, height_mm: bucket.height_mm - 7 };
    renderStl.mockImplementation(async (_, params) => Uint8Array.of(params.body_h));
    const [a, b, repeat] = await Promise.all([
      renderBin(), generateBucketStl(shorter, project), renderBin(),
    ]);
    expect(a).toEqual(Uint8Array.of(bucket.height_mm));
    expect(b).toEqual(Uint8Array.of(shorter.height_mm));
    expect(repeat).toBe(a);
    expect(digest).toHaveBeenCalledTimes(2);
    expect(renderStl).toHaveBeenCalledTimes(2);
  });

  it("shares a persisted hit without touching network / CAD, and a shipped gzip without hashing twice", async () => {
    saved["stl-cache:" + await plateKey(0)] = bin64;
    digest.mockClear();
    expect(await Promise.all([renderPlate(0), renderPlate(0)])).toEqual([bin, bin]);
    expect(saved.getItem).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(saved.setItem).not.toHaveBeenCalled();
    expect(digest).toHaveBeenCalledOnce();

    fetchMock.mockImplementation(async () => new Response(gzipSync(bin)));
    expect(await Promise.all([renderPlate(1), renderPlate(1)])).toEqual([bin, bin]);
    expect(digest).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(saved.setItem).toHaveBeenCalledOnce();
    expect(renderStl).not.toHaveBeenCalled();
  });

  it("still returns the exact older plain-cache bytes when gzip is corrupt", async () => {
    fetchMock.mockImplementation(async (url) => new Response(url.endsWith(".gz") ? "not gzip" : bin));
    expect(await renderBin()).toEqual(bin);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(renderStl).not.toHaveBeenCalled();
  });

  it.each(["digest", "CAD"])("shares %s errors but leaves the signature retryable", async (source) => {
    const fault = new Error(source);
    if (source === "digest") digest.mockRejectedValueOnce(fault);
    else renderStl.mockRejectedValueOnce(fault);
    const results = await Promise.allSettled([renderBin(), renderBin()]);
    expect(results).toEqual(Array(2).fill({ status: "rejected", reason: fault }));
    expect(digest).toHaveBeenCalledTimes(1);
    expect(await renderBin()).toEqual(bin);
    expect(digest).toHaveBeenCalledTimes(2);
    expect(renderStl).toHaveBeenCalledTimes(source === "digest" ? 1 : 2);
  });

  it.each([true, false])("clear isolates old work from a new same-key request (old finishes first: %s)", async (oldFirst) => {
    const old = deferred(), next = deferred(), oldStarted = deferred(), newStarted = deferred();
    const previous = Uint8Array.of(1), replacement = Uint8Array.of(2);
    renderStl.mockImplementationOnce(() => { oldStarted.resolve(); return old.promise; })
      .mockImplementationOnce(() => { newStarted.resolve(); return next.promise; });
    saved["not-cache"] = "preserve";
    const first = renderBin();
    await oldStarted.promise;
    clearRenderCache();
    const second = renderBin();
    await newStarted.promise;

    if (oldFirst) {
      old.resolve(previous);
      expect(await first).toBe(previous);
      expect(saved.setItem).not.toHaveBeenCalled();
      const overlap = renderBin();
      next.resolve(replacement);
      expect(await overlap).toBe(replacement);
      expect(await second).toBe(replacement);
    } else {
      next.resolve(replacement);
      expect(await second).toBe(replacement);
      old.resolve(previous);
      expect(await first).toBe(previous);
    }
    expect(await renderBin()).toBe(replacement);
    expect(renderStl).toHaveBeenCalledTimes(2);
    expect(saved.setItem).toHaveBeenCalledOnce();
    expect(saved["not-cache"]).toBe("preserve");
  });

  it("also isolates work that was still hashing when the cache was cleared", async () => {
    const hash = deferred();
    digest.mockImplementationOnce((algorithm, data) =>
      hash.promise.then(() => webcrypto.subtle.digest(algorithm, data)));
    const old = renderBin();
    clearRenderCache();
    hash.resolve();
    expect(await old).toBe(bin);
    expect(saved.setItem).not.toHaveBeenCalled();
    expect(await renderBin()).toBe(bin);
    expect(renderStl).toHaveBeenCalledTimes(2);
  });

  it("clears completed values from both application tiers", async () => {
    expect(await renderBin()).toBe(bin);
    expect(Object.keys(saved)).toHaveLength(1);
    clearRenderCache();
    expect(Object.keys(saved)).toHaveLength(0);
    expect(await renderBin()).toBe(bin);
    expect(renderStl).toHaveBeenCalledTimes(2);
  });

  it.each(["localStorage", "shipped", "worker"])("limits memory to 32 entries from %s", async (tier) => {
    if (tier === "localStorage") {
      for (let i = 0; i < 33; ++i) saved["stl-cache:" + await plateKey(i)] = bin64;
    } else if (tier === "shipped") {
      fetchMock.mockImplementation(async (url) => url.endsWith(".gz") ? MISS : new Response(bin));
    }
    digest.mockClear();
    for (let i = 0; i < 33; ++i) expect(await renderPlate(i)).toEqual(bin);
    expect(digest).toHaveBeenCalledTimes(33);
    await renderPlate(32);
    expect(digest).toHaveBeenCalledTimes(33);
    expect(await renderPlate(0)).toEqual(bin);
    expect(digest).toHaveBeenCalledTimes(34);
  });

  it("enforces a shared byte budget and does not displace hot entries for oversize meshes", async () => {
    const persisted = await plateKey(0), shipped = await plateKey(1), huge = await plateKey(3);
    const atobOriginal = atob;
    saved["stl-cache:" + persisted] = "large-seeded-fixture";
    vi.stubGlobal("atob", (value) => value === "large-seeded-fixture" ? "x".repeat(7 * MiB) : atobOriginal(value));
    const nine = new ArrayBuffer(9 * MiB), oversize = new ArrayBuffer(25 * MiB);
    fetchMock.mockImplementation(async (url) => {
      if (url.endsWith(shipped + ".stl")) return { ok: true, arrayBuffer: async () => nine };
      if (url.endsWith(huge + ".stl")) return { ok: true, arrayBuffer: async () => oversize };
      return MISS;
    });
    renderStl.mockResolvedValue(new Uint8Array(nine.slice(0)));
    digest.mockClear();
    expect((await renderPlate(0)).length).toBe(7 * MiB);
    expect((await renderPlate(1)).length).toBe(9 * MiB);
    expect((await renderPlate(2)).length).toBe(9 * MiB);
    expect(digest).toHaveBeenCalledTimes(3);

    // 7 + 9 + 9 MiB crossed the 24 MiB budget. The oldest item is no longer hot.
    await renderPlate(1);
    await renderPlate(2);
    expect(digest).toHaveBeenCalledTimes(3);
    await renderPlate(0);
    expect(digest).toHaveBeenCalledTimes(4);

    // An individually oversized render is still usable and doesn't evict the warm small value.
    await renderPlate(4);
    expect((await renderPlate(3)).length).toBe(25 * MiB);
    expect((await renderPlate(3)).length).toBe(25 * MiB);
    expect(digest).toHaveBeenCalledTimes(7);
    await renderPlate(4);
    expect(digest).toHaveBeenCalledTimes(7);
  });

  it("still delivers and reuses the mesh when persistent storage is over quota", async () => {
    saved["unrelated:project"] = "keep";
    saved.setItem.mockImplementation(() => { throw new DOMException("quota", "QuotaExceededError"); });
    expect(await renderBin()).toBe(bin);
    expect(await renderBin()).toBe(bin);
    expect(renderStl).toHaveBeenCalledOnce();
    expect(digest).toHaveBeenCalledOnce();
    expect(saved["unrelated:project"]).toBe("keep");
  });
});
