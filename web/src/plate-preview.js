// Read-only guide to the same plan that becomes the build items in the 3MF.
import { esc, outlinePath } from "./plan.js";

const palette = ["#2789e8", "#eb7623", "#36ab60", "#e563a0", "#9670ed", "#16a7a7", "#d39a0c", "#bc6952"];
const color = (i) => palette[i] ?? `hsl(${Math.round(i * 137.508) % 360} 60% 51%)`;
const n = (v) => +v.toFixed(2);
const count = (k, label) => `${k} ${label}${k === 1 ? "" : "s"}`;
const keyName = { floor: "butterfly key", wall: "wall key" };

// A, B, … Z, AA, AB. The number always identifies the bin, even if names repeat.
function suffix(i) {
  return i ? suffix(Math.floor((i - 1) / 26)) + String.fromCharCode(65 + (i - 1) % 26) : "";
}

export function plateGuide(plan, project) {
  const bins = new Map(project.buckets.map((b, i) => [b.id, { bin: b, number: i + 1, color: color(i), parts: [] }]));
  const beds = Array.from({ length: plan.plates }, () => []);
  let bodies = 0, keys = 0, tiles = 0;
  for (const item of plan.items) {
    const { object } = item;
    const source = object.tile ? null : bins.get(object.binId);
    const code = object.kind === "bin" ? source.number + suffix(object.section) : "";
    const part = { ...item, source, code };
    beds[item.plate].push(part);
    if (source) source.parts.push(part);
    if (object.tile) tiles++;
    else if (code) bodies++;
    else keys++;
  }
  const sources = [...bins.values()].filter((b) => b.parts.length);
  const binSummary = [bodies && count(bodies, "bin piece"), keys && count(keys, "key")].filter(Boolean).join(" + ");
  const summary = [binSummary, tiles && count(tiles, "baseplate tile")].filter(Boolean).join(" + ");
  return { beds, sources, binSummary, summary, plan, project };
}

// A tile is generated lazily on download. Its grid and extents are known already.
function tilePath([cols, rows, cell]) {
  const w = cols * cell, d = rows * cell;
  const box = (x, y, a, b) => `M${n(x)} ${n(y)}h${n(a)}v${n(b)}h-${n(a)}Z`;
  let path = box(-w / 2, -d / 2, w, d);
  const rim = cell * 0.08;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    path += box(i * cell - w / 2 + rim, j * cell - d / 2 + rim, cell - 2 * rim, cell - 2 * rim);
  }
  return path;
}

// Fit a tag inside a wide arm of an L. Tiny keys get their names in the list.
function tag({ object: { size: [w, d], footprint }, code }, scale, turn = 0) {
  if (!code) return "";
  let x = 0, y = 0;
  if (footprint && footprint.reduce((sum, b) => sum + (b.right - b.x) * (b.top - b.y), 0) < w * d * 0.9) {
    const area = (b) => (b.right - b.x) * (b.top - b.y);
    const r = footprint.reduce((a, b) => area(b) > area(a) ? b : a);
    x = (r.x + r.right - w) / 2;
    y = (r.top + r.y - d) / 2;
    w = r.right - r.x;
    d = r.top - r.y;
  }
  const vertical = turn % 2 ? w > d * 1.7 : d > w * 1.7;
  const [width, height] = (turn % 2 === 1) !== vertical ? [d, w] : [w, d];
  const limit = Math.min(height, width / (code.length * 0.66 + 0.2));
  if (limit < scale * 0.5) return "";
  return `<text transform="translate(${n(x)} ${n(-y)}) rotate(${turn * 90 - (vertical ? 90 : 0)})" style="--font:${n(scale)}px;--limit:${n(limit)}px">${code}</text>`;
}

function piece(part, depth, font) {
  const { name, source, object, turn, x, y } = part;
  const kind = object.tile ? "tile" : object.kind;
  const path = object.tile ? tilePath(object.tile) : object.outline.map((loop) =>
    "M" + loop.map(([u, v]) => `${n(u)} ${n(-v)}`).join("L") + "Z").join("");
  return `<g data-kind="${kind}" style="--part:${source?.color ?? "var(--quiet)"}" transform="translate(${n(x)} ${n(depth - y)}) rotate(${-90 * turn})">
    <path fill-rule="evenodd" d="${path}"><title>${esc(name)}</title></path>${tag(part, font, turn)}</g>`;
}

function assembled({ sources, project: { drawer, grid } }) {
  if (!sources.length) return "";
  const { width_mm: w, depth_mm: d } = drawer;
  const font = Math.max(w, d) * 0.052;
  let split = false;
  const shapes = sources.map(({ bin, number, color, parts }) => {
    const bodies = parts.filter((p) => p.code);
    const path = outlinePath(bin, grid.cell_mm, 1, 4);
    const cuts = bodies[0]?.object.cuts;
    let seams = "";
    if (cuts && (cuts.x.length || cuts.y.length)) {
      split = true;
      const lines = cuts.x.map((x) => `M${x} 0V${d}`).join("") + cuts.y.map((y) => `M0 ${-y}H${w}`).join("");
      seams = `<clipPath id="seam-${number}"><path d="${path}" clip-rule="evenodd"/></clipPath><path class="seam" clip-path="url(#seam-${number})" d="${lines}"/>`;
    }
    const labels = bodies.map((p) => `<g transform="translate(${p.object.home.map(n).join(" ")})">${tag(p, font)}</g>`).join("");
    return `<g style="--part:${color}"><path d="${path}" fill-rule="evenodd"/>${seams}${labels}</g>`;
  });
  return `<div class="assembly-map"><h3>Assembled drawer</h3>
    <svg viewBox="0 0 ${w} ${d}" role="img" aria-label="Bin numbers in the assembled drawer">${shapes.join("")}</svg>
    ${split ? '<span class="seam-label">Join seam</span>' : ""}</div>`;
}

function references(source, active) {
  const other = new Map();
  for (const { plate, object, code } of source.parts) {
    if (plate === active) continue;
    if (!other.has(plate)) other.set(plate, []);
    other.get(plate).push(code || keyName[object.kind]);
  }
  return [...other].sort(([a], [b]) => a - b).map(([plate, labels]) => {
    const parts = [...new Set(labels)].map((label) => {
      const qty = labels.filter((s) => s === label).length;
      return qty === 1 ? label : count(qty, label);
    });
    return `${parts.join(" and ")} on plate ${plate + 1}`;
  }).join(" · ");
}

export function plateContents({ beds }, active) {
  const parts = beds[active];
  const bySource = new Map();
  for (const part of parts) {
    const key = part.source ?? part.object;
    if (!bySource.has(key)) bySource.set(key, []);
    bySource.get(key).push(part);
  }
  const groups = [...bySource.values()].sort((a, b) => Number(!!a[0].source) - Number(!!b[0].source));
  const rows = groups.map((group) => {
    const { source, object } = group[0];
    if (!source) {
      const [cols, rows] = object.tile;
      return `<li><span class="tile-icon"></span><span><b>${cols} × ${rows} baseplate</b> · ${count(group.length, "tile")}</span></li>`;
    }
    const bodies = group.filter((p) => p.code);
    const codes = bodies.filter((p) => p.object.section).map((p) => p.code).join(" + ");
    const keys = Object.entries(keyName).map(([kind, name]) => {
      const qty = group.filter((p) => p.object.kind === kind).length;
      return qty ? count(qty, name) : "";
    }).filter(Boolean);
    const title = [esc(source.bin.name), codes].filter(Boolean).join(" · ");
    const more = bodies.length ? references(source, active) : "";
    return `<li style="--part:${source.color}"><span class="bin-index">${source.number}</span><span><b>${title}</b>${keys.length ? " · " + keys.join(" · ") : ""}${more ? `<small>${more}</small>` : ""}</span></li>`;
  });
  return `<h3>Plate ${active + 1} · ${count(parts.length, "piece")}</h3><ul>${rows.join("")}</ul>`;
}

export function platePreview(guide, active) {
  const { plan: { width, depth, items, plates, baseline }, sources, beds, summary } = guide;
  const cards = beds.map((parts, i) => {
    const art = parts.map((p) => piece(p, depth, Math.max(width, depth) * 0.155)).join("");
    return `<button type="button" data-act="inspectPlate" data-v="${i}" aria-label="Plate ${i + 1}, ${count(parts.length, "piece")}" aria-pressed="${active === i}" aria-controls="plate-contents">
      <svg viewBox="0 0 ${width} ${depth}" aria-hidden="true">${art}</svg><span>Plate ${i + 1}</span></button>`;
  });
  const saved = baseline - plates;
  return `<section class="plate-plan" aria-label="Print layout">
    <h2>${sources.length ? count(sources.length, "bin") + " · " : ""}${count(items.length, "part")} · ${count(plates, "plate")}</h2>
    <p>${summary}${saved > 0 ? ` · Saves ${count(saved, "plate")}` : ""}</p>
    <div class="plate-grid" role="group" aria-label="Select a plate to see its contents">${cards.join("")}</div>
    <div class="plate-detail">${assembled(guide)}<div id="plate-contents" aria-live="polite" aria-atomic="true">${plateContents(guide, active)}</div></div>
  </section>`;
}
