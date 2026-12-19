import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";

const script = readFileSync(new URL("../../src/openscad-render-worker.js", import.meta.url), "utf8");

test("registers runtime hooks before loading the classic script, mounts files in order and runs exactly once", async () => {
  const fs = { mkdir:vi.fn(), writeFile:vi.fn(), readFile:vi.fn(() => new Uint8Array(84)) };
  const callMain = vi.fn(() => 0);
  const scope = { location:{href:"https://example.test/project/src/openscad-render-worker.js"}, postMessage:vi.fn() };
  const importScripts = vi.fn(() => {
    // A synchronously instantiated precompiled module can already be ready
    // before the script returns.
    expect(scope.OpenSCAD.locateFile("openscad.wasm")).toBe(
      "https://example.test/project/vendor/openscad/openscad.wasm",
    );
    expect(scope.OpenSCAD.noInitialRun).toBe(true);
    Object.assign(scope.OpenSCAD,{ FS:fs, callMain });
    scope.OpenSCAD.onRuntimeInitialized();
  });
  runInNewContext(script,{self:scope,URL,importScripts});
  await scope.onmessage({ data:{
    wasm:null, files:[["scad/standard.scad","bin"], ["vendor/config.scad","library"]],
    scadPath:"scad/standard.scad", params:{ size:[1,2], name:"a", lip:true },
  } });
  expect(importScripts).toHaveBeenCalledExactlyOnceWith("https://example.test/project/vendor/openscad/openscad.wasm.js");
  expect(scope.OpenSCAD).toBeUndefined();
  expect(fs.writeFile.mock.calls).toEqual([["/scad/standard.scad","bin"],["/vendor/config.scad","library"]]);
  expect(callMain).toHaveBeenCalledExactlyOnceWith([
    "-o","/output/out.stl","--export-format","binstl","-D","size=[1,2]","-D",'name="a"',"-D","lip=true","/scad/standard.scad",
  ]);
  const bytes = fs.readFile.mock.results[0].value;
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ok:true,bytes}, [bytes.buffer]);
});
