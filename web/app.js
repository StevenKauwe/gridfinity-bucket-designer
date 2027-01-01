import { defaultProject, hydrateBucketCells, parseImportedProject } from "./src/models.js";
import { planPlates, projectFiles, readSettings, stockPrinters, stockSettings } from "./src/bambu.js";
import { plateContents, plateGuide, platePreview } from "./src/plate-preview.js";
import { baseTiles } from "./src/packing.js";
import { BIN_GAP } from "./src/bins.js";
import { APART, ASSEMBLY, MIN_HEIGHT, hasJoin, joinLimit } from "./src/geometry.js";
import { baseplateStl, binObjects, binStls, plateObject, previewBin, previewPlate } from "./src/engine.js";
import { FRAME, esc, miniShape, planSvg, roundPath } from "./src/plan.js";
import {
  MAX_HEIGHT, UNIT, addBin, binAt, cellsFree, copyBin, describeShape, eraseCell, exampleProject,
  findProblems, gridSize, growBin, isReaching, isStandard, keepSizes, moveBin, plateSpans, reachable, rectCells, refit, resizeBin,
  stepHeight, tooBigForBed, turnBin, updateFirstGap,
} from "./src/layout.js";

const $ = (id) => document.getElementById(id);
const STORE = "gridfinity-v2"; // from when this page lived at /v2, so saved drawers carry over
const HOT = 0xff6b1a, PALE = 0xffb185, GREY = 0xc9d1d4, DARK = 0x353e42, KEY = 0x1f7a8c;
const desk = matchMedia("(min-width: 1000px)");

const state = { project: load(), selected: null, tool: "draw", view: "plan", scope: "drawer", undo: [], redo: [], zoom: null };

function blank() { return { ...defaultProject(), name: "My drawer", bin_gap_mm: BIN_GAP }; }

function load() {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved) {
      const p = checked(parseImportedProject(saved));
      updateFirstGap(p);
      return p;
    }
  } catch (error) { console.warn("Saved drawer could not be opened", error); }
  return blank();
}

/** Fill gaps in an opened file and refuse one that would break the page. */
function checked(p) {
  const base = blank();
  for (const k of ["drawer", "grid", "printer", "defaults"]) p[k] = { ...base[k], ...p[k] };
  p.name = String(p.name || base.name);
  const num = (o, keys) => keys.every((k) => Number.isFinite(o?.[k]));
  const ok = num(p.drawer, ["width_mm", "depth_mm"]) && num(p.printer, ["bed_x_mm", "bed_y_mm", "bed_z_mm"]) && p.grid.cell_mm >= 20
    && p.buckets.every((b) => typeof b.id === "string" && num(b, ["height_mm"]) && num(b.base_cells, ["x", "y", "w", "d"])
      && num(b.body_mm, ["x", "y", "w", "d"]) && b.cells_xy.length && b.cells_xy.every((c) => c.length === 2 && c.every(Number.isInteger)));
  if (!ok) throw new Error("This file isn't a drawer project.");
  for (const b of p.buckets) b.name = String(b.name || b.id);
  return p;
}

const bin = () => state.project.buckets.find((b) => b.id === state.selected);

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3200);
}

// ---------- changes and undo ----------
function remember(before) {
  state.undo.push(before);
  if (state.undo.length > 100) state.undo.shift();
  state.redo = [];
}

/** Run an edit as one undo step. Returning false means nothing changed. */
function edit(change) {
  const before = JSON.stringify(state.project);
  const result = change(state.project);
  if (result !== false && JSON.stringify(state.project) !== before) remember(before);
  save();
  render();
  return result;
}

// The first version of this site kept rendered models here. They only take up room now.
try { for (const key of Object.keys(localStorage)) if (key.startsWith("stl-cache:")) localStorage.removeItem(key); } catch { /* storage is off */ }

function save() {
  try { localStorage.setItem(STORE, JSON.stringify(state.project)); } catch { /* private mode or full: the page still works */ }
}

function travel(from, to) {
  if (!state[from].length) return;
  state[to].push(JSON.stringify(state.project));
  state.project = JSON.parse(state[from].pop());
  state.project.buckets.forEach(hydrateBucketCells);
  save();
  render();
}

function select(id) { state.selected = id; render(); }

// ---------- drawing the page ----------
const ICON = {
  undo: "M9 7 5 11l4 4M5 11h9a5 5 0 0 1 0 10h-3", redo: "m15 7 4 4-4 4M19 11h-9a5 5 0 0 0 0 10h3",
  draw: "M4 6h16v12H4zM12 9v6M9 12h6", shape: "M4 4h8v8h8v8H4z", erase: "m8 19-5-5 10-10 7 7-8 8zM8 19h12",
  turn: "M19 12a7 7 0 1 1-2-5M19 4v4h-4", copy: "M8 8h12v12H8zM16 8V4H4v12h4", del: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  close: "m6 6 12 12M18 6 6 18", down: "m6 9 6 6 6-6", ok: "m5 12 5 5 9-10", minus: "M6 12h12", plus: "M6 12h12M12 6v12",
  play: "M8 5v14l11-7z", pause: "M9 5v14M15 5v14",
  warn: "M12 4 3 20h18zM12 10v4M12 17v.01",
};
const icon = (name) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${ICON[name]}"/></svg>`;
const iconBtn = (name, act, label, off) => `<button class="icon" data-act="${act}" aria-label="${label}" title="${label}"${off ? " disabled" : ""}>${icon(name)}</button>`;
const seg = (label, act, items, on) => `<div class="seg" role="group" aria-label="${label}">${items.map(([v, t, i, off]) => `<button data-act="${act}" data-v="${v}" aria-pressed="${v === on}"${off ? " disabled" : ""}>${i ? icon(i) : ""}${t}</button>`).join("")}</div>`;
const num = (label, field, value, unit = "mm") => `<label class="num">${label}<span><input data-field="${field}" type="number" inputmode="decimal" step="any" value="${+(+value).toFixed(2)}">${unit}</span></label>`;
const toggle = (label, act, on, note = "") => `<button class="switch" role="switch" data-act="${act}" aria-checked="${!!on}"><span>${label}${note ? `<small>${note}</small>` : ""}</span><i></i></button>`;
const step = (label, act, value, note) => `<div class="step"><span>${label}</span><div>${iconBtn("minus", `${act}-`, `Less ${label.toLowerCase()}`)}<output>${value}<small>${note}</small></output>${iconBtn("plus", `${act}+`, `More ${label.toLowerCase()}`)}</div></div>`;
const viewSeg = () => seg("View", "view", [["plan", "Plan"], ["3d", "3D"]], state.view);
const units = (mm) => `${+(mm / UNIT).toFixed(1)}u`;

// Replace markup but keep keyboard focus and scroll where they were.
function fill(el, html) {
  if (el.lastHtml === html) return;
  const active = el.contains(document.activeElement) ? document.activeElement.dataset : null;
  const top = el.scrollTop, open = !!el.querySelector("details")?.open;
  el.innerHTML = html;
  el.lastHtml = html;
  if (open) { const d = el.querySelector("details"); if (d) d.open = true; }
  el.scrollTop = top;
  if (active?.act || active?.field) {
    const v = active.v ?? active.id;
    el.querySelector(active.field ? `[data-field="${active.field}"]`
      : `[data-act="${active.act}"]${active.v ? `[data-v="${CSS.escape(v)}"]` : active.id ? `[data-id="${CSS.escape(v)}"]` : ""}`)?.focus();
  }
}

const drawerFields = () => {
  const { drawer, printer, grid } = state.project;
  return `<div class="fields">${num("Width", "drawer.width_mm", drawer.width_mm)}${num("Depth", "drawer.depth_mm", drawer.depth_mm)}${num("Height", "drawer.height_mm", drawer.height_mm)}
${num("Bed width", "printer.bed_x_mm", printer.bed_x_mm)}${num("Bed depth", "printer.bed_y_mm", printer.bed_y_mm)}${num("Grid", "grid.cell_mm", grid.cell_mm)}</div>`;
};

function leftHtml(problems) {
  const { buckets } = state.project;
  const fields = `<h2>Drawer</h2>${drawerFields()}`;
  if (!buckets.length) {
    return `<div class="empty">${fields.replace("Drawer</h2>", "How big is your drawer?</h2>")}<p>Measure the inside. Then drag across the grid to add your first bin.</p><button class="btn" data-act="example">Start from an example</button></div>`;
  }
  const status = problems.length
    ? `<span class="fine warn">${problems.length} ${problems.length === 1 ? "problem" : "problems"}</span>` : `<span class="fine">${icon("ok")}Everything fits</span>`;
  return `<div class="desk" style="margin-bottom:20px">${fields}</div>
<div class="head"><h2>${buckets.length} ${buckets.length === 1 ? "bin" : "bins"}</h2>${status}</div><ul class="list">
${problems.map((p) => `<li><button class="row issue" data-act="pick" data-id="${esc(p.id ?? "")}">${icon("warn")}<span>${esc(p.text)}</span></button></li>`).join("")}
${buckets.map((b) => `<li><button class="row" data-act="pick" data-id="${esc(b.id)}" aria-pressed="${b.id === state.selected}">${miniShape(b)}<span>${esc(b.name)}</span><small>${describeShape(b)}, ${units(b.height_mm)}</small></button></li>`).join("")}</ul>`;
}

const isSplit = (project, b) => tooBigForBed(project, b) && !!b.split?.enabled && b.split.strategy === "naive";
const JOIN_NOTE = {
  none: "Flat cuts with nothing to hold them. Glue the pieces, or set them side by side.",
  room: "A piece fills the bed, so there is no room for a join there. That cut stays flat.",
  low: "Pins and butterflies hold the floor. This bin is too low for keys on its walls.",
  slide: "Pins, butterflies and wall keys lock the pieces together. Short, narrow or scooped walls use a sliding key where the snap does not fit.",
  null: "Pins, butterflies and wall keys lock the pieces together. The single-tooth wall keys flex during the final snap.",
};
const joinHtml = (b) => `<div class="join">${seg("Join between the pieces", "join", [["lock", "Lock together"], ["none", "No join"]], hasJoin(b) ? "lock" : "none")}
<p class="fine">${JOIN_NOTE[hasJoin(b) ? joinLimit(b, state.project) : "none"]}</p><button class="btn" data-act="assemble">${icon("play")}Show how it goes together</button></div>`;

function inspectHtml(b, problems) {
  if (!b) return `<div class="empty"><h2>No bin selected</h2><p>Click a bin to change its size, or drag across empty cells to add one.</p></div>`;
  const cell = state.project.grid.cell_mm, { w, d } = b.base_cells, body = b.body_mm;
  const mine = problems.filter((p) => p.id === b.id).map((p) => `<p class="alert">${esc(p.text)}</p>`).join("");
  const shaping = !desk.matches && state.view === "plan" && state.tool !== "draw";
  const head = `<div class="head" style="align-items:center"><input class="name" data-field="name" aria-label="Bin name" value="${esc(b.name)}" maxlength="60">${shaping ? `<button class="btn dark" data-act="done">Done</button>` : iconBtn("close", "close", "Close")}</div>`;
  if (shaping) {
    return `${head}<p class="fine">${state.tool === "shape" ? "Tap cells to add them. Tap the bin's own cells to take them away." : "Rub over cells to remove them."}</p>${mine}`;
  }
  const rect = w * d === b.cells_xy.length;
  const height = step("Height", "height", units(b.height_mm), `${+b.height_mm.toFixed(2)} mm`);
  const reach = reachable(state.project, b), spare = Math.round(Math.max(reach.x, reach.y));
  const holes = b.magnet_holes || b.screw_holes;
  return `${head}${mine}
<div class="pair">${rect ? step("Width", "width", w, `${w * cell} mm`) + step("Depth", "depth", d, `${d * cell} mm`) : ""}${height}<button class="btn" style="height:44px" data-act="reshape">${icon("shape")}Edit shape</button></div>
${toggle("Stacking lip", "lip", b.include_lip !== false)}${toggle("Magnet holes", "magnet", b.magnet_holes, "For 6 × 2 mm magnets")}${toggle("Screw holes", "screw", b.screw_holes, "For M3 screws")}
${holes ? toggle("Holes in outer corners only", "corners", b.only_corners_holes) : ""}${toggle("Scoop", "scoop", b.scoop > 0, "A curved front, to slide small parts out")}
${spare ? toggle("Reach the drawer edge", "reach", isReaching(state.project, b), `Widens the bin to use the ${spare} mm gap`) : ""}
${tooBigForBed(state.project, b) ? toggle("Split to fit the print bed", "split", isSplit(state.project, b)) : ""}${isSplit(state.project, b) ? joinHtml(b) : ""}
<details><summary>Exact size${icon("down")}</summary><div class="fields two">${num("Bin height", "height", b.height_mm)}${b.scoop > 0 ? num("Scoop size", "scoop", b.scoop * 100, "%") : ""}
${num("From left", "body.x", body.x)}${num("From back", "body.y", body.y)}${num("Outside width", "body.w", body.w)}${num("Outside depth", "body.d", body.d)}</div></details>
<div class="acts">${[["turn", "Turn"], ["copy", "Copy"], ["del", "Delete"]].map(([a, t]) => `<button class="btn" data-act="${a}">${icon(a)}${t}</button>`).join("")}</div>
<div class="quick-profile">${ownSettings ? `Opens with ${esc(ownSettings.names.join(" · "))}` : printerChoice(state.project.printer)}</div>
<div class="acts" style="margin-bottom:12px"><button class="btn" data-act="bambu">Save for Bambu Studio</button><button class="btn" data-act="stl">Save STL</button></div>`;
}

const HINT = {
  draw: "Drag across empty cells to add a bin. Drag a bin to move it.",
  shape: "Paint cells to make any shape, or to extend a bin.",
  erase: "Rub over cells to remove them.",
};

let shown;
function render() {
  if (state.selected && !bin()) state.selected = null;
  const { project, view, tool } = state;
  const b = bin(), problems = findProblems(project);
  $("app").className = `tool-${tool}${b ? " has-bin" : ""}${view === "3d" ? " is-3d" : ""}`;
  fill($("top"), `<h1 style="min-width:0;font-size:inherit"><button id="title" data-act="menu" aria-haspopup="dialog"><span>${esc(project.name)}</span>${icon("down")}</button></h1><div class="gap"></div>
${iconBtn("undo", "undo", "Undo", !state.undo.length)}${iconBtn("redo", "redo", "Redo", !state.redo.length)}<div class="desk">${viewSeg()}</div><button class="btn hot desk" data-act="print">Print files</button>`);
  fill($("foot"), `${viewSeg()}<button class="btn hot" data-act="print">Print files</button>`);
  fill($("left"), leftHtml(problems));
  // A new subject starts at the top of its panel.
  const subject = state.selected ?? (project.buckets.length ? "list" : "empty");
  if (subject !== shown) { $("left").scrollTop = 0; $("right").scrollTop = 0; shown = subject; }
  fill($("inspect"), inspectHtml(b, problems));
  $("tools").classList.toggle("scope", view === "3d");
  fill($("tools"), view === "3d"
    ? (b ? seg("Show", "scope", [["bin", "This bin"], ["drawer", "Whole drawer"]], state.scope) : "")
    : `${seg("Tool", "tool", [["draw", "Draw", "draw"], ["shape", "Shape", "shape"], ["erase", "Erase", "erase"]], tool)}<p class="desk">${HINT[tool]}</p>`);
  $("plan").hidden = view !== "plan";
  $("space").hidden = view === "plan";
  if (view !== "3d" || state.scope !== "bin" || !b || !isSplit(project, b) || building.id !== b.id) stopBuilding();
  $("mini3d").hidden = !(desk.matches && b && view === "plan");
  if (view === "plan") renderPlan(problems);
  if (view === "3d" || !$("mini3d").hidden) schedule3d();
}

// ---------- plan ----------
const svg = $("svg");
const home = () => {
  const { width_mm: w, depth_mm: d } = state.project.drawer;
  return { x: -FRAME, y: -FRAME, w: w + 2 * FRAME, h: d + 2 * FRAME };
};

let lastProblems = [];
function renderPlan(problems = lastProblems) {
  lastProblems = problems;
  const full = home(), box = state.zoom ?? full;
  $("plan").style.setProperty("--ratio", full.h / full.w);
  svg.setAttribute("viewBox", `${box.x} ${box.y} ${box.w} ${box.h}`);
  svg.setAttribute("class", state.tool);
  const px = Math.min((svg.clientWidth || 366) / box.w, (svg.clientHeight || 310) / box.h);
  svg.innerHTML = planSvg(state.project, { selectedId: state.selected, px, bad: new Set(problems.filter((p) => p.stop).map((p) => p.id)) });
  $("fit").hidden = !state.zoom;
}
new ResizeObserver(() => state.view === "plan" && !gesture && renderPlan()).observe($("plan"));

function point(e) {
  const m = svg.getScreenCTM();
  return m ? { x: (e.clientX - m.e) / m.a, y: (e.clientY - m.f) / m.d } : { x: 0, y: 0 };
}
const cellOf = (p) => { const c = state.project.grid.cell_mm; return [Math.floor(p.x / c), Math.floor(p.y / c)]; };
const inGrid = ([x, y]) => { const g = gridSize(state.project); return x >= 0 && y >= 0 && x < g.cols && y < g.rows; };
const clampCell = ([x, y]) => { const g = gridSize(state.project); return [Math.max(0, Math.min(g.cols - 1, x)), Math.max(0, Math.min(g.rows - 1, y))]; };

const fingers = new Map();
let gesture = null, pinch = null;

function draft(cells, ok) {
  const el = $("draft"), c = state.project.grid.cell_mm;
  if (!cells) { el.removeAttribute("d"); return; }
  const [x, y, w, d] = cells;
  el.setAttribute("d", roundPath([[x * c, y * c], [(x + w) * c, y * c], [(x + w) * c, (y + d) * c], [x * c, (y + d) * c]].map(([a, b]) => [a, b]), 4));
  el.setAttribute("class", ok ? "" : "no");
}

// Cells between two points, so a fast swipe leaves no gaps.
function between([x0, y0], [x1, y1]) {
  const out = [];
  let x = x0, y = y0;
  while (x !== x1 || y !== y1) {
    if (Math.abs(x1 - x) >= Math.abs(y1 - y)) x += Math.sign(x1 - x); else y += Math.sign(y1 - y);
    out.push([x, y]);
  }
  return out;
}

function paint(cells) {
  const { project } = state;
  for (const [x, y] of cells) {
    if (!inGrid([x, y])) continue;
    if (state.tool === "erase" || gesture.take) eraseCell(project, x, y);
    else if (bin()) growBin(project, bin(), x, y);
  }
  if (state.selected && !bin()) state.selected = null;
  renderPlan(findProblems(project));
}

svg.addEventListener("pointerdown", (e) => {
  if (e.button) return;
  svg.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, e);
  if (fingers.size === 2) return startPinch();
  if (fingers.size > 2) return;
  const p = point(e), at = cellOf(p), { project, tool } = state;
  const hitId = e.target.closest?.("[data-bin]")?.dataset.bin;
  const hit = binAt(project, ...at) ?? project.buckets.find((b) => b.id === hitId);
  gesture = { from: p, at, last: at, before: JSON.stringify(project), wasSelected: state.selected, moved: false };
  if (tool === "draw") {
    if (hit) Object.assign(gesture, { kind: "move", id: hit.id, dx: 0, dy: 0 });
    else if (inGrid(at) || (gridSize(project).cols && p.x >= 0 && p.y >= 0 && p.x <= project.drawer.width_mm && p.y <= project.drawer.depth_mm)) Object.assign(gesture, { kind: "box", at: clampCell(at) });
    return;
  }
  gesture.kind = "paint";
  if (tool === "erase") return paint([at]);
  // Shape: a tap on the selected bin takes a cell away, so wait to see if it is a drag.
  if (hit) {
    if (hit.id === state.selected) gesture.maybeTake = true;
    else { state.selected = hit.id; renderPlan(); }
  } else if (inGrid(at)) {
    const b = bin();
    if (!b || !growBin(project, b, ...at)) state.selected = addBin(project, [at]).id;
    renderPlan(findProblems(project));
  }
});

svg.addEventListener("pointermove", (e) => {
  if (!fingers.has(e.pointerId)) return;
  fingers.set(e.pointerId, e);
  if (pinch) return movePinch();
  const g = gesture;
  if (!g?.kind) return;
  const p = point(e), cell = state.project.grid.cell_mm;
  const slop = 6 / (svg.getScreenCTM()?.a || 1);
  if (!g.moved && Math.hypot(p.x - g.from.x, p.y - g.from.y) < slop) return;
  g.moved = true;
  if (g.kind === "box") {
    const [x, y] = clampCell(cellOf(p)), [a, b] = g.at;
    g.box = [Math.min(x, a), Math.min(y, b), Math.abs(x - a) + 1, Math.abs(y - b) + 1];
    g.ok = cellsFree(state.project, rectCells(...g.box));
    draft(g.box, g.ok);
  } else if (g.kind === "move") {
    const b = state.project.buckets.find((o) => o.id === g.id), size = gridSize(state.project);
    const start = JSON.parse(g.before).buckets.find((o) => o.id === g.id);
    const dx = Math.max(-start.base_cells.x, Math.min(size.cols - start.base_cells.x - start.base_cells.w, Math.round((p.x - g.from.x) / cell)));
    const dy = Math.max(-start.base_cells.y, Math.min(size.rows - start.base_cells.y - start.base_cells.d, Math.round((p.y - g.from.y) / cell)));
    if (dx === g.dx && dy === g.dy && state.selected === g.id) return;
    state.selected = g.id;
    Object.assign(b, structuredClone(start));
    moveBin(state.project, b, dx, dy);
    Object.assign(g, { dx, dy });
    renderPlan(findProblems(state.project));
  } else {
    const at = cellOf(p);
    if (at.join() === g.last.join()) return;
    paint(between(g.last, at));
    g.last = at;
  }
});

function finish(e) {
  if (!fingers.delete(e.pointerId)) return;
  if (pinch) { if (!fingers.size) { pinch = null; render(); } return; }
  const g = gesture;
  gesture = null;
  if (!g) return;
  if (e.type === "pointercancel") { state.project = JSON.parse(g.before); return render(); }
  const { project } = state;
  if (g.kind === "box") {
    if (!g.box) {
      if (g.wasSelected) return select(null);
      g.box = [...g.at, 1, 1];
      g.ok = cellsFree(project, [g.at]);
    }
    if (!g.ok) toast("Bins can't overlap. Pick empty cells.");
    else state.selected = addBin(project, rectCells(...g.box)).id;
  } else if (g.kind === "move") {
    if (!g.moved) return select(g.id);
    const b = bin();
    if (b && !cellsFree(project, b.cells_xy, b.id)) {
      state.project = JSON.parse(g.before);
      toast("There's already a bin there.");
    }
  } else if (g.maybeTake && !g.moved) eraseCell(project, ...g.at);
  if (JSON.stringify(state.project) !== g.before) remember(g.before);
  save();
  render();
}
svg.addEventListener("pointerup", finish);
svg.addEventListener("pointercancel", finish);

function startPinch() {
  if (gesture) { state.project = JSON.parse(gesture.before); state.selected = gesture.wasSelected; gesture = null; renderPlan(findProblems(state.project)); }
  pinch = { ...pinchState(), box: state.zoom ?? home() };
}
function pinchState() {
  const [a, b] = [...fingers.values()];
  return { gap: Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), mid: { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 } };
}
function movePinch() {
  if (fingers.size < 2) return;
  const now = pinchState();
  zoomTo(pinch.box, pinch.gap / now.gap, pinch.mid, now.mid);
}
/** Scale a view box so the spot under `from` ends up under `to`. */
function zoomTo(box, scale, from, to) {
  const full = home();
  const w = Math.min(full.w, Math.max(full.w / 8, box.w * scale)), h = w * (full.h / full.w);
  if (w >= full.w * 0.98) state.zoom = null;
  else {
    const r = svg.getBoundingClientRect();
    const k = Math.min(r.width / box.w, r.height / box.h), k2 = Math.min(r.width / w, r.height / h);
    const off = (c, size, s, total) => c - (total - size * s) / 2;
    const px = box.x + off(from.clientX - r.left, box.w, k, r.width) / k, py = box.y + off(from.clientY - r.top, box.h, k, r.height) / k;
    const x = px - off(to.clientX - r.left, w, k2, r.width) / k2, y = py - off(to.clientY - r.top, h, k2, r.height) / k2;
    state.zoom = { w, h, x: Math.max(full.x, Math.min(full.x + full.w - w, x)), y: Math.max(full.y, Math.min(full.y + full.h - h, y)) };
  }
  renderPlan();
}
svg.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) zoomTo(state.zoom ?? home(), Math.exp(e.deltaY * 0.01), e, e);
  else if (state.zoom) {
    const k = svg.getScreenCTM().a;
    zoomTo(state.zoom, 1, { clientX: e.clientX, clientY: e.clientY }, { clientX: e.clientX - e.deltaX * Math.min(1, k), clientY: e.clientY - e.deltaY * Math.min(1, k) });
  }
}, { passive: false });

// ---------- 3D ----------
let stage3d, mini, viewerModule, run3d = 0;
const meshes = new Map();

function meshFor(b) {
  const { grid, printer } = state.project;
  const key = JSON.stringify([b.cells_xy, b.base_cells, b.body_mm, b.height_mm, b.include_lip, b.magnet_holes, b.screw_holes, b.only_corners_holes, b.scoop, b.split?.enabled, b.split?.strategy, b.split?.join, grid.cell_mm, printer.bed_x_mm, printer.bed_y_mm]);
  if (!meshes.has(key)) {
    if (meshes.size > 150) meshes.delete(meshes.keys().next().value);
    meshes.set(key, previewBin(b, state.project).catch((error) => { meshes.delete(key); throw error; }));
  }
  return meshes.get(key);
}

let plateKey, plateMesh;
function plate() {
  const { cols, rows } = gridSize(state.project), cell = state.project.grid.cell_mm, key = [cols, rows, cell].join();
  if (!cols || !rows) return [];
  if (key !== plateKey) {
    plateKey = key;
    plateMesh = previewPlate(cols, rows, cell).then((p) => {
      for (let i = 0; i < p.length; i += 3) { p[i + 1] -= rows * cell; p[i + 2] -= 0.26; }
      return p;
    }).catch((error) => { plateKey = null; throw error; });
  }
  return plateMesh;
}

// How far the split bin in the 3D view is put together: 0 is all apart, 1 is done.
const building = { id: null, built: 1, spread: false, frame: 0, parts: [] };

function stopBuilding() {
  cancelAnimationFrame(building.frame);
  Object.assign(building, { id: state.selected, built: 1, spread: false, frame: 0, parts: [] });
  $("build").hidden = true;
}

function showBuilding() {
  const { built, frame, parts } = building, count = (kind) => parts.filter((p) => p.kind === kind).length;
  const many = (n, one, more) => (n === 1 ? `the ${one}` : `the ${n} ${more}`);
  const text = { floor: `Press ${many(count("floor"), "butterfly", "butterflies")} into the floor`, wall: `Slide ${many(count("wall"), "wall key", "wall keys")} down from the top` };
  const steps = ASSEMBLY.filter((s) => parts.some((p) => p.moves.some((m) => m[0] === s)));
  const said = [...new Set(steps.map((s) => text[s] ?? `Push ${many(count("piece"), "piece", "pieces")} together`))];
  const now = text[steps[Math.min(steps.length - 1, Math.floor(built * steps.length))]] ?? said[0];
  const line = built >= 1 ? "Put together" : `${said.indexOf(now) + 1}. ${now}`;
  if ($("buildStep").textContent !== line) $("buildStep").textContent = line;
  $("built").value = built;
  const button = $("build").querySelector("button"), name = frame ? "pause" : "play";
  if (button.dataset.icon !== name) { button.dataset.icon = name; button.innerHTML = icon(name); button.setAttribute("aria-label", frame ? "Pause" : "Show how it goes together"); }
}

/** Move to a point in the assembly. The first time, the camera steps back to fit all of it. */
function buildTo(built) {
  building.built = Math.min(1, Math.max(0, built));
  if (!building.spread) { building.spread = true; draw3d(); } else stage3d?.build(building.built);
  showBuilding();
}

function playBuilding() {
  if (building.frame) { cancelAnimationFrame(building.frame); building.frame = 0; return showBuilding(); }
  const seconds = 2 * new Set(building.parts.flatMap((p) => p.moves.map((m) => m[0]))).size || 2;
  let last;
  const tick = (now) => {
    const next = building.built + Math.min(0.1, (now - (last ?? now)) / 1000) / seconds;
    last = now;
    building.frame = next < 1 ? requestAnimationFrame(tick) : 0;
    buildTo(next);
  };
  building.frame = requestAnimationFrame(tick);
  buildTo(building.built >= 1 ? 0 : building.built);
}
$("built").addEventListener("input", (e) => { cancelAnimationFrame(building.frame); building.frame = 0; buildTo(+e.target.value); });

// Pieces next to each other get different colors.
const beside = (moves) => Math.floor(moves.reduce((sum, [, x, y]) => sum + x + y, 0) / APART) % 2 !== 0;

let timer3d;
function schedule3d() { clearTimeout(timer3d); timer3d = setTimeout(draw3d, 0); }

async function draw3d() {
  const turn = ++run3d, slow = setTimeout(() => { $("busy3d").hidden = false; }, 250);
  const inMini = state.view === "plan";
  const current = () => turn === run3d && inMini === (state.view === "plan");
  try {
    viewerModule ??= import("./src/viewer.js").catch((e) => { viewerModule = null; throw e; });
    const { Viewer } = await viewerModule;
    if (!current()) return;
    const b = bin(), solo = b && (inMini || state.scope === "bin");
    if (inMini && !solo) return;
    const list = solo ? [b] : state.project.buckets;
    const parts = await Promise.all(list.map(meshFor));
    const items = parts.flatMap((ps, i) => ps.map(({ positions, kind, moves }) => ({
      id: list[i].id, positions, moves,
      color: kind !== "piece" ? KEY : list[i].id !== state.selected ? GREY : solo && beside(moves) ? PALE : HOT,
    })));
    if (!solo) { const p = await plate(); if (p.length) items.push({ id: "plate", positions: p, color: DARK }); }
    if (!current()) return;
    const viewer = inMini ? (mini ??= new Viewer($("mini3d")))
      : (stage3d ??= new Viewer($("canvas3d"), { onPick: (id) => { if (id !== "plate") select(id); } }));
    const { drawer } = state.project, split = !inMini && solo && isSplit(state.project, b) && parts[0].length > 1;
    if (split) {
      building.parts = parts[0];
      $("build").hidden = false;
      showBuilding();
      if (building.waiting) { building.waiting = false; playBuilding(); }
    }
    viewer.show(items, (solo ? `${b.id}:${b.cells_xy.length}:${b.base_cells.w}:${b.base_cells.d}` : `drawer:${drawer.width_mm}:${drawer.depth_mm}`) + (split && building.spread ? ":apart" : ""), split ? building : {});
  } catch (error) {
    console.error(error);
    if (!inMini) toast("The 3D view couldn't load. Check your connection and try again.");
  } finally {
    clearTimeout(slow);
    if (turn === run3d) $("busy3d").hidden = true;
  }
}

// ---------- files ----------
const fileName = (s) => s.normalize("NFKD").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "bin";

function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Settings from the user's own Bambu Studio project, kept on this device only.
const SETTINGS = "gridfinity-v2-bambu", STOCK_PRINTER = "gridfinity-v2-stock-printer";
let ownSettings = null, selectedPrinter;
try {
  selectedPrinter = localStorage.getItem(STOCK_PRINTER);
  const text = localStorage.getItem(SETTINGS);
  if (text) ownSettings = readSettings(text);
} catch (error) { console.warn("Saved printer settings could not be read", error); }

function profileFor(printer) {
  const models = stockPrinters(printer);
  return ownSettings ?? stockSettings(printer, models.includes(selectedPrinter) ? selectedPrinter : models[0]);
}

function printerChoice(printer) {
  const models = stockPrinters(printer);
  if (!models.length) return `<p>For this bed, add your settings in Print files → Bambu Studio.</p>`;
  return `<label class="num">Bambu Studio opens with<select class="text" data-field="stockPrinter">${models.map((model) =>
    `<option${selectedPrinter === model ? " selected" : ""}>${model}</option>`).join("")}</select></label>
<p>0.4 mm nozzle · 0.20 mm Standard · PLA Basic · Textured PEI · No skirt or brim</p>`;
}

async function zip(files, name) {
  const { default: JSZip } = await import("jszip");
  const z = new JSZip();
  for (const f of files) z.file(f.name, f.bytes);
  download(await z.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 4 } }), name, "application/zip");
}

async function binFiles(bins, project) {
  const used = new Set();
  const all = await Promise.all(bins.map((b) => binStls(b, project)));
  return all.flatMap((parts, i) => {
    let stem = fileName(bins[i].name);
    for (let n = 2; used.has(stem); n++) stem = `${fileName(bins[i].name)}-${n}`;
    used.add(stem);
    return parts.map(({ label, bytes }) => ({ name: `${stem}${label}.stl`, bytes }));
  });
}

async function plateFiles(project) {
  const files = [];
  for (const { tile: [w, d, cell], count } of baseTiles({ ...plateSpans(project), cell: project.grid.cell_mm })) {
    const size = `${w}x${d}`;
    const bytes = await baseplateStl(w, d, cell);
    for (let i = 1; i <= count; i++) files.push({ name: `baseplate-${size}${count > 1 ? `-${i}` : ""}.stl`, bytes });
  }
  return files;
}

/** Build only the winning tiles and serialize the exact plan shown in the dialog. */
async function bambuProject(plan) {
  const { default: JSZip } = await import("jszip");
  const z = new JSZip();
  await Promise.all(plan.tiles.map(async (t) => { t.mesh = (await plateObject(...t.tile)).mesh; }));
  for (const f of projectFiles(plan)) z.file(f.name, f.text);
  return z.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 4 } });
}

async function saveBambu() {
  const b = structuredClone(bin()), project = structuredClone(state.project), name = `${fileName(b.name)}.3mf`;
  try {
    const profile = profileFor(project.printer);
    download(await bambuProject(planPlates(await binObjects(b, project), project.printer, profile)), name, "model/3mf");
    toast(`Saved ${name}`);
  } catch (error) { console.error(error); toast(`Couldn't make that file. ${error.message}`); }
}

async function saveBin() {
  const b = structuredClone(bin()), project = structuredClone(state.project);
  try {
    const files = await binFiles([b], project);
    if (files.length === 1) download(files[0].bytes, files[0].name, "model/stl");
    else await zip(files, `${fileName(b.name)}.zip`);
    toast(files.length === 1 ? `Saved ${files[0].name}` : `Saved ${b.name} as ${files.length} files`);
  } catch (error) { console.error(error); toast(`Couldn't make that file. ${error.message}`); }
}

function plateSvg({ xs, ys }) {
  const u = 29, gap = 6;
  const W = xs.reduce((a, b) => a + b, 0) * u + (xs.length - 1) * gap, H = ys.reduce((a, b) => a + b, 0) * u + (ys.length - 1) * gap;
  let out = "", y = 0;
  for (const d of ys) {
    let x = 0;
    for (const w of xs) {
      out += `<rect x="${x}" y="${y}" width="${w * u}" height="${d * u}" rx="4" fill="#23292c"/>`;
      for (let i = 0; i < w; i++) for (let j = 0; j < d; j++) out += `<rect x="${x + i * u + 2}" y="${y + j * u + 2}" width="${u - 4}" height="${u - 4}" rx="4" fill="#3a4449"/>`;
      x += w * u + gap;
    }
    y += d * u + gap;
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Baseplate in ${xs.length * ys.length} pieces">${out}</svg>`;
}

function settingsHtml(printer) {
  const { bed_x_mm: bx, bed_y_mm: by } = printer;
  const own = ownSettings;
  if (!own) return `<div class="own">${printerChoice(printer)}<button class="btn" data-act="settings">Add my settings from a project</button></div>`;
  const other = own.bed && (Math.abs(own.bed[0] - bx) > 1 || Math.abs(own.bed[1] - by) > 1);
  return `<div class="own"><p><b>Opening the file selects these settings</b></p><p>${own.names.map(esc).join("<br>")}</p>${other ? `<p class="alert">Packing on the project’s ${own.bed.join(" × ")} mm bed. Drawer splits use ${bx} × ${by} mm.</p>` : ""}
<div class="acts"><button class="btn" data-act="settings">Replace</button><button class="btn" data-act="noSettings">Remove</button></div></div>`;
}

let job = null;
async function openPrint() {
  const project = structuredClone(state.project), spans = plateSpans(project), pieces = spans.xs.length * spans.ys.length;
  const base = { ...spans, cell: project.grid.cell_mm };
  // Show split assemblies with their keys and plate assignments by default.
  const joined = project.buckets.some((b) => isSplit(project, b) && hasJoin(b));
  const mine = job = { project, active: 0, format: joined ? "bambu" : "stl", made: {}, want: { bins: project.buckets.length > 0, plate: pieces > 0, file: true } };
  const { bed_x_mm: bx, bed_y_mm: by } = project.printer;
  const stops = findProblems(project).filter((p) => p.stop);
  const count = (list) => list.reduce((sum, o) => sum + (o.count ?? 1), 0);
  const show = () => {
    if (job !== mine) return;
    const bambu = mine.format === "bambu", { bins, plate } = mine.made[mine.format] ?? {};
    const row = (key, title, note, files, off) => `<label class="check"><input type="checkbox" data-want="${key}"${mine.want[key] ? " checked" : ""}${off ? " disabled" : ""}><span><b>${title}</b><small>${note}</small></span><b>${off ? 0 : files ? count(files) : "…"}</b></label>`;
    const parts = [mine.want.bins && bins, mine.want.plate && plate].filter(Boolean).flat();
    const picked = [...(bambu ? [] : parts), ...(mine.want.file ? mine.file : [])];
    let preview = "", issue = "", split = spans;
    mine.guide = null;
    if (bambu && parts.length) {
      try {
        const plan = planPlates(mine.want.bins ? bins : [], project.printer, profileFor(project.printer), mine.want.plate && pieces ? base : undefined);
        split = plan.spans ?? spans;
        mine.guide = plateGuide(plan, project);
        mine.active = Math.min(mine.active, plan.plates - 1);
        preview = platePreview(mine.guide, mine.active);
        picked.unshift({ name: `${fileName(project.name)}.3mf`, plan });
      } catch (error) { issue = error.message; }
    }
    const ready = bins && plate;
    const tileSizes = [...new Set(split.ys.flatMap((d) => split.xs.map((w) => `${w} × ${d}`)))].join(", ");
    const binsNote = mine.guide && mine.want.bins ? mine.guide.binSummary : joined ? "Every piece and key" : "Every piece";
    fill($("print"), `<div class="print-panel${bambu ? " studio" : ""}">
<div class="pad print-head"><div class="head"><h2 id="printTitle" tabindex="-1" autofocus style="font-size:22px">Print files</h2>${iconBtn("close", "dismiss", "Close")}</div>
${seg("File type", "format", [["bambu", "Bambu Studio"], ["stl", "STL files"]], mine.format)}</div>
${bambu ? preview : pieces ? `<div class="plates">${plateSvg(spans)}<p>${pieces === 1 ? `The baseplate fits your ${bx} × ${by} mm bed in one piece.` : `The baseplate is bigger than your ${bx} × ${by} mm bed, so it prints in ${pieces} pieces.`}</p></div>` : ""}
<div class="pad print-options">
${stops.map((p) => `<p class="alert">${esc(p.text)}</p>`).join("")}${mine.error ? `<p class="alert">${esc(mine.error)}</p>` : ""}
<p class="fine">${bambu ? "Open the 3MF as a project in Bambu Studio to keep the plate layout." : "For any slicer. One STL file for each piece."}</p>
${bambu ? settingsHtml(project.printer) : ""}${bambu && mine.settingsError ? `<p role="alert" class="alert">${esc(mine.settingsError)}</p>` : ""}
<div>${row("bins", "Bins", binsNote, bins, !project.buckets.length)}${row("plate", "Baseplate", tileSizes || "The drawer is too small", plate, !pieces)}${row("file", "Project file (.json)", "Reopen your drawer to keep editing", mine.file)}</div>
${issue ? `<p role="alert" class="alert">${esc(issue)}</p>` : ""}
</div><div class="go"><button class="btn hot wide" data-act="download"${ready && picked.length && !issue ? "" : " disabled"}>${!ready ? "Preparing files…" : picked.length === 1 ? `Download ${esc(picked[0].name)}` : `Download ${picked.length} files (.zip)`}</button></div></div>`);
    mine.picked = picked;
  };
  mine.show = show;
  mine.file = [{ name: `${fileName(project.name)}.json`, bytes: JSON.stringify(project, null, 2) }];
  mine.load = async () => {
    const { format } = mine;
    if (mine.made[format]) return;
    mine.error = "";
    try {
      const [bins, plate] = await Promise.all(format === "stl" ? [binFiles(project.buckets, project), plateFiles(project)]
        : [Promise.all(project.buckets.map((b) => binObjects(b, project))).then((all) => all.flat()), baseTiles(base)]);
      mine.made[format] = { bins, plate };
    } catch (error) { console.error(error); mine.error = `Couldn't make the files. ${error.message}`; }
    show();
  };
  show();
  $("print").showModal();
  await mine.load();
}

function openMenu() {
  fill($("menu"), `<div class="pad"><div class="head"><h2 id="menuTitle" tabindex="-1" autofocus style="font-size:22px">Drawer</h2>${iconBtn("close", "dismiss", "Close")}</div>
<label class="num">Name<input class="text" data-field="project" value="${esc(state.project.name)}" maxlength="60"></label><div class="phone">${drawerFields()}</div>
<div class="stack"><button class="btn" data-act="open">Open a project file</button><button class="btn" data-act="save">Save a project file</button><button class="btn" data-act="new">Start a new drawer</button><button class="btn" data-act="example">Open the example drawer</button></div></div>`);
  if (!$("menu").open) $("menu").showModal();
}

function replaceProject(project, note) {
  const before = JSON.stringify(state.project);
  Object.assign(state, { project, selected: null, zoom: null, tool: "draw" });
  remember(before);
  save();
  $("menu").close();
  render();
  toast(note);
}

$("file").addEventListener("change", async (e) => {
  const [f] = e.target.files;
  e.target.value = "";
  if (!f) return;
  try {
    const project = checked(parseImportedProject(await f.text()));
    keepSizes(project);
    replaceProject(project, "Project opened. Bins keep their saved sizes.");
  } catch (error) {
    toast(error instanceof SyntaxError || error instanceof TypeError ? "This file isn't a drawer project." : error.message);
  }
});

$("settingsFile").addEventListener("change", async (e) => {
  const [f] = e.target.files;
  e.target.value = "";
  if (!f) return;
  try {
    const { default: JSZip } = await import("jszip");
    const zipped = await JSZip.loadAsync(f).catch(() => { throw new Error("That isn't a Bambu Studio project."); });
    ownSettings = readSettings(await zipped.file("Metadata/project_settings.config")?.async("string"));
    job.settingsError = "";
    try { localStorage.setItem(SETTINGS, ownSettings.text); } catch { /* used until the page closes */ }
    job.show();
    render();
  } catch (error) { job.settingsError = error.message; job.show(); }
});

// ---------- controls ----------
const actions = {
  undo: () => travel("undo", "redo"),
  redo: () => travel("redo", "undo"),
  menu: openMenu,
  print: openPrint,
  dismiss: (e) => e.closest("dialog").close(),
  fit: () => { state.zoom = null; renderPlan(); },
  view: (e) => { state.view = e.dataset.v; if (state.view === "3d") state.scope = bin() ? "bin" : "drawer"; render(); },
  scope: (e) => { state.scope = e.dataset.v; render(); },
  tool: (e) => { state.tool = e.dataset.v; if (state.tool === "erase") state.selected = null; render(); },
  done: () => { state.tool = "draw"; render(); },
  pick: (e) => { if (e.dataset.id) select(e.dataset.id); else openMenu(); },
  close: () => { state.tool = "draw"; select(null); },
  reshape: () => { state.tool = "shape"; state.view = "plan"; render(); },
  turn: () => { if (edit((p) => turnBin(p, bin())) === false) toast("There's no room to turn this bin."); },
  copy: () => {
    const made = edit((p) => copyBin(p, bin()) ?? false);
    if (made) select(made.id); else toast("There's no room for a copy.");
  },
  del: () => { const { name } = bin(); edit((p) => { p.buckets = p.buckets.filter((b) => b.id !== state.selected); }); toast(`Deleted ${name}. Undo brings it back.`); },
  lip: () => edit(() => { bin().include_lip = bin().include_lip === false; }),
  magnet: () => edit(() => { bin().magnet_holes = !bin().magnet_holes; }),
  screw: () => edit(() => { bin().screw_holes = !bin().screw_holes; }),
  corners: () => edit(() => { bin().only_corners_holes = !bin().only_corners_holes; }),
  scoop: () => edit(() => { bin().scoop = bin().scoop > 0 ? 0 : 1; }),
  reach: () => edit((p) => { bin().reach = !isReaching(p, bin()); refit(p, bin()); }),
  split: () => edit(() => { const on = !(bin().split?.enabled && bin().split.strategy === "naive"); bin().split = { ...bin().split, enabled: on, strategy: on ? "naive" : "auto", parts: [] }; }),
  join: (e) => edit(() => { bin().split = { ...bin().split, join: e.dataset.v }; }),
  assemble: () => {
    Object.assign(state, { view: "3d", scope: "bin", tool: "draw" });
    render();
    building.waiting = true;
    schedule3d();
  },
  play: playBuilding,
  stl: saveBin,
  bambu: saveBambu,
  settings: () => $("settingsFile").click(),
  noSettings: () => { job.settingsError = ""; ownSettings = null; try { localStorage.removeItem(SETTINGS); } catch { /* nothing was kept */ } job.show(); render(); },
  inspectPlate: (button) => {
    job.active = Number(button.dataset.v);
    for (const b of button.parentElement.children) b.setAttribute("aria-pressed", String(b === button));
    const contents = $("plate-contents");
    contents.innerHTML = plateContents(job.guide, job.active);
    // Keep the selection in sight while revealing its list above the sticky download button.
    const dialog = $("print"), bounds = contents.getBoundingClientRect();
    const visible = dialog.querySelector(".go").getBoundingClientRect().top - bounds.top;
    const shift = Math.min(bounds.height + 8, 240) - visible;
    const room = button.getBoundingClientRect().top - dialog.getBoundingClientRect().top;
    if (shift > 0 && room > 0) dialog.scrollTop += Math.min(shift, room);
  },
  format: (e) => { job.format = e.dataset.v; job.show(); job.load(); },
  open: () => $("file").click(),
  save: () => { download(JSON.stringify(state.project, null, 2), `${fileName(state.project.name)}.json`, "application/json"); $("menu").close(); },
  new: () => replaceProject({ ...blank(), printer: { ...state.project.printer } }, "New drawer. Undo brings the last one back."),
  example: () => replaceProject(exampleProject(blank()), "Example drawer opened."),
  download: async (e) => {
    const owner = job;
    const { picked, project } = owner;
    e.disabled = true;
    try {
      const files = await Promise.all(picked.map(async (f) => (f.plan ? { name: f.name, bytes: await bambuProject(f.plan) } : f)));
      if (files.length === 1) download(files[0].bytes, files[0].name, files[0].name.endsWith("json") ? "application/json" : files[0].name.endsWith("3mf") ? "model/3mf" : "model/stl");
      else await zip(files, `${fileName(project.name)}.zip`);
      // An older export may finish after Print files was dismissed and reopened.
      if (job === owner && $("print").open) $("print").close();
      toast("Download started.");
    } catch (error) { console.error(error); e.disabled = false; toast("The download failed. Check your connection and try again."); }
  },
};
for (const [name, dir] of [["+", 1], ["-", -1]]) {
  actions[`height${name}`] = () => edit(() => { bin().height_mm = stepHeight(bin().height_mm, dir); });
  const size = (dw, dd) => () => {
    const { w, d } = bin().base_cells;
    if (w + dw * dir < 1 || d + dd * dir < 1) return;
    if (edit((p) => resizeBin(p, bin(), w + dw * dir, d + dd * dir)) === false) toast("There's no room to grow that way.");
  };
  actions[`width${name}`] = size(1, 0);
  actions[`depth${name}`] = size(0, 1);
}

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (el) actions[el.dataset.act](el);
  else if (e.target instanceof HTMLDialogElement) e.target.close();
});

const LIMITS = {
  "drawer.width_mm": [20, 3000], "drawer.depth_mm": [20, 3000], "drawer.height_mm": [0, 1000],
  "printer.bed_x_mm": [50, 2000], "printer.bed_y_mm": [50, 2000], "grid.cell_mm": [20, 100],
  height: [MIN_HEIGHT, MAX_HEIGHT], scoop: [5, 100],
};

document.addEventListener("change", (e) => {
  const { field, want } = e.target.dataset;
  if (field === "stockPrinter") {
    selectedPrinter = e.target.value;
    try { localStorage.setItem(STOCK_PRINTER, selectedPrinter); } catch { /* session only */ }
    if ($("print").open) job.show();
    render();
    return;
  }
  if (want) { job.want[want] = e.target.checked; return job.show(); }
  if (!field) return;
  const text = e.target.value.trim();
  if (field === "name") edit(() => { bin().name = text || bin().name; });
  else if (field === "project") edit((p) => { p.name = text || p.name; });
  else {
    let v = parseFloat(text);
    if (Number.isFinite(v)) {
      const [min, max] = LIMITS[field] ?? [0, 3000];
      v = Math.min(max, Math.max(min, v));
      edit((p) => {
        if (field === "height") bin().height_mm = v;
        else if (field === "scoop") bin().scoop = v / 100;
        else if (field.startsWith("body.")) {
          const k = field[5];
          bin().body_mm[k] = k === "w" || k === "d" ? Math.max(15, v) : v;
        } else {
          const [group, key] = field.split(".");
          const follow = p.buckets.filter((b) => group === "grid" || isStandard(p, b) || isReaching(p, b));
          p[group][key] = v;
          if (group !== "printer") {
            follow.forEach((b) => refit(p, b));
            state.zoom = null;
          }
        }
      });
    }
    // Show what was kept, also when the entry was refused or clamped.
    for (const id of ["left", "inspect", "menu"]) $(id).lastHtml = null;
    render();
  }
  if ($("menu").open) openMenu();
});
document.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input[data-field]")) e.target.blur(); });

addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select") || document.querySelector("dialog[open]")) return;
  const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  const go = (f) => { e.preventDefault(); f(); };
  if (mod && k === "z") return go(e.shiftKey ? actions.redo : actions.undo);
  if (mod && k === "y") return go(actions.redo);
  if (mod && k === "d" && bin()) return go(actions.copy);
  if (mod || e.altKey) return;
  const tool = { b: "draw", d: "draw", p: "shape", s: "shape", e: "erase" }[k];
  if (tool) return go(() => { state.tool = tool; state.view = "plan"; render(); });
  if (!bin()) return;
  if (k === "escape") return go(actions.close);
  if (k === "delete" || k === "backspace") return go(actions.del);
  if (k === "r") return go(actions.turn);
  const by = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k];
  if (by) go(() => edit((p) => {
    if (!cellsFree(p, bin().cells_xy.map(([x, y]) => [x + by[0], y + by[1]]), state.selected)) return false;
    moveBin(p, bin(), ...by);
  }));
});

desk.addEventListener("change", render);
render();
