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
 * Glue joint between two pieces of a split bin. The piece with more bed room
 * carries it: the inner skin of its neighbour's first 10 mm, as one sliding part.
 *
 * Seen along the slide, on each side of the bin:
 *   - a panel stands on the floor against the wall and wedges under the lip;
 *   - the floor is a thin lap, thickened by a short ramp at the cut;
 *   - fins below the lap reach down through the foot to the bed. They hold the
 *     lap up while it prints, so it needs no support, and add glue area.
 * Next to a wall the lap's underside climbs at 45 degrees, which leaves the
 * neighbour's wall standing on its own foot. Nothing leaves the bin's outline.
 *
 * In the middle of each cell the lap is left out, and a wide, tapered butterfly key is
 * pressed into the floor from inside the bin to pull the two pieces together.
 */
export const JOINT = {
  key: true, snap: false, panels: true, reach: 10, root: 4, panel: 1.6, lap: 1, ramp: 0.8, fin: 1.6, wallFoot: 4,
  wallGap: 0.05, lipGap: 0.05, slopeGap: 0.04, finGap: 0.15, lapGap: 0.2, endGap: 0.3,
};
const PITCH = 7.55; // between fins
// Butterfly key: half widths, and the depth of its pocket at distances from the
// cut. It is thin over the baseplate ridge, where the floor is 2.25 mm thick, and
// arches down into the solid feet on both sides.
const KEY = {
  waist: 7.5, tip: 13.5, wing: 12, arch: [[1, 1.7], [2.8, 3.5], [10, 5.2]],
  sink: 0.2, lift: 0.3, draft: Math.tan(Math.PI / 18),
};

/**
 * Butterfly centred on the origin: across along x, wings along y, floor surface at z = 0.
 * It narrows downward, so pushing it in draws both wings toward the middle.
 */
function butterfly(wasm, top, grow, wing, lift) {
  const slope = (KEY.tip - KEY.waist) / KEY.wing;
  const { hull, union } = wasm.Manifold;
  const slab = (dir, rows) => hull(rows.flatMap(([z, from]) => {
    const half = KEY.waist + grow + z * KEY.draft;
    return [from, wing].flatMap((s) => [[-half - s * slope, s * dir, z], [half + s * slope, s * dir, z]]);
  }));
  const arch = KEY.arch.map(([from, depth]) => [lift - depth, from + lift / 2]);
  return union([1, -1].flatMap((dir) => [
    slab(dir, [[top, -0.01], [arch[0][0], -0.01]]),
    slab(dir, arch),
  ]));
}

/** A key as printed: wide face on the bed, `marks` small holes to tell sizes apart. */
export function jointKey(wasm, grow = 0, marks = 1) {
  const top = -KEY.sink;
  // The first layers spread on the bed, so the wide face starts slightly smaller.
  const rim = wasm.Manifold.cube([99, 99, 9], true);
  const body = wasm.Manifold.union([
    butterfly(wasm, top, grow, KEY.wing, KEY.lift).subtract(rim.translate([0, 0, top - 0.2 + 4.5])),
    butterfly(wasm, top, grow - 0.15, KEY.wing - 0.15, KEY.lift),
  ]);
  const holes = Array.from({ length: marks }, (_, i) => wasm.Manifold.cylinder(9, 0.6, 0.6, 24, true).translate([(i - (marks - 1) / 2) * 3, 0, 0]));
  return body.subtract(wasm.Manifold.union(holes)).translate([0, 0, -top]).rotate([180, 0, 0]);
}


/** Solid from a cross section seen along the slide: [across, z], running from s0 to s1 past the cut. */
function bar(wasm, section, seam, s0, s1) {
  const solid = wasm.Manifold.extrude(section, s1 - s0);
  if (seam.axis === "x") return solid.rotate([90, 0, 90]).translate([seam.dir > 0 ? seam.at + s0 : seam.at - s1, 0, 0]);
  return solid.rotate([90, 0, 0]).translate([0, seam.dir > 0 ? seam.at + s1 : seam.at - s0, 0]);
}

/** Male and female solids for every stretch of floor that crosses the seam. */
function joint(wasm, bucket, cell, seam, others) {
  const J = JOINT;
  const length = Math.min(J.reach, seam.room);
  const males = [], females = [], panels = [], keys = [];
  if (length < 3) return { males, females, panels, keys };
  const lip = bucket.include_lip !== false;
  const height = Math.max(MIN_HEIGHT, Number(bucket.height_mm));
  const slopeZ = height - LIP_H - 1.2 - (LIP_DEPTH - WALL); // where the lip starts to lean in
  const alongX = seam.axis === "x";
  const { CrossSection, Manifold } = wasm;
  const poly = (pts) => {
    const area = pts.reduce((sum, [x, z], i) => sum + x * pts[(i + 1) % pts.length][1] - z * pts[(i + 1) % pts.length][0], 0);
    return CrossSection.evenOdd([area > 0 ? pts : [...pts].reverse()]);
  };
  const line = Math.round((alongX ? seam.at : -seam.at) / cell);

  for (const cells of cellGroups(bucket.cells_xy)) {
    const has = new Set(cells.map(([x, y]) => key(x, y)));
    const rows = cells.filter(([x, y]) => (alongX ? x === line && has.has(key(x - 1, y)) : y === line && has.has(key(x, y - 1))))
      .map(([x, y]) => (alongX ? -y - 1 : x)).sort((p, q) => p - q);
    const runs = [];
    for (const n of rows) {
      if (runs.length && runs.at(-1)[1] === n && !others.some((v) => Math.abs(v - n * cell) < 1)) runs.at(-1)[1] = n + 1;
      else runs.push([n, n + 1]);
    }
    // Walls that carry on far enough past the cut on both sides.
    const walls = [];
    for (const loop of binOutline(cells, bucket, cell).loops) loop.forEach((c, i) => {
      const next = loop[(i + 1) % loop.length];
      if (alongX ? !c.dx : !c.dy) return;
      const span = alongX ? [c.x, next.x] : [c.y, next.y];
      const past = Math.max(...span.map((v) => (v - seam.at) * seam.dir));
      const before = Math.max(...span.map((v) => (seam.at - v) * seam.dir));
      if (past > length + R + 1 && before > J.root + R) walls.push({ at: alongX ? c.y : c.x, inward: alongX ? c.dx : -c.dy });
    });
    for (const [from, to] of runs) {
      const wallAt = (edge, inward) => walls.find((w) => w.inward === inward && Math.abs(w.at - edge) < cell / 2 + 1);
      const ends = [[from * cell, 1], [to * cell, -1]].map(([edge, inward]) => ({ edge, inward, wall: wallAt(edge, inward) }));
      const foot = WALL + J.wallGap + J.wallFoot; // outer face of the fin beside a wall
      const finEnds = ends.map(({ edge, inward, wall }) => (wall ? wall.at + inward * foot : edge + inward * (J.reach + 4)));
      const fins = [[finEnds[0], finEnds[0] + J.fin], [finEnds[1] - J.fin, finEnds[1]]];
      for (let n = from; n < to; n++) for (const k of [-2, -1, 0, 1, 2]) {
        const mid = (n + 0.5) * cell + k * PITCH;
        if (mid - finEnds[0] > J.fin + 4 && finEnds[1] - mid > J.fin + 4) fins.push([mid - J.fin / 2, mid + J.fin / 2]);
      }
      // Everything of the neighbour above the joint line, `extra` grown for the female side.
      const islands = [];
      const wide = J.key ? 2 : 1; // fins on each side of the opening
      if ((J.key || J.snap) && length >= 8) for (let n = from; n < to; n++) {
        const mid = (n + 0.5) * cell, half = wide * PITCH - J.fin / 2;
        const flank = fins.filter(([p, q]) => Math.abs(Math.abs((p + q) / 2 - mid) - wide * PITCH) < 0.01);
        if (flank.length < 2) continue;
        for (let i = fins.length - 1; i >= 0; i--) if (Math.abs((fins[i][0] + fins[i][1]) / 2 - mid) < (wide - 1) * PITCH + 1) fins.splice(i, 1);
        islands.push([mid, half]);
        if (!J.key) continue;
        const pocket = butterfly(wasm, 0.5, 0, KEY.wing + J.endGap, 0);
        keys.push((alongX ? pocket.rotate([0, 0, 90]) : pocket).translate(alongX ? [seam.at, mid, BASE_H] : [mid, seam.at, BASE_H]));
      }
      const spared = (parts, shrink) => {
        if (!islands.length) return parts;
        const gaps = Manifold.union(islands.map(([mid, half]) => bar(wasm, poly([[mid - half + shrink, -2], [mid + half - shrink, -2], [mid + half - shrink, height + 2], [mid - half + shrink, height + 2]]), seam, -0.02, length + 1)));
        return parts.map((p) => p.subtract(gaps));
      };
      const section = (g, under, up) => {
        const at = (i, inset) => ends[i].wall.at + ends[i].inward * inset;
        const side = (i) => {
          if (!ends[i].wall) return [[finEnds[i] - ends[i].inward * g.fin, up], [finEnds[i] - ends[i].inward * g.fin, under]];
          const face = WALL + g.wall;
          const slope = (inset) => BASE_H + WALL + J.wallGap - inset - g.slope * Math.SQRT2;
          return [[at(i, face), up], [at(i, face), slope(face)], [at(i, foot - g.fin), slope(foot - g.fin)], [at(i, foot - g.fin), under], [at(i, foot + 0.5), under]];
        };
        const pts = [...side(0), ...side(1).reverse()];
        const drop = fins.map(([p, q]) => poly([[p - g.fin, -1], [q + g.fin, -1], [q + g.fin, under + 0.01], [p - g.fin, under + 0.01]]));
        return [poly(pts), ...drop];
      };
      const solidOf = (g, under, s0, s1, up) => spared(section(g, under, up).map((c) => bar(wasm, c, seam, s0, s1)), g.fin > 0 ? g.fin : 0);
      const under = BASE_H - J.lap, up = height + 1;
      const tight = { wall: J.wallGap, slope: 0, fin: 0 };
      const lead = { wall: J.wallGap + 0.25, slope: -0.25, fin: -0.2 };
      const open = { wall: 0, slope: J.slopeGap, fin: J.finGap };
      const upMale = lip ? slopeZ - 0.5 : up;
      // The last millimetre is slimmer, so the joint starts easily.
      males.push(...solidOf(tight, under, -0.01, length - 1, upMale), ...solidOf(lead, under, length - 1.01, length, upMale));
      females.push(...solidOf(open, under - J.lapGap, -0.01, length + J.endGap, lip ? slopeZ : up));
      // The first layers spread on the bed: widen the slots there.
      for (const [p, q] of fins) females.push(bar(wasm, poly([[p - 0.4, -1], [q + 0.4, -1], [q + 0.4, 0.4], [q + J.finGap, 0.65], [p - J.finGap, 0.65], [p - 0.4, 0.4]]), seam, -0.01, length + J.endGap));
      // Short ramp under the lap at the cut, in steps of one layer.
      const [a, b] = [finEnds[0], finEnds[1]];
      for (let z = 0; z < J.ramp - EPS; z += 0.2) {
        const s = J.ramp - z;
        const slab = (drop, lo, hi, len) => bar(wasm, poly([[lo, under - drop - z - 0.2], [hi, under - drop - z - 0.2], [hi, under - drop - z + 0.01], [lo, under - drop - z + 0.01]]), seam, -0.01, len);
        males.push(...spared([slab(0, a, b, s)], 0));
        females.push(...spared([slab(J.lapGap, a - J.finGap, b + J.finGap, s + J.finGap)], J.finGap));
      }
      for (const { wall, inward } of ends) {
        if (!J.panels || !wall || slopeZ - BASE_H < 4) continue;
        const panel = (near, slim) => {
          const far = WALL + J.wallGap + J.panel - slim;
          const top = (inset) => (lip ? slopeZ + inset - WALL - (J.lipGap + slim) * Math.SQRT2 : height - slim);
          return poly([[near, BASE_H], [far, BASE_H], [far, top(far)], [near, top(near)]].map(([x, z]) => [wall.at + inward * x, z]));
        };
        const past = Manifold.union([bar(wasm, panel(WALL + J.wallGap, 0), seam, -0.01, length - 1), bar(wasm, panel(WALL + J.wallGap + 0.25, 0.25), seam, length - 1.01, length)]);
        panels.push(Manifold.union([bar(wasm, panel(WALL / 2, 0), seam, -J.root, 0), past]));
      }
    }
  }
  return { males, females, panels, keys };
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
      const { males, females, panels, keys } = joint(wasm, bucket, cell, seam, others);
      const earlier = [], next = [];
      for (const solid of rest) {
        let other = solid.intersect(side), carrier = solid.subtract(side);
        if (!other.isEmpty() && !carrier.isEmpty()) {
          if (males.length) {
            carrier = Manifold.union([carrier, Manifold.union(males).intersect(other)]);
            other = other.subtract(Manifold.union(females));
            if (keys.length) {
              carrier = carrier.subtract(Manifold.union(keys));
              other = other.subtract(Manifold.union(keys));
            }
          }
          const own = panels.filter((p) => !p.intersect(carrier).isEmpty() && p.intersect(other).volume() < 0.01);
          if (own.length) carrier = Manifold.union([carrier, ...own]);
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
  wrap(wasm.Manifold, ["cube", "cylinder", "extrude", "union", "hull"]);
  wrap(wasm.CrossSection, ["evenOdd"]);
  wrap(wasm.Manifold.prototype, ["translate", "rotate", "subtract", "intersect", "decompose"]);
  return () => {
    for (const object of live) object.delete();
    const count = live.size;
    live.clear();
    return count;
  };
}
