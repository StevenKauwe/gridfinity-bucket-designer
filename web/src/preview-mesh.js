// CPU mesh preparation, before uploading the final interleaved buffer to WebGL.
// The shipped WASM module is loaded on the first preview, never for STL export.
import * as THREE from "three";

let kernelPromise;
export function getPreviewKernel() {
  return kernelPromise ??= (async () => {
    const res = await fetch(new URL("../wasm/preview-mesh.wasm", import.meta.url));
    if (!res.ok) throw new Error("HTTP " + res.status);
    const { instance } = await WebAssembly.instantiate(await res.arrayBuffer());
    return instance.exports;
  })().catch((e) => {
    console.warn("Preview mesh accelerator unavailable; using Three.js", e);
    return null;
  });
}

async function legacyGeometry(bytes) {
  const { STLLoader } = await import("three/addons/loaders/STLLoader.js");
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const geom = new STLLoader().parse(buf);
  geom.computeVertexNormals();
  geom.computeBoundingBox();
  return geom;
}

export async function previewGeometry(bytes, kernel) {
  if (!kernel || bytes.byteLength < 84) return legacyGeometry(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = view.getUint32(80, true);
  if (n === 0 || 84 + 50 * n !== bytes.byteLength) return legacyGeometry(bytes);
  // Preserve STLLoader's optional Magics color attributes on such files.
  for (let i = 0; i < 70; i++) {
    if (view.getUint32(i) === 0x434f4c4f && bytes[i + 4] === 0x52 && bytes[i + 5] === 0x3d) {
      return legacyGeometry(bytes);
    }
  }

  const cap = kernel.capacity();
  const mem = kernel.memory.buffer;
  const input = new Uint8Array(mem, kernel.input_ptr(), cap * 50);
  const output = new Float32Array(mem, kernel.output_ptr(), cap * 18);
  const limits = new Float32Array(mem, kernel.bounds_ptr(), 6);
  const vertices = new Float32Array(n * 18);
  const box = new THREE.Box3();
  for (let start = 0; start < n; start += cap) {
    const count = Math.min(n - start, cap);
    input.set(bytes.subarray(84 + start * 50, 84 + (start + count) * 50));
    if (!kernel.decode_chunk(count)) return legacyGeometry(bytes);
    vertices.set(output.subarray(0, count * 18), start * 18);
    box.min.x = Math.min(box.min.x, limits[0]);
    box.min.y = Math.min(box.min.y, limits[1]);
    box.min.z = Math.min(box.min.z, limits[2]);
    box.max.x = Math.max(box.max.x, limits[3]);
    box.max.y = Math.max(box.max.y, limits[4]);
    box.max.z = Math.max(box.max.z, limits[5]);
  }
  const buffer = new THREE.InterleavedBuffer(vertices, 6);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.InterleavedBufferAttribute(buffer, 3, 0));
  geom.setAttribute("normal", new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  geom.boundingBox = box;
  return geom;
}
