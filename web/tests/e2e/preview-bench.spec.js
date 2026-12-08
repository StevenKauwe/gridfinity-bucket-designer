// Diagnostic only: compare mesh preparation after fetch/decompression, not CAD
// rendering, GPU draw time, cold load, or phone frame rate. No timing gate.
import { test } from "@playwright/test";

test("preview mesh preparation benchmark", async ({ page, browser, browserName }) => {
  test.skip(!process.env.PREVIEW_BENCH, "Run npm run bench:preview to collect timings");
  await page.goto("/");
  const results = await page.evaluate(async () => {
    const { getPreviewKernel, previewGeometry } = await import("/src/preview-mesh.js");
    const kernel = await getPreviewKernel();
    if (!kernel) throw new Error("WASM accelerator unavailable");
    const cases = [
      "baseplate/b456dfbed925b0331435df8747bb1a3bbe0a1deaaa887404410518bd50496a2a",
      "standard/7a195f6bcf4a8c3f64ee962cdc3790555cf33263186beea565b40bfd2d9e3301",
      "standard/808a1474ff1befeb98ee76212fb15a09f0ffa794e32528b23460d8e22f56e8c3",
    ];
    const rows = [];
    for (const name of cases) {
      const res = await fetch("/cache/" + name + ".stl.gz");
      if (!res.ok) throw new Error("Missing benchmark input: " + name);
      const bytes = new Uint8Array(await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
      const triangles = (bytes.length - 84) / 50;
      const inner = triangles < 1000 ? 40 : triangles < 30000 ? 4 : 1;
      const times = { legacy: [], rust: [] };
      for (let i = -4; i < 15; ++i) {
        for (const kind of i % 2 ? ["rust", "legacy"] : ["legacy", "rust"]) {
          const start = performance.now();
          for (let j = 0; j < inner; ++j) {
            const geom = await previewGeometry(bytes, kind === "rust" ? kernel : null);
            if (geom.attributes.position.count !== triangles * 3) throw new Error("Unexpected output");
            geom.dispose();
          }
          if (i >= 0) times[kind].push((performance.now() - start) / inner);
        }
      }
      const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
      rows.push({ triangles, runs: 15, inner, legacyMedianMs: median(times.legacy), rustMedianMs: median(times.rust) });
    }
    return rows;
  });
  console.log(JSON.stringify({ browser: browserName, version: browser.version(), results }, null, 2));
});
