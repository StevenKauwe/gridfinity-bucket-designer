// Gridfinity geometry, built directly instead of through OpenSCAD.
//
// Every horizontal slice of a bin's walls, lip, cavity and feet is the same
// outline inset by some distance. `loft` turns an outline plus a list of
// [z, inset] pairs into a closed solid, for rectangles and for any other set of
// joined cells. Manifold only joins the feet and cuts holes, scoops and splits.
//
// Dimensions follow kennetek/gridfinity-rebuilt-openscad (MIT) and the spec at
// https://gridfinity.xyz/specification/.

import { splitAxisOnBaseCells } from "../../src/split.js";

const ARC = 16; // segments per quarter turn; at most 0.005 mm off a true arc
const R = 3.75; // outer corner radius
const GAP = 0.25; // foot clearance on each side of a cell
const WALL = 0.95;
const FILLET = 2.8;
const FOOT_H = 4.75;
const BASE_H = 7;
const LIP_DEPTH = 2.6;
const LIP_SUPPORT = 3.8;
const LIP_TOP_R = 0.6;
const EPS = 0.001;

// The rounded lip tip touches the 45 degree face (z = 4.4 - inset) and the
// outer wall (inset = 0), which fixes its centre.
const lipCentreZ = 4.4 - LIP_TOP_R - LIP_TOP_R * Math.SQRT2;
export const LIP_H = lipCentreZ + LIP_TOP_R;
export const MIN_HEIGHT = 14;

const key = (x, y) => `${x},${y}`;

/** Split cells into groups joined edge to edge. Corner contact cannot print as one part. */
export function cellGroups(cells) {
  const left = new Map(cells.map(([x, y]) => [key(x, y), [x, y]]));
  const groups = [];
  while (left.size) {
    const [first] = left.values();
    left.delete(key(...first));
    const group = [first];
    for (let i = 0; i < group.length; i++) {
      const [x, y] = group[i];
      for (const near of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (left.delete(key(...near))) group.push(near);
      }
    }
    groups.push(group);
  }
  return groups;
}

/** Corner loops around a cell group, solid on the left (outside loop runs counter-clockwise). */
export function traceLoops(cells) {
  const has = new Set(cells.map(([x, y]) => key(x, y)));
  const out = new Map();
  const add = (x, y, dx, dy) => {
    const k = key(x, y);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push({ x, y, dx, dy });
  };
  for (const [x, y] of cells) {
    if (!has.has(key(x, y - 1))) add(x, y, 1, 0);
    if (!has.has(key(x + 1, y))) add(x + 1, y, 0, 1);
    if (!has.has(key(x, y + 1))) add(x + 1, y + 1, -1, 0);
    if (!has.has(key(x - 1, y))) add(x, y + 1, 0, -1);
  }
  const loops = [];
  for (const starts of out.values()) {
    while (starts.length) {
      const edges = [starts.pop()];
      for (;;) {
        const e = edges.at(-1);
        const next = out.get(key(e.x + e.dx, e.y + e.dy));
        if (!next?.length) break;
        // Where two cells touch only at a corner, turn left to stay on this one.
        let i = next.findIndex((n) => e.dx * n.dy - e.dy * n.dx > 0);
        if (i < 0) i = 0;
        edges.push(next.splice(i, 1)[0]);
      }
      const loop = edges.filter((e, i) => {
        const p = edges.at(i - 1);
        return p.dx !== e.dx || p.dy !== e.dy;
      });
      loops.push(loop.map(({ x, y, dx, dy }) => ({ x, y, dx, dy })));
    }
  }
  return loops;
}

/**
 * Bin outline in millimetres. The editor's y axis points toward the user, a
 * printed part's points away, so rows are flipped here. Without the flip an L
 * would print as its mirror image.
 */
export function binOutline(cells, bucket, cell) {
  const base = bucket.base_cells;
  const body = bucket.body_mm;
  const inset = {
    left: body.x - base.x * cell,
    right: (base.x + base.w) * cell - body.x - body.w,
    back: body.y - base.y * cell,
    front: (base.y + base.d) * cell - body.y - body.d,
  };
  // Inner edges of an L get the same clearance as its fitted outer edges.
  const inner = Math.min(0.5, Math.max(0, ...Object.values(inset)));
  const flipped = cells.map(([x, y]) => [x, -y - 1]);
  const edgeAt = (e) => {
    if (e.dx) {
      const row = -e.y; // editor grid line
      if (e.dx > 0) return e.y * cell + (row === base.y + base.d ? inset.front : inner);
      return e.y * cell - (row === base.y ? inset.back : inner);
    }
    if (e.dy > 0) return e.x * cell - (e.x === base.x + base.w ? inset.right : inner);
    return e.x * cell + (e.x === base.x ? inset.left : inner);
  };
  const loops = traceLoops(flipped).map((loop) => loop.map((e, i) => {
    const p = loop.at(i - 1);
    return {
      x: e.dx ? edgeAt(p) : edgeAt(e),
      y: e.dx ? edgeAt(e) : edgeAt(p),
      dx: e.dx, dy: e.dy, px: p.dx, py: p.dy,
      convex: p.dx * e.dy - p.dy * e.dx > 0,
    };
  }));
  return { loops, inner };
}

function rectLoop(x0, y0, x1, y1) {
  return [
    { x: x0, y: y0, dx: 1, dy: 0, px: 0, py: -1, convex: true },
    { x: x1, y: y0, dx: 0, dy: 1, px: 1, py: 0, convex: true },
    { x: x1, y: y1, dx: -1, dy: 0, px: 0, py: 1, convex: true },
    { x: x0, y: y1, dx: 0, dy: -1, px: -1, py: 0, convex: true },
  ];
}

// One loop inset by d. The point count never depends on d, so rings stitch.
function ring(loop, d, radius) {
  const pts = [];
  for (const c of loop) {
    // Unit vectors from the corner into the solid along each edge's inward normal.
    const nx = -c.py - c.dy;
    const ny = c.px + c.dx;
    const r = Math.max(EPS, c.convex ? radius - d : d);
    const cx = c.convex ? c.x + nx * radius : c.x;
    const cy = c.convex ? c.y + ny * radius : c.y;
    // Convex arcs start at the previous edge's outward normal, inner corners
    // at its inward normal, and both sweep a quarter turn toward the next edge.
    const s = c.convex ? 1 : -1;
    const start = Math.atan2(-c.px * s, c.py * s);
    for (let i = 0; i <= ARC; i++) {
      const a = start + s * (i / ARC) * (Math.PI / 2);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return pts;
}

/** Closed solid from rings of [z, inset], listed from the bottom cap around to the top cap. */
function loft(wasm, loops, profile, radius = R) {
  const verts = [];
  const tris = [];
  const counts = loops.map((l) => l.length * (ARC + 1));
  const size = counts.reduce((a, b) => a + b, 0);
  const rings = profile.map(([z, d]) => loops.map((l) => ring(l, d, radius)).map((pts) => {
    for (const [x, y] of pts) verts.push(x, y, z);
    return pts;
  }));
  for (let k = 0; k + 1 < rings.length; k++) {
    let at = 0;
    for (const n of counts) {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = k * size + at + i, b = k * size + at + j;
        tris.push(a, b, b + size, a, b + size, a + size);
      }
      at += n;
    }
  }
  const top = (rings.length - 1) * size;
  for (const [a, b, c] of wasm.triangulate(rings[0])) tris.push(a, c, b);
  for (const [a, b, c] of wasm.triangulate(rings.at(-1))) tris.push(top + a, top + b, top + c);
  const solid = new wasm.Manifold(new wasm.Mesh({
    numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris),
  }));
  wasm.keep?.(solid);
  return solid;
}

function shellProfile(height, lip, ledge) {
  const out = [[FOOT_H, ledge], [BASE_H, ledge]];
  if (ledge > 0) out.push([BASE_H, 0]);
  const inside = [];
  let infill = height - BASE_H;
  if (lip) {
    const z = height - LIP_H; // where the lip starts
    infill -= LIP_H + LIP_SUPPORT;
    for (let i = 0; i <= 12; i++) {
      const a = (i / 12) * (3 * Math.PI) / 4;
      out.push([z + lipCentreZ + LIP_TOP_R * Math.sin(a), LIP_TOP_R - LIP_TOP_R * Math.cos(a)]);
    }
    inside.push([z + 2.5, 1.9], [z + 0.7, 1.9], [z, LIP_DEPTH], [z - 1.2, LIP_DEPTH],
      [z - 1.2 - (LIP_DEPTH - WALL), WALL]);
  } else {
    out.push([height, 0]);
    inside.push([height, WALL]);
  }
  // Very low bins: stop the inside face at the floor.
  const kept = [];
  for (const p of inside) {
    if (p[0] <= BASE_H + EPS) {
      const q = kept.at(-1);
      const t = (q[0] - BASE_H) / (q[0] - p[0]);
      kept.push([BASE_H, q[1] + t * (p[1] - q[1])]);
      return [...out, ...kept];
    }
    kept.push(p);
  }
  const r = Math.min(FILLET, Math.max(0, infill));
  if (r > EPS) {
    for (let i = 0; i <= 10; i++) {
      const a = (i / 10) * (Math.PI / 2);
      kept.push([BASE_H + r - r * Math.sin(a), WALL + r - r * Math.cos(a)]);
    }
  } else kept.push([BASE_H, WALL]);
  return [...out, ...kept];
}

const box = (wasm, x, y, z) => wasm.Manifold.cube([x, y, z], true);

// Bridges the top of a hole in thin crossed layers so it prints without support.
function printableTop(wasm, ri, ro, height, layers) {
  const steps = Math.max(layers - 1, 1);
  const outer = 2 * (ro + 0.02);
  const per = (outer - 2 * (ri + 0.02)) / steps;
  const z0 = height - layers * 0.2;
  const block = box(wasm, outer + 0.02, outer + 0.02, layers * 0.24).translate([0, 0, layers * 0.12 + z0]);
  const cuts = [];
  for (let i = 1; i <= layers; i++) {
    const x = outer - per * (i - 1);
    const y = i <= steps ? outer - per * i : x;
    cuts.push(box(wasm, x, y, 0.24).rotate([0, 0, i % 2 ? 0 : 90]).translate([0, 0, 0.1 + z0 + (i - 1) * 0.2]));
  }
  return block.subtract(wasm.Manifold.union(cuts));
}

function holeCutter(wasm, magnet, screw) {
  const { Manifold, CrossSection } = wasm;
  const parts = [];
  if (magnet) {
    const layers = screw ? 2 : 3;
    const depth = 2.4 + layers * 0.2;
    const ribs = [];
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * 2 * Math.PI;
      const r = 3.1 + 0.15 * Math.sin(8 * a);
      ribs.push([r * Math.cos(Math.PI / 2 - a), r * Math.sin(Math.PI / 2 - a)]);
    }
    const hole = Manifold.extrude(CrossSection.evenOdd([ribs.reverse()]), depth)
      .subtract(printableTop(wasm, screw ? 1.5 : 1, 3.25, depth, layers));
    parts.push(hole, Manifold.cylinder(2.4, 4.05, 1.65, 64));
  }
  if (screw) {
    parts.push(Manifold.cylinder(FOOT_H + 1, 1.5, 1.5, 48), Manifold.cylinder(2.3, 2.3, 0.001, 48));
  }
  return Manifold.union(parts);
}

function footProfile(top) {
  return [[0, 2.95], [0.8, 2.15], [2.6, 2.15], [FOOT_H, 0], [top, 0]];
}

const CORNERS = [[1, 1, 0], [-1, 1, 90], [-1, -1, 180], [1, -1, 270]];

function feet(wasm, cells, outline, bucket, cell) {
  const magnet = !!bucket.magnet_holes;
  const screw = !!bucket.screw_holes;
  const half = cell / 2 - GAP;
  // A sliver of overlap keeps the feet and the floor above them one solid.
  const plain = loft(wasm, [rectLoop(-half, -half, half, half)], footProfile(FOOT_H + 0.02));
  const at = half - 2.95 - 4.8;
  const cutter = magnet || screw ? holeCutter(wasm, magnet, screw) : null;
  const cutAt = ([sx, sy, turn]) => cutter.rotate([0, 0, turn]).translate([sx * at, sy * at, 0]);
  const has = new Set(cells.map(([x, y]) => key(x, y)));
  const cache = new Map();

  // Bodies that reach past their cells keep a partial foot under the overhang.
  const xs = outline.loops.flat().map((c) => c.x);
  const ys = outline.loops.flat().map((c) => c.y);
  const over = new Map(cells.map((c) => [key(...c), c]));
  const base = bucket.base_cells;
  const x0 = Math.floor(Math.min(...xs) / cell + EPS), x1 = Math.ceil(Math.max(...xs) / cell - EPS);
  const y0 = Math.floor(-Math.max(...ys) / cell + EPS), y1 = Math.ceil(-Math.min(...ys) / cell - EPS);
  for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) {
    const cx = Math.min(base.x + base.w - 1, Math.max(base.x, x));
    const cy = Math.min(base.y + base.d - 1, Math.max(base.y, y));
    if ((cx !== x || cy !== y) && has.has(key(cx, cy))) over.set(key(x, y), [x, y]);
  }
  const all = [...over.values()].map(([x, y]) => {
    let holes = [];
    if (cutter) {
      holes = CORNERS.filter(([sx, sy]) => !bucket.only_corners_holes
        || (has.has(key(x, y)) && !has.has(key(x + sx, y)) && !has.has(key(x, y - sy))));
    }
    const id = holes.map((h) => h[2]).join();
    if (!cache.has(id)) {
      cache.set(id, holes.length ? plain.subtract(wasm.Manifold.union(holes.map(cutAt))) : plain);
    }
    return cache.get(id).translate([(x + 0.5) * cell, -(y + 0.5) * cell, 0]);
  });
  const fits = over.size === cells.length && outline.fits;
  if (fits) return all;
  const body = loft(wasm, outline.loops, [[-1, 0.01], [FOOT_H + 1, 0.01]]);
  return [wasm.Manifold.union(all).intersect(body)];
}

const scoopRadius = (amount, height, lip) => Math.min(1, amount) * (height - BASE_H - (lip ? LIP_H + LIP_SUPPORT : 0)) / 2;

// Ramp along every wall that faces the front of the drawer.
function scoops(wasm, outline, amount, height, lip) {
  const r = scoopRadius(amount, height, lip);
  if (!(r > FILLET / 4)) return [];
  const profile = [[-0.5, -0.5], [r, -0.5], [r, 0]];
  for (let i = 1; i <= 24; i++) {
    const a = (i / 24) * (Math.PI / 2);
    profile.push([r - r * Math.sin(a), r - r * Math.cos(a)]);
  }
  profile.push([-0.5, r]);
  const out = [];
  for (const loop of outline.loops) loop.forEach((c, i) => {
    if (c.dx !== 1) return;
    const end = loop[(i + 1) % loop.length];
    const from = c.x + (c.convex ? WALL / 2 : 0);
    const to = end.x - (end.convex ? WALL / 2 : 0);
    // Extrude in z, then lay it along x with the ramp rising toward the wall.
    out.push(wasm.Manifold.extrude(wasm.CrossSection.evenOdd([profile]), to - from)
      .rotate([90, 0, 90]).translate([from, c.y + WALL, BASE_H]));
  });
  if (!out.length) return [];
  const inside = loft(wasm, outline.loops, [[BASE_H - 0.6, WALL / 2], [height, WALL / 2]]);
  return [wasm.Manifold.union(out).intersect(inside)];
}

function buildGroup(wasm, cells, bucket, cell) {
  const outline = binOutline(cells, bucket, cell);
  const lip = bucket.include_lip !== false;
  const height = Math.max(MIN_HEIGHT, Number(bucket.height_mm));
  const { x, y, w, d } = bucket.body_mm;
  const base = bucket.base_cells;
  outline.fits = x <= base.x * cell + GAP + EPS && y <= base.y * cell + GAP + EPS
    && x + w >= (base.x + base.w) * cell - GAP - EPS && y + d >= (base.y + base.d) * cell - GAP - EPS;
  const ledge = outline.inner < GAP ? GAP - outline.inner : 0;
  const shell = loft(wasm, outline.loops, shellProfile(height, lip, ledge));
  const extras = Number(bucket.scoop) > 0 ? scoops(wasm, outline, Number(bucket.scoop), height, lip) : [];
  return wasm.Manifold.union([shell, ...feet(wasm, cells, outline, bucket, cell), ...extras]);
}

/** Solids for one bin, in drawer millimetres with y pointing to the back of the drawer. */
export function buildBin(wasm, bucket, cell) {
  return cellGroups(bucket.cells_xy).map((group) => buildGroup(wasm, group, bucket, cell));
}

/**
 * Glue joint between two pieces of a split bin. The smaller piece carries it:
 * a tab along the inside of each wall and a sloped tongue across the floor. It
 * slides in along the cut. Every underside rises at 45 degrees, so it prints
 * without support, and nothing reaches below the floor into the baseplate.
 */
export const JOINT = { gap: 0.15, reach: 10, tab: 1.2, root: 4, tongue: 1.5 };

/** Solid from a side profile of [along, z] points; `along` runs from the cut into the other piece. */
function prism(wasm, profile, seam, from, to) {
  const ccw = profile.reduce((sum, [x, z], i) => {
    const [u, v] = profile[(i + 1) % profile.length];
    return sum + x * v - u * z;
  }, 0) > 0;
  const solid = wasm.Manifold.extrude(wasm.CrossSection.evenOdd([ccw ? profile : [...profile].reverse()]), to - from);
  // Local (along, z, across) to drawer axes. Both maps are plain rotations.
  if (seam.axis === "y") {
    const up = solid.rotate([90, 0, 90]); // (across, along, z)
    return seam.dir > 0 ? up.translate([from, seam.at, 0]) : up.rotate([0, 0, 180]).translate([to, seam.at, 0]);
  }
  const up = solid.rotate([90, 0, 0]); // (along, -across, z)
  return seam.dir > 0 ? up.translate([seam.at, to, 0]) : up.rotate([0, 0, 180]).translate([seam.at, from, 0]);
}

function joint(wasm, bucket, cell, seam, others) {
  const { gap, reach, tab, root, tongue } = JOINT;
  const length = Math.min(reach, seam.room);
  const lip = bucket.include_lip !== false;
  const height = Math.max(MIN_HEIGHT, Number(bucket.height_mm));
  const top = lip ? height - LIP_H - 1.2 - (LIP_DEPTH - WALL) - gap : height;
  const start = BASE_H + FILLET + 0.2;
  const end = Math.min(length, top - start - 1);
  const alongX = seam.axis === "x";
  const tongues = [], grooves = [], tabs = [];

  for (const cells of cellGroups(bucket.cells_xy)) {
    for (const loop of binOutline(cells, bucket, cell).loops) loop.forEach((c, i) => {
      const next = loop[(i + 1) % loop.length];
      if (alongX ? !c.dx : !c.dy) return;
      const span = alongX ? [c.x, next.x] : [c.y, next.y];
      const past = Math.max(...span.map((v) => (v - seam.at) * seam.dir));
      const before = Math.max(...span.map((v) => (seam.at - v) * seam.dir));
      if (end < 3 || past < end + R + 1 || before < root + R) return;
      if (Number(bucket.scoop) > 0 && c.dx === 1) return; // the scoop is a big joint face already
      const wall = alongX ? c.y : c.x, inward = alongX ? c.dx : -c.dy;
      const strip = (profile, near) => {
        const ends = [wall + inward * near, wall + inward * (WALL + gap + tab)].sort((p, q) => p - q);
        return prism(wasm, profile, seam, ...ends);
      };
      tabs.push(wasm.Manifold.union([
        strip([[-root, BASE_H - 0.1], [0, BASE_H - 0.1], [0, top], [-root, top]], WALL / 2),
        strip([[-0.5, start - 0.5], [end, start + end], [end, top], [-0.5, top]], WALL + gap),
      ]));
    });

    // The tongue runs wherever the bin has floor on both sides, clear of the walls and other cuts.
    if (length < tongue) continue;
    const ramp = Number(bucket.scoop) > 0 ? Math.max(0, scoopRadius(Number(bucket.scoop), height, lip)) : 0;
    const underRamp = (y) => ramp && binOutline(cells, bucket, cell).loops.flat().some((c) => c.dx === 1 && y > c.y && y < c.y + WALL + ramp + 2);
    if (!alongX && underRamp(seam.at)) continue;
    const has = new Set(cells.map(([x, y]) => key(x, y)));
    const line = Math.round((alongX ? seam.at : -seam.at) / cell);
    const rows = cells.filter(([x, y]) => (alongX ? x === line && has.has(key(x - 1, y)) : y === line && has.has(key(x, y - 1))))
      .map(([x, y]) => (alongX ? -y - 1 : x)).sort((p, q) => p - q);
    const runs = [];
    for (const n of rows) {
      if (runs.length && runs.at(-1)[1] === n && !others.some((v) => Math.abs(v - n * cell) < 1)) runs.at(-1)[1] = n + 1;
      else runs.push([n, n + 1]);
    }
    for (const [from, to] of runs) {
      const a = from * cell + WALL + Math.max(FILLET, alongX ? ramp : 0) + 1, b = to * cell - WALL - FILLET - 1;
      if (b - a < 5) continue;
      const under = 5.1, g = gap * Math.SQRT2;
      tongues.push(prism(wasm, [[-1, under], [0, under], [tongue, under + tongue], [tongue, BASE_H], [-1, BASE_H]], seam, a, b));
      grooves.push(prism(wasm, [[-1, under - g], [0, under - g], [tongue + gap, under - g + tongue + gap],
        [tongue + gap, BASE_H + gap], [-1, BASE_H + gap]], seam, a - gap, b + gap));
    }
  }
  return { tongues, grooves, tabs };
}

/**
 * Printable pieces of a bin. An oversized bin is cut on cell lines into pieces
 * that slot together and share one open interior.
 */
export function binPieces(wasm, bucket, project) {
  const cell = project.grid.cell_mm;
  const solids = buildBin(wasm, bucket, cell);
  const { bed_x_mm: bedX, bed_y_mm: bedY } = project.printer;
  const { base_cells: base, body_mm: body } = bucket;
  const split = bucket.split?.enabled && bucket.split.strategy === "naive"
    && (body.w > bedX || body.d > bedY);
  if (!split) return solids;
  const xs = splitAxisOnBaseCells({ baseStart: base.x, baseCount: base.w, bodyStart: body.x, bodySize: body.w, bedSize: bedX, cell });
  const ys = splitAxisOnBaseCells({ baseStart: base.y, baseCount: base.d, bodyStart: body.y, bodySize: body.d, bedSize: bedY, cell });
  const { Manifold } = wasm;
  const cutsX = xs.slice(1).map(([, , x]) => x), cutsY = ys.slice(1).map(([, , y]) => -y);
  const far = 1e4;

  const cutAlong = (parts, axis, ranges, bed, others) => {
    // Room left on the bed beside each piece, less 1 mm, shared if it carries two joints.
    const room = ranges.map(([, , , size]) => bed - size - 1);
    let done = [], rest = parts;
    for (let i = 1; i < ranges.length; i++) {
      const later = room[i] >= room[i - 1];
      const k = later ? i : i - 1;
      const at = axis === "x" ? ranges[i][2] : -ranges[i][2];
      // `dir` points from the piece that carries the joint into its neighbour.
      const dir = (axis === "x" ? 1 : -1) * (later ? -1 : 1);
      const seam = { axis, at, dir, room: Math.max(0, room[k]) };
      room[k] -= Math.min(JOINT.reach, seam.room);
      const side = Manifold.cube([far, far, far]).translate(
        axis === "x" ? [dir > 0 ? at : at - far, -far / 2, -10] : [-far / 2, dir > 0 ? at : at - far, -10]);
      const { tongues, grooves, tabs } = joint(wasm, bucket, cell, seam, others);
      const earlier = [], next = [];
      for (const solid of rest) {
        let other = solid.intersect(side), carrier = solid.subtract(side);
        if (!other.isEmpty() && !carrier.isEmpty()) {
          if (tongues.length) {
            carrier = Manifold.union([carrier, Manifold.union(tongues).intersect(solid)]);
            other = other.subtract(Manifold.union(grooves));
          }
          // A tab that would meet something inside the bin, such as a scoop, is left out.
          const fits = tabs.filter((t) => !t.intersect(carrier).isEmpty() && t.intersect(other).volume() < 0.01);
          if (fits.length) carrier = Manifold.union([carrier, ...fits]);
        }
        const [first, second] = later ? [other, carrier] : [carrier, other];
        if (!first.isEmpty()) earlier.push(first);
        if (!second.isEmpty()) next.push(second);
      }
      done = [...done, ...earlier];
      rest = next;
    }
    return [...done, ...rest];
  };
  const strips = xs.length > 1 ? cutAlong(solids, "x", xs, bedX, cutsY) : solids;
  const pieces = ys.length > 1 ? cutAlong(strips, "y", ys, bedY, cutsX) : strips;
  return pieces.flatMap((p) => p.decompose());
}

/** Plain open baseplate, w by d cells, with its corner at the origin. */
export function buildBaseplate(wasm, w, d, cell) {
  const plate = loft(wasm, [rectLoop(0, 0, w * cell, d * cell)], [[0, 0], [5, 0]], 4);
  const socket = loft(wasm, [rectLoop(0, 0, cell, cell)],
    [[-0.01, 2.85], [0.36, 2.85], [1.06, 2.15], [2.86, 2.15], [5.01, 0]], 4);
  const sockets = [];
  for (let x = 0; x < w; x++) for (let y = 0; y < d; y++) sockets.push(socket.translate([x * cell, y * cell, 0]));
  return plate.subtract(wasm.Manifold.union(sockets));
}

/** Flat triangle positions, moved so the part starts at the origin on the bed. */
export function trianglePositions(solid, atOrigin = false) {
  const mesh = solid.getMesh();
  const { numProp, vertProperties: v, triVerts: t } = mesh;
  const min = atOrigin ? solid.boundingBox().min : [0, 0, 0];
  const out = new Float32Array(t.length * 3);
  for (let i = 0; i < t.length; i++) {
    for (let k = 0; k < 3; k++) out[i * 3 + k] = v[t[i] * numProp + k] - min[k];
  }
  return out;
}

export function stlBytes(positions) {
  const n = positions.length / 9;
  const buffer = new ArrayBuffer(84 + n * 50);
  const view = new DataView(buffer);
  view.setUint32(80, n, true);
  for (let i = 0, at = 84; i < n; i++, at += 50) {
    const p = positions.subarray(i * 9, i * 9 + 9);
    const ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2];
    const bx = p[6] - p[0], by = p[7] - p[1], bz = p[8] - p[2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz) || 1;
    [nx / len, ny / len, nz / len, ...p].forEach((f, j) => view.setFloat32(at + j * 4, f, true));
  }
  return new Uint8Array(buffer);
}

/**
 * Record every WASM object a loaded Manifold module creates. The returned
 * function frees them; without it each edit would leak a few megabytes.
 */
export function trackObjects(wasm) {
  const live = new Set();
  const keep = (v) => {
    if (Array.isArray(v)) v.forEach(keep);
    else if (v instanceof wasm.Manifold || v instanceof wasm.CrossSection) live.add(v);
    return v;
  };
  wasm.keep = keep;
  const wrap = (target, names) => {
    for (const name of names) {
      const original = target[name];
      target[name] = function (...args) { return keep(original.apply(this, args)); };
    }
  };
  wrap(wasm.Manifold, ["cube", "cylinder", "extrude", "union"]);
  wrap(wasm.CrossSection, ["evenOdd"]);
  wrap(wasm.Manifold.prototype, ["translate", "rotate", "subtract", "intersect", "decompose"]);
  return () => {
    for (const object of live) object.delete();
    const count = live.size;
    live.clear();
    return count;
  };
}
