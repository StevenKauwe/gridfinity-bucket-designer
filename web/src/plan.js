// The drawer from above, as SVG in millimetres.
import { binOutline, cellGroups } from "./geometry.js";
import { gridSize } from "./layout.js";

export const FRAME = 8;
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const n = (v) => +v.toFixed(2);

export function roundPath(points, r) {
  const parts = points.map((b, i) => {
    const a = points.at(i - 1), c = points[(i + 1) % points.length];
    const toward = (q) => {
      const len = Math.hypot(q[0] - b[0], q[1] - b[1]) || 1, t = Math.min(r, len / 2) / len;
      return `${n(b[0] + (q[0] - b[0]) * t)} ${n(b[1] + (q[1] - b[1]) * t)}`;
    };
    return `${i ? "L" : "M"}${toward(a)}Q${n(b[0])} ${n(b[1])} ${toward(c)}`;
  });
  return `${parts.join("")}Z`;
}

export function outlinePath(bin, cell, inset, r, dy = 0) {
  return cellGroups(bin.cells_xy).flatMap((g) => binOutline(g, bin, cell).loops).map((loop) => roundPath(
    loop.map((c) => [c.x + (-c.py - c.dy) * inset, -(c.y + (c.px + c.dx) * inset) + dy]), r)).join("");
}

/** Biggest rectangle of cells in the bin: where its label goes. */
export function labelBox(cells) {
  const has = new Set(cells.map((c) => c.join()));
  let best = null;
  for (const [x, y] of cells) {
    let w = Infinity;
    for (let d = 1; has.has(`${x},${y + d - 1}`); d++) {
      let run = 0;
      while (run < w && has.has(`${x + run},${y + d - 1}`)) run++;
      w = run;
      const score = w * d + w * 0.1;
      if (!best || score > best.score) best = { x, y, w, d, score };
    }
  }
  return best;
}

/** `px` is how many screen pixels one millimetre takes, so labels stay readable. */
export function planSvg(project, { selectedId, bad = new Set(), px }) {
  const { drawer, grid } = project;
  const cell = grid.cell_mm, W = drawer.width_mm, D = drawer.depth_mm;
  const { cols, rows, spareX, spareY } = gridSize(project);
  const font = Math.min(cell * 0.4, Math.max(11, Math.min(15, 12.5 * px)) / px);
  let sockets = "";
  for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) {
    const a = x * cell + 1.6, b = y * cell + 1.6, s = cell - 3.2;
    sockets += roundPath([[a, b], [a + s, b], [a + s, b + s], [a, b + s]], 4);
  }
  let out = `<rect x="${-FRAME}" y="${-FRAME}" width="${W + 2 * FRAME}" height="${D + 2 * FRAME}" rx="9" class="frame"/>
<rect width="${W}" height="${D}" class="floor"/><rect width="${W}" height="${D}" fill="url(#spare)"/>
<rect width="${cols * cell}" height="${rows * cell}" class="floor"/><path d="${sockets}" class="socket"/>`;
  const note = (size, at) => (size * px >= 16
    ? `<g transform="translate(${at})"><rect x="${-font * 3.6}" y="${-font * 0.75}" width="${font * 7.2}" height="${font * 1.5}" class="floor"/><text class="spare" y="${font * 0.35}" font-size="${n(font)}">${Math.round(size)} mm spare</text></g>` : "");
  if (cols && rows) {
    out += note(spareX, `${n(W - spareX / 2)} ${n(rows * cell / 2)}) rotate(-90`);
    out += note(spareY, `${n(cols * cell / 2)} ${n(D - spareY / 2)}`);
  }
  const bins = [...project.buckets].sort((a, b) => (a.id === selectedId) - (b.id === selectedId));
  for (const b of bins) {
    const cls = `bin${b.id === selectedId ? " on" : ""}${bad.has(b.id) ? " bad" : ""}`;
    const box = labelBox(b.cells_xy);
    const room = Math.floor((box.w * cell - 9) / (font * 0.54));
    const label = b.name.length <= room ? b.name : room >= 4 ? `${b.name.slice(0, room - 1).trim()}…` : "";
    out += `<g class="${cls}" data-bin="${esc(b.id)}"><path class="rim" d="${outlinePath(b, cell, 0.55, 4)}"/><path class="wall" d="${outlinePath(b, cell, 3.2, 2.8)}"/><path class="base" d="${outlinePath(b, cell, 4, 2.4, 2)}"/><path class="ring" d="${outlinePath(b, cell, -2, 6)}"/>
<text x="${n((box.x + box.w / 2) * cell)}" y="${n((box.y + box.d / 2) * cell + font * 0.35)}" font-size="${n(font)}">${esc(label)}</text></g>`;
  }
  return `<defs><pattern id="spare" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V14" stroke="#4B565B" stroke-width="2"/></pattern></defs>${out}<path id="draft"/>`;
}

export function miniShape(bin) {
  const { x, y, w, d } = bin.base_cells, s = 26 / Math.max(w, d);
  const path = cellGroups(bin.cells_xy).flatMap((g) => binOutline(g, { base_cells: bin.base_cells, body_mm: { x, y, w, d } }, 1).loops)
    .map((loop) => roundPath(loop.map((c) => [(c.x - x) * s + (26 - w * s) / 2, (-c.y - y) * s + (26 - d * s) / 2]), 2.5)).join("");
  return `<svg class="mini" aria-hidden="true" viewBox="-1 -1 28 28"><path d="${path}"/></svg>`;
}
