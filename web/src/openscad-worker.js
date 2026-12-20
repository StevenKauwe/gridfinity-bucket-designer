// One ordered render lane. Reuse immutable inputs, never an OpenSCAD heap.
const SCAD_FILES = [
  "scad/standard.scad",
  "scad/baseplate.scad",
  "scad/overflow.scad",
  "vendor/gridfinity-rebuilt-openscad/gridfinity-rebuilt-baseplate.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/standard.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/base.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/bin.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/cutouts.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/gridfinity-baseplate.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/gridfinity-rebuilt-holes.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/gridfinity-rebuilt-utility.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/tab.scad",
  "vendor/gridfinity-rebuilt-openscad/src/core/wall.scad",
  "vendor/gridfinity-rebuilt-openscad/src/helpers/angles.scad",
  "vendor/gridfinity-rebuilt-openscad/src/helpers/dictionary.scad",
  "vendor/gridfinity-rebuilt-openscad/src/helpers/generic-helpers.scad",
  "vendor/gridfinity-rebuilt-openscad/src/helpers/grid.scad",
  "vendor/gridfinity-rebuilt-openscad/src/helpers/grid_element.scad",
  "vendor/gridfinity-rebuilt-openscad/src/helpers/list.scad",
  "vendor/gridfinity-rebuilt-openscad/src/helpers/shapes.scad",
  "vendor/gridfinity-rebuilt-openscad/src/external/threads-scad/threads.scad",
];

const engineURL = new URL("../vendor/openscad/openscad.wasm", import.meta.url);
const siteRoot = new URL("../", import.meta.url);
const sourceReads = new Map();
let engine;
let queue = Promise.resolve();

async function compileEngine() {
  const response = await fetch(engineURL);
  if (!response.ok) throw new Error("Could not load OpenSCAD WASM (" + response.status + ")");
  const mime = response.headers.get("Content-Type")?.split(";")[0].trim();
  if (mime === "application/wasm" && typeof WebAssembly.compileStreaming === "function") {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

function compiledEngine() {
  return engine ??= compileEngine().catch(error => {
    engine = undefined;
    throw error;
  });
}

function source(rel) {
  const saved = sourceReads.get(rel);
  if (saved) return saved;
  const read = (async () => {
    const res = await fetch(new URL(rel, siteRoot).href).catch(() => null);
    return res?.ok ? await res.text() : null;
  })();
  sourceReads.set(rel, read);
  // Retry missing or failed inputs on future jobs, not successful downloads.
  read.then(text => { if (text === null) sourceReads.delete(rel); },
    () => sourceReads.delete(rel));
  return read;
}

async function sourceFiles() {
  // Keep source order and settle each read immediately so a failed first body
  // is never held behind a slow later response.
  const reads = SCAD_FILES.map(rel => source(rel).then(
    text => ({ ok: true, rel, text }),
    error => ({ ok: false, error }),
  ));
  const files = [];
  for (const read of reads) {
    const result = await read;
    if (!result.ok) throw result.error;
    if (result.text !== null) files.push([result.rel, result.text]);
  }
  return files;
}

async function render(scadPath, params) {
  const [wasm, files] = await Promise.all([compiledEngine(), sourceFiles()]);
  // callMain belongs to a CLI runtime. A child handles exactly one job and
  // releases its virtual filesystem and heap even when start/render fails.
  let child;
  try {
    return await new Promise((resolve, reject) => {
      child = new Worker(new URL("./openscad-render-worker.js", import.meta.url));
      child.onmessage = ({ data }) => {
        if (data.ok) resolve(data.bytes);
        else reject(new Error(data.message || "OpenSCAD render failed"));
      };
      child.onerror = error => reject(new Error(error.message || "OpenSCAD worker failed"));
      child.onmessageerror = () => reject(new Error("Could not read OpenSCAD worker result"));
      const message = { wasm, files, scadPath, params };
      try {
        child.postMessage(message);
      } catch (error) {
        // A browser that cannot clone a compiled module can still load it
        // from the regular asset URL inside the isolated worker.
        if (error?.name !== "DataCloneError") throw error;
        child.postMessage({ ...message, wasm: null });
      }
    });
  } finally {
    child?.terminate();
  }
}

function messageOf(error) {
  return error?.message || String(error);
}

async function handle({ id, scadPath, params }) {
  try {
    const bytes = await render(scadPath, params);
    self.postMessage({ id, ok: true, bytes }, [bytes.buffer]);
  } catch (error) {
    const message = messageOf(error);
    if (/memory access out of bounds|abort|RuntimeError/i.test(message)) {
      try {
        const bytes = await render(scadPath, params);
        self.postMessage({ id, ok: true, bytes }, [bytes.buffer]);
      } catch (retryError) {
        self.postMessage({ id, ok: false, message: messageOf(retryError) + " (after recreate)" });
      }
    } else {
      self.postMessage({ id, ok: false, message });
    }
  }
}

self.onmessage = ({ data }) => {
  const job = queue.then(() => handle(data));
  queue = job.catch(() => {});
  return job;
};
