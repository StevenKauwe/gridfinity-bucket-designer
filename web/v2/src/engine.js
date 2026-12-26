// Geometry runs in a worker so dragging and scrolling never wait for it.
let worker;
let nextId = 0;
const waiting = new Map();

function start() {
  worker = new Worker(new URL("./engine-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data: { id, parts, error } }) => {
    const job = waiting.get(id);
    waiting.delete(id);
    if (error) job?.reject(new Error(error));
    else job?.resolve(parts);
  };
  worker.onerror = (event) => {
    for (const job of waiting.values()) job.reject(new Error(event.message || "The 3D engine could not start"));
    waiting.clear();
    worker.terminate();
    worker = null;
  };
}

function run(job, args) {
  if (!worker) start();
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, job, args });
  });
}

export const previewBin = (bucket, project) => run("preview", { bucket, project });
export const binStls = (bucket, project) => run("bin", { bucket, project });
export const binObjects = (bucket, project) => run("binObjects", { bucket, project });
export const plateObject = async (w, d, cell) => (await run("plateObjects", { w, d, cell }))[0];
export const baseplateStl = async (w, d, cell) => (await run("baseplate", { w, d, cell }))[0];
export const previewPlate = async (w, d, cell) => (await run("plate", { w, d, cell }))[0];
