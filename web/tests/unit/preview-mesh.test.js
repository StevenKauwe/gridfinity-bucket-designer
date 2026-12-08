import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { previewGeometry } from "../../src/preview-mesh.js";

const wasm = readFileSync(new URL("../../wasm/preview-mesh.wasm", import.meta.url));
const { instance: { exports: kernel } } = await WebAssembly.instantiate(wasm);

function reference(bytes) {
  const g = new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}

async function check(bytes) {
  const expected = reference(bytes);
  const got = await previewGeometry(bytes, kernel);
  expect(got.attributes.position.isInterleavedBufferAttribute).toBe(true);
  expect(got.attributes.position.count).toBe(expected.attributes.position.count);
  expect(got.boundingBox).toEqual(expected.boundingBox);
  const actual = new Uint32Array(got.attributes.position.data.array.buffer);
  const positions = new Uint32Array(expected.attributes.position.array.buffer);
  const normals = new Uint32Array(expected.attributes.normal.array.buffer);
  for (let i = 0; i < positions.length; i++) {
    const j = Math.floor(i / 3) * 6 + (i % 3);
    if (actual[j] !== positions[i] || actual[j+3] !== normals[i]) {
      throw new Error("position/normal bit mismatch at " + i);
    }
  }
}

describe("Rust preview mesh", () => {
  it.each([
    "baseplate/b456dfbed925b0331435df8747bb1a3bbe0a1deaaa887404410518bd50496a2a",
    "standard/808a1474ff1befeb98ee76212fb15a09f0ffa794e32528b23460d8e22f56e8c3",
  ])("matches every Three.js position and normal bit and bounds: %s", async (name) => {
    const bytes = gunzipSync(readFileSync(new URL("../../cache/" + name + ".stl.gz", import.meta.url)));
    const digest = () => createHash("sha256").update(bytes).digest("hex");
    const original = digest();
    await check(bytes);
    expect(digest()).toEqual(original);
  });

  it("handles offset views, degenerate faces and ignored stale STL normals", async () => {
    const bytes = new Uint8Array(13 + 84 + 100).subarray(13);
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    dv.setUint32(80, 2, true);
    const coords = [[1,2,3, 1,2,3, 1,2,3], [-1,0,1, 7,-7,3, 2,11,-4]];
    coords.forEach((face, i) => {
      dv.setFloat32(84 + i*50, 77, true);
      face.forEach((x, j) => dv.setFloat32(96 + i*50 + j*4, x, true));
    });
    await check(bytes);
    expect((await previewGeometry(bytes, null)).attributes.position.isInterleavedBufferAttribute).toBeFalsy();
    bytes.set(new TextEncoder().encode("COLOR="));
    expect((await previewGeometry(bytes, kernel)).attributes.color).toBeDefined();
  });

  it("leaves ASCII input to the original loader", async () => {
    const ascii = new TextEncoder().encode("solid bin\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid bin\n");
    const g = await previewGeometry(ascii, kernel);
    expect(g.attributes.position.count).toBe(3);
    expect(g.attributes.position.isInterleavedBufferAttribute).toBeFalsy();
  });
});
