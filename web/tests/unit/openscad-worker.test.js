import { afterEach, expect, test, vi } from "vitest";

const moduleBytes = Uint8Array.from([0,97,115,109,1,0,0,0]); // An empty valid WASM module.
const engineResponse = () => new Response(moduleBytes);
const sourcePath = url => "/" + String(url).split("/web/").pop();
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function newWorker(fetch, { constructorError, cloneError = false } = {}) {
  const scope = { postMessage: vi.fn() };
  const children = [];
  class Child {
    constructor(url) {
      const error = constructorError?.();
      if (error) throw error;
      this.url = new URL(url);
      this.terminate = vi.fn();
      this.postMessage = vi.fn(({ wasm }) => {
        if (cloneError && wasm) throw new DOMException("not cloneable here", "DataCloneError");
      });
      children.push(this);
    }
    succeed() { this.onmessage({ data: { ok: true, bytes: new Uint8Array(84) } }); }
    fail(message) { this.onmessage({ data: { ok: false, message } }); }
  }
  vi.stubGlobal("Worker", Child);
  vi.stubGlobal("self", scope);
  vi.stubGlobal("fetch", fetch);
  await import("../../src/openscad-worker.js");
  const request = (id, scadPath = "scad/standard.scad", params = {}) =>
    scope.onmessage({ data: { id, scadPath, params } });
  return { request, children, scope };
}

test("overlapping commands use separate heaps, share successfully read assets, and keep source order", async () => {
  const pending = [];
  const engine = vi.fn(engineResponse);
  let firstBatch = true;
  const fetch = vi.fn(url => {
    if (String(url).endsWith(".wasm")) return engine();
    if (!firstBatch) return Promise.resolve({ ok: false });
    const d = deferred();
    pending.push({ path: sourcePath(url), ...d });
    return d.promise;
  });
  const { request, children, scope } = await newWorker(fetch);
  const first = request(1);
  const second = request(2, "scad/baseplate.scad", { n:1 });
  await vi.waitFor(() => {
    expect(pending.slice(0, 3).map(x => x.path)).toEqual([
      "/scad/standard.scad", "/scad/baseplate.scad", "/scad/overflow.scad",
    ]);
    expect(pending).toHaveLength(21);
  });
  expect(children).toHaveLength(0);
  const missing = pending[2];
  const failed = pending.at(-1);
  const expected = pending.filter(x => x !== missing && x !== failed);
  firstBatch = false;
  for (const item of [...pending].reverse()) {
    if (item === missing) item.resolve({ ok: false });
    else if (item === failed) item.reject(new TypeError("Failed to fetch"));
    else item.resolve({ ok: true, text: async () => item.path });
  }
  await vi.waitFor(() => expect(children).toHaveLength(1));
  expect(children[0].url.pathname).toMatch(/\/openscad-render-worker\.js$/);
  const firstMessage = children[0].postMessage.mock.calls[0][0];
  expect(firstMessage.files).toEqual(expected.map(v => [v.path.slice(1), v.path]));
  expect(firstMessage.scadPath).toBe("scad/standard.scad");
  expect(scope.postMessage).not.toHaveBeenCalled();

  children[0].succeed();
  await first;
  await vi.waitFor(() => expect(children).toHaveLength(2));
  expect(children[0].terminate).toHaveBeenCalledTimes(1);
  const secondMessage = children[1].postMessage.mock.calls[0][0];
  expect(secondMessage.files).toEqual(firstMessage.files);
  expect(secondMessage.wasm).toBe(firstMessage.wasm);
  expect(secondMessage.scadPath).toBe("scad/baseplate.scad");
  expect(secondMessage.params).toEqual({ n: 1 });
  expect(engine).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1 + 21 + 2);
  children[1].succeed();
  await second;
  expect(children[1].terminate).toHaveBeenCalledTimes(1);
  expect(scope.postMessage.mock.calls.map(([r, transfer]) => [r.id, r.ok, transfer[0] === r.bytes.buffer]))
    .toEqual([[1,true,true],[2,true,true]]);
});

test("reports a failed first source body immediately and retries it on a later job", async () => {
  let willFail = true;
  let laterStarted = false;
  const later = deferred();
  const fetch = vi.fn(async url => {
    const path = sourcePath(url);
    if (path.endsWith(".wasm")) return engineResponse();
    if (path.endsWith("/scad/standard.scad")) {
      return { ok:true, async text() { if (willFail) throw new Error("first body failed"); return "bin"; } };
    }
    if (path.endsWith("/scad/baseplate.scad")) { laterStarted = true; return later.promise; }
    return { ok: false };
  });
  const { request, children, scope } = await newWorker(fetch);
  const first = request(1);
  try {
    await vi.waitFor(() => {
      expect(laterStarted).toBe(true);
      expect(scope.postMessage).toHaveBeenCalledWith({ id:1, ok:false, message:"first body failed" });
    });
    expect(children).toHaveLength(0);
    await first;
  } finally {
    later.resolve({ ok:true, text: async () => "plate" });
    await first;
  }
  willFail = false;
  const second = request(2);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  expect(children[0].postMessage.mock.calls[0][0].files).toEqual([
    ["scad/standard.scad","bin"],["scad/baseplate.scad","plate"],
  ]);
  children[0].succeed();
  await second;
});

const assetFetcher = (url) => String(url).endsWith(".wasm") ? engineResponse() : {ok:false};

test("heap failure gets one fresh attempt before the queued job runs", async () => {
  const { request, children, scope } = await newWorker(vi.fn(async url => assetFetcher(url)));
  const first = request(11);
  const second = request(12, "scad/baseplate.scad");
  await vi.waitFor(() => expect(children).toHaveLength(1));
  children[0].fail("memory access out of bounds");
  await vi.waitFor(() => expect(children).toHaveLength(2));
  expect(children[0].terminate).toHaveBeenCalledTimes(1);
  expect(children[1].postMessage.mock.calls[0][0].scadPath).toBe("scad/standard.scad");
  children[1].fail("aborted");
  await first;
  expect(scope.postMessage).toHaveBeenLastCalledWith({ id:11, ok:false, message:"aborted (after recreate)" });
  await vi.waitFor(() => expect(children).toHaveLength(3));
  expect(children[1].terminate).toHaveBeenCalledTimes(1);
  expect(children[2].postMessage.mock.calls[0][0].scadPath).toBe("scad/baseplate.scad");
  children[2].succeed();
  await second;
  expect(children[2].terminate).toHaveBeenCalledTimes(1);
});

test("a failed engine download is not sticky", async () => {
  let tries = 0;
  const fetch = vi.fn(async url => {
    if (!String(url).endsWith(".wasm")) return { ok:false };
    return ++tries === 1 ? new Response("offline", {status:503}) : engineResponse();
  });
  const { request, children, scope } = await newWorker(fetch);
  await request(1);
  expect(children).toHaveLength(0);
  expect(scope.postMessage).toHaveBeenLastCalledWith({ id:1, ok:false, message:"Could not load OpenSCAD WASM (503)" });
  const second = request(2);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  expect(tries).toBe(2);
  children[0].succeed();
  await second;
});

test("worker startup and message failures release the lane", async () => {
  let failed = false;
  const constructorError = () => {
    if (failed) return undefined;
    failed = true;
    return new Error("worker constructor failed");
  };
  const { request, children, scope } = await newWorker(vi.fn(async url => assetFetcher(url)), { constructorError });
  await request(1);
  expect(scope.postMessage).toHaveBeenLastCalledWith({ id:1, ok:false, message:"worker constructor failed" });
  const second = request(2);
  const third = request(3);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  children[0].onerror({ message: "worker import failed" });
  await second;
  expect(scope.postMessage).toHaveBeenLastCalledWith({ id:2, ok:false, message:"worker import failed" });
  await vi.waitFor(() => expect(children).toHaveLength(2));
  children[1].onmessageerror();
  await third;
  expect(scope.postMessage).toHaveBeenLastCalledWith({ id:3, ok:false, message:"Could not read OpenSCAD worker result" });
  for (const child of children) expect(child.terminate).toHaveBeenCalledTimes(1);
});

test("falls back to the asset URL if a browser cannot clone the compiled module", async () => {
  const { request, children } = await newWorker(vi.fn(async url => assetFetcher(url)), { cloneError:true });
  const run = request(1);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  const [compiled, fallback] = children[0].postMessage.mock.calls.map(([value]) => value);
  expect(compiled.wasm).toBeInstanceOf(WebAssembly.Module);
  expect(fallback).toEqual({ ...compiled, wasm:null });
  children[0].succeed();
  await run;
  expect(children[0].terminate).toHaveBeenCalledTimes(1);
});
