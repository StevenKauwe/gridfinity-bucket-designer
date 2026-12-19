// A disposable classic worker, so the pinned Emscripten script can be loaded
// directly with its startup hooks installed before it starts the runtime.
const engineRoot = new URL("../vendor/openscad/", self.location.href);

function start(wasm) {
  return new Promise((resolve, reject) => {
    const options = {
      noInitialRun: true,
      INITIAL_MEMORY: 256 * 1024 * 1024,
      locateFile: path => new URL(path, engineRoot).href,
      onRuntimeInitialized: () => resolve(options),
      onAbort: reason => reject(new Error("OpenSCAD aborted: " + reason)),
    };
    if (wasm) {
      options.instantiateWasm = (imports, ready) => {
        try {
          const instance = new WebAssembly.Instance(wasm, imports);
          ready(instance, wasm);
          return instance.exports;
        } catch (error) {
          reject(error);
          return {};
        }
      };
    }
    self.OpenSCAD = options;
    try {
      importScripts(new URL("openscad.wasm.js", engineRoot).href);
    } finally {
      delete self.OpenSCAD;
    }
  });
}

function mount(fs, path, text) {
  let current = "";
  for (const name of path.split("/").slice(0, -1)) {
    current += "/" + name;
    try { fs.mkdir(current); } catch (_) { /* exists */ }
  }
  fs.writeFile("/" + path, text);
}

function formatParam(v) {
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "0";
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(formatParam).join(",") + "]";
  throw new Error(`Unsupported SCAD param: ${v}`);
}


self.onmessage = async ({ data: { wasm, files, scadPath, params } }) => {
  try {
    const engine = await start(wasm);
    for (const [path, text] of files) mount(engine.FS, path, text);
    engine.FS.mkdir("/output");
    const out = "/output/out.stl";
    const args = ["-o", out, "--export-format", "binstl"];
    for (const [name, value] of Object.entries(params)) {
      args.push("-D", name + "=" + formatParam(value));
    }
    args.push("/" + scadPath);
    const code = engine.callMain(args);
    if (code !== 0 && code !== undefined) throw new Error("openscad exited with code " + code);
    const bytes = engine.FS.readFile(out);
    self.postMessage({ ok: true, bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ ok: false, message: error?.message || String(error) });
  }
};
