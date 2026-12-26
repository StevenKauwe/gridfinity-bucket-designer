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

function feet(wasm, cells, outline, bucket, cell, nearCut) {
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
      // A join needs the space of the holes right beside a cut.
      if (nearCut) holes = holes.filter(([sx, sy]) => !nearCut((x + 0.5) * cell + sx * at, -(y + 0.5) * cell + sy * at));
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

function buildGroup(wasm, cells, bucket, cell, nearCut) {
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
  return wasm.Manifold.union([shell, ...feet(wasm, cells, outline, bucket, cell, nearCut), ...extras]);
}

/** Solids for one bin, in drawer millimetres with y pointing to the back of the drawer. */
export function buildBin(wasm, bucket, cell, nearCut) {
  return cellGroups(bucket.cells_xy).map((group) => buildGroup(wasm, group, bucket, cell, nearCut));
}

/**
 * Joins between the pieces of a split bin. The piece with more bed room carries
 * the join and slides straight into its neighbour. All of them share one floor:
 * a thin lap with a short ramp at the cut, held up while it prints by fingers that
 * reach down through the foot to the bed. Beside a wall the lap's underside climbs
 * at 45 degrees, which leaves the neighbour's wall standing on its own foot.
 *
 * The walls are thicker beside the cut, on the inside only, and taper back.
 *
 *   panels  stand on the floor against the wall and wedge under the lip
 *   keys    a tapered butterfly per cell, pressed into the floor, pulls the cut shut
 *   arms    two springs per cell snap behind the neighbour's floor
 *   posts   on the neighbour's walls, for the panel tips to snap behind
 *   clips   a thin tapered plate per wall, slid down over a rail on both pieces
 *
 * Nothing leaves the bin's outline, and nothing needs support.
 */
export const JOINS = {
  plain: null,
  butterfly: { panels: true, keys: true },
  click: { panels: true, arms: true, posts: true },
  clips: { arms: true, clips: true },
};
export const DEFAULT_JOIN = "click";
export const joinOf = (bucket) => (Object.hasOwn(JOINS, bucket.split?.join ?? "") ? bucket.split.join : DEFAULT_JOIN);

export const JOIN = {
  reach: 10, root: 4, wall: 1.75, thick: 13, taper: 4, panel: 1.75, lap: 1, ramp: 0.8, fin: 1.6, wallFoot: 4,
  wallGap: 0.05, lipGap: 0.05, slopeGap: 0.04, finGap: 0.15, lapGap: 0.2, endGap: 0.3,
};
const PITCH = 7.55; // between fingers
const T = JOIN.wall;
const LEAN = Math.tan(Math.PI / 18);
// Butterfly key: half widths, and the depth of its pocket at distances from the
// cut. It is thin over the baseplate ridge, where the floor is 2.25 mm thick, and
// arches down into the solid feet on both sides.
const KEY = { waist: 6.5, tip: 12.5, wing: 12, arch: [[1, 1.7], [2.8, 3.5], [10, 5.2]], sink: 0.2, lift: 0.3, grow: -0.05 };
// Wall clip: an upside-down U. `stem` is half the width of the rail it squeezes.
const CLIP = { thick: 0.8, room: 0.95, head: 0.85, over: 1.2, stem: 2.2, rail: 7, bridge: 5, leg: 6, taper: Math.tan(Math.PI / 45), gap: 0.03 };
const CLIP_TRAVEL = 2 * CLIP.rail + CLIP.bridge + 0.7;

const polygon = (wasm, pts) => {
  const area = pts.reduce((sum, [x, y], i) => sum + x * pts[(i + 1) % pts.length][1] - y * pts[(i + 1) % pts.length][0], 0);
  return wasm.CrossSection.evenOdd([area > 0 ? pts : [...pts].reverse()]);
};

/**
 * Butterfly centred on the origin: across along x, wings along y, floor surface at z = 0.
 * It narrows downward, so pushing it in draws both wings toward the middle.
 */
function butterfly(wasm, top, grow, wing, lift) {
  const slope = (KEY.tip - KEY.waist) / KEY.wing;
  const { hull, union } = wasm.Manifold;
  const slab = (dir, rows) => hull(rows.flatMap(([z, from]) => {
    const half = KEY.waist + grow + z * LEAN;
    return [from, wing].flatMap((s) => [[-half - s * slope, s * dir, z], [half + s * slope, s * dir, z]]);
  }));
  const arch = KEY.arch.map(([from, depth]) => [lift - depth, from + lift / 2]);
  return union([1, -1].flatMap((dir) => [slab(dir, [[top, -0.01], [arch[0][0], -0.01]]), slab(dir, arch)]));
}

/** A key as printed: wide face on the bed, `marks` small holes to tell sizes apart. */
export function joinKey(wasm, grow = KEY.grow, marks = 0) {
  const top = -KEY.sink;
  // The first layers spread on the bed, so the wide face starts slightly smaller.
  const rim = wasm.Manifold.cube([99, 99, 9], true);
  let body = wasm.Manifold.union([
    butterfly(wasm, top, grow, KEY.wing, KEY.lift).subtract(rim.translate([0, 0, top - 0.2 + 4.5])),
    butterfly(wasm, top, grow - 0.15, KEY.wing - 0.15, KEY.lift),
  ]);
  if (marks) {
    body = body.subtract(wasm.Manifold.union(Array.from({ length: marks }, (_, i) => (
      wasm.Manifold.cylinder(9, 0.6, 0.6, 24, true).translate([(i - (marks - 1) / 2) * 3, 0, 0])))));
  }
  return body.translate([0, 0, -top]).rotate([180, 0, 0]);
}

/** A wall clip as printed: flat, `rail` side toward -y. Along the wall is x. */
export function wallClip(wasm, grow = 0) {
  const { rail, bridge, leg, taper, gap, stem, thick } = CLIP;
  const top = stem + gap + grow, low = top + rail * taper, wide = low + leg;
  return wasm.Manifold.extrude(polygon(wasm, [
    [-wide, 0], [-low, 0], [-top, rail], [top, rail], [low, 0], [wide, 0], [wide, rail + bridge - 2], [wide - 2, rail + bridge], [2 - wide, rail + bridge], [-wide, rail + bridge - 2],
  ]), thick);
}

/** Everything one cut adds to and takes from the two pieces, plus the loose parts it needs. */
function join(wasm, bucket, cell, seam, others, style, whole) {
  const J = JOIN;
  const { Manifold } = wasm;
  const out = { males: [], females: [], panels: [], carve: [], arms: [], own: [], thickOwn: [], thickNext: [], posts: [], clipPosts: [], keys: [], clips: [], regions: [] };
  const length = Math.min(J.reach, seam.room);
  // Without room on the bed for the full overlap there is no join, only a cut.
  if (!style || length < J.reach - 0.01) return out;
  const lip = bucket.include_lip !== false;
  const height = Math.max(MIN_HEIGHT, Number(bucket.height_mm));
  const slopeZ = lipStart(height, lip);
  const alongX = seam.axis === "x";
  const ramp = Number(bucket.scoop) > 0 ? Math.max(0, scoopRadius(Number(bucket.scoop), height, lip)) : 0;
  const line = Math.round((alongX ? seam.at : -seam.at) / cell);

  // `a` runs across the cut line, `s` from the cut into the neighbour.
  const at = (a, s) => (alongX ? [seam.at + seam.dir * s, a] : [a, seam.at + seam.dir * s]);
  const plan = (pts, z0, z1) => Manifold.extrude(polygon(wasm, pts.map(([a, s]) => at(a, s))), z1 - z0).translate([0, 0, z0]);
  const hull = (pts) => Manifold.hull(pts.map(([a, s, z]) => [...at(a, s), z]));
  // Solid from a section seen along the slide: [a, z], from s0 to s1.
  const bar = (pts, s0, s1) => {
    const solid = Manifold.extrude(polygon(wasm, pts), s1 - s0);
    if (alongX) return solid.rotate([90, 0, 90]).translate([seam.dir > 0 ? seam.at + s0 : seam.at - s1, 0, 0]);
    return solid.rotate([90, 0, 0]).translate([0, seam.dir > 0 ? seam.at + s1 : seam.at - s0, 0]);
  };
  const clear = (solid) => whole.every((w) => solid.intersect(w).volume() < 0.01);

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
      if (past > length + R + 1 && before > J.root + R) {
        walls.push({ at: alongX ? c.y : c.x, inward: alongX ? c.dx : -c.dy, low: c.dx === 1 ? BASE_H + ramp : BASE_H });
      }
    });
    for (const [from, to] of runs) {
      const ends = [[from * cell, 1], [to * cell, -1]].map(([edge, inward]) => (
        { edge, inward, wall: walls.find((w) => w.inward === inward && Math.abs(w.at - edge) < cell / 2 + 1) }));
      const foot = T + J.wallGap + J.wallFoot; // outer face of the finger beside a wall
      // At a crossing cut the join stays clear of the other one.
      const finEnds = ends.map(({ edge, inward, wall }) => (wall ? wall.at + inward * foot : edge + inward * (cell / 2 - PITCH - J.fin / 2)));
      if (finEnds[1] - finEnds[0] < 2 * J.fin) continue;
      const fins = [[finEnds[0], finEnds[0] + J.fin], [finEnds[1] - J.fin, finEnds[1]]];
      for (let n = from; n < to; n++) for (const k of [-2, -1, 0, 1, 2]) {
        const mid = (n + 0.5) * cell + k * PITCH;
        if (mid - finEnds[0] > J.fin + 4 && finEnds[1] - mid > J.fin + 4) fins.push([mid - J.fin / 2, mid + J.fin / 2]);
      }
      // Middle of a cell, where the lap makes way for a key or a pair of spring arms.
      const wide = style.keys ? 2 : 1, islands = [];
      if (style.keys || style.arms) for (let n = from; n < to; n++) {
        const mid = (n + 0.5) * cell;
        const flank = fins.filter(([p, q]) => Math.abs(Math.abs((p + q) / 2 - mid) - wide * PITCH) < 1);
        const half = Math.min(...flank.map(([p, q]) => Math.abs((p + q) / 2 - mid))) - J.fin / 2;
        const reach = style.keys ? KEY.wing + 1 : J.reach;
        if (flank.length < 2 || !clear(plan([[mid - half, -reach], [mid + half, -reach], [mid + half, reach], [mid - half, reach]], BASE_H + 0.05, height))) continue;
        for (let i = fins.length - 1; i >= 0; i--) if (Math.abs((fins[i][0] + fins[i][1]) / 2 - mid) < (wide - 1) * PITCH + 1) fins.splice(i, 1);
        islands.push([mid, half]);
        if (style.keys) {
          const pocket = butterfly(wasm, 0.5, 0, KEY.wing + J.endGap, 0);
          const turn = (solid) => (alongX ? solid.rotate([0, 0, 90]) : solid).translate([...at(mid, 0), BASE_H]);
          out.carve.push(turn(pocket));
          out.keys.push(turn(joinKey(wasm).rotate([180, 0, 0]).translate([0, 0, -KEY.sink])));
          continue;
        }
        for (const m of [1, -1]) {
          const flat = (pts, z0, z1) => plan(pts.map(([a, s]) => [mid + m * a, s]), z0, z1);
          const arm = (d) => [[2.2 + d, -3.5], [3.8 - d, -3.5], [3.8 - d, 7.5 + d], [4.4 - d, 7.5 + d], [4.4 - d, 8.3], [3.6 - d, 10 - d], [2.2 + d, 10 - d]];
          out.own.push(flat([[1.4, -3], [4.2, -3], [4.2, 0.01], [1.4, 0.01]], -1, BASE_H + 1));
          out.arms.push(flat(arm(0), 0.4, BASE_H), flat(arm(0.2), -1, 0.41));
          out.females.push(flat([[1.5, -0.01], [3.95, -0.01], [3.95, 7.4], [4.55, 7.4], [4.55, 10.3], [1.5, 10.3]], -1, BASE_H + 1));
        }
      }
      const spared = (parts, shrink) => {
        if (!islands.length) return parts;
        const gaps = Manifold.union(islands.map(([mid, half]) => plan(
          [[mid - half + shrink, -0.02], [mid + half - shrink, -0.02], [mid + half - shrink, length + 1], [mid - half + shrink, length + 1]], -2, height + 2)));
        return parts.map((p) => p.subtract(gaps));
      };
      // Everything of the neighbour above the join line, grown by the gaps for the female side.
      const lap = (g, under, up, s0, s1) => {
        const side = (i) => {
          const { wall, inward } = ends[i];
          if (!wall) return [[finEnds[i] - inward * g.fin, up], [finEnds[i] - inward * g.fin, under]];
          const face = T + g.wall;
          const slope = (inset) => BASE_H + T + J.wallGap - inset - g.slope * Math.SQRT2;
          return [[face, up], [face, slope(face)], [foot - g.fin, slope(foot - g.fin)], [foot - g.fin, under], [foot + 0.5, under]]
            .map(([inset, z]) => [wall.at + inward * inset, z]);
        };
        return spared([
          bar([...side(0), ...side(1).reverse()], s0, s1),
          ...fins.map(([p, q]) => bar([[p - g.fin, -1], [q + g.fin, -1], [q + g.fin, under + 0.01], [p - g.fin, under + 0.01]], s0, s1)),
        ], Math.max(0, g.fin));
      };
      const under = BASE_H - J.lap, up = lip ? slopeZ - 0.5 : height + 1;
      // The last millimetre is slimmer, so the join starts easily.
      out.males.push(...lap({ wall: J.wallGap, slope: 0, fin: 0 }, under, up, -0.01, length - 1),
        ...lap({ wall: J.wallGap + 0.25, slope: -0.25, fin: -0.2 }, under, up, length - 1.01, length));
      out.females.push(...lap({ wall: 0, slope: J.slopeGap, fin: J.finGap }, under - J.lapGap, lip ? slopeZ : height + 1, -0.01, length + J.endGap));
      // The first layers spread on the bed: widen the slots there.
      for (const [p, q] of fins) out.females.push(bar([[p - 0.4, -1], [q + 0.4, -1], [q + 0.4, 0.4], [q + J.finGap, 0.65], [p - J.finGap, 0.65], [p - 0.4, 0.4]], -0.01, length + J.endGap));
      // Short ramp under the lap at the cut, in steps of one layer.
      const slab = (a, b, top, len) => bar([[a, top - 0.2], [b, top - 0.2], [b, top + 0.01], [a, top + 0.01]], -0.01, len);
      for (let z = 0; z < J.ramp - EPS; z += 0.2) {
        out.males.push(...spared([slab(finEnds[0], finEnds[1], under - z, J.ramp - z)], 0));
        out.females.push(...spared([slab(finEnds[0] - J.finGap, finEnds[1] + J.finGap, under - J.lapGap - z, J.ramp - z + J.finGap)], J.finGap));
      }
      // Floor, feet and side walls around the cut, where the project file asks for solid infill.
      const edges = ends.map(({ edge, inward, wall }) => (wall ? wall.at - inward * 0.5 : edge + inward * 0.5));
      const slabOf = (p, q, z1) => plan([[p, -REGION], [q, -REGION], [q, REGION], [p, REGION]], 0, z1);
      out.regions.push(Manifold.union([slabOf(edges[0], edges[1], BASE_H),
        ...ends.filter(({ wall }) => wall).map(({ wall, inward }) => slabOf(wall.at - inward * 0.5, wall.at + inward * 4, height))]));

      for (const { wall, inward } of ends) {
        if (!wall) continue;
        const inset = (i) => wall.at + inward * i;
        const under = lip ? slopeZ + LIP_DEPTH - WALL - J.lipGap : height; // nothing goes higher inside the lip
        const root = style.panels ? T + J.wallGap + J.panel : T;
        const pad = (pts) => plan([[WALL / 2, 0], ...pts, [WALL, pts.at(-1)[1]], [WALL / 2, pts.at(-1)[1]]].map(([i, s]) => [inset(i), s]), BASE_H, under);
        const end = J.thick + J.taper;
        out.thickOwn.push(pad([[root, 0], [root, -J.root], [T, -J.root - 2 * (root - T)], [T, -J.thick], [WALL, -end]]));
        out.thickNext.push(pad([[T, 0], [T, J.thick], [WALL, end]]));
        if (style.panels && slopeZ - BASE_H >= 4) {
          const panel = (near, slim, s0, s1) => {
            const far = T + J.wallGap + J.panel - slim;
            const top = (i) => (lip ? Math.min(under, slopeZ + i - WALL - J.lipGap * Math.SQRT2) - slim : height - slim);
            const mid = Math.min(far, LIP_DEPTH);
            return bar([[near, BASE_H], [far, BASE_H], [far, top(far)], [mid, top(mid)], [near, top(near)]].map(([i, z]) => [inset(i), z]), s0, s1);
          };
          let ahead = Manifold.union([panel(T + J.wallGap, 0, -0.01, length - 1), panel(T + J.wallGap + 0.25, 0.25, length - 1.01, length)]);
          const z0 = Math.max(BASE_H + 10, wall.low + 2), z1 = lip ? slopeZ : height - 1;
          if (style.posts && z1 - z0 >= 4) {
            // The far face leans back, so a pull draws the panel tip toward the wall.
            const deep = 0.5, back = (i, s) => s + (i - T - deep) * LEAN;
            const row = (d, s) => [[T - 0.35, z0 - 0.35], [T, z0], [T + d, z0 + d], [T + d, z1], [T - 0.35, z1]].map(([i, z]) => [inset(i), s(i), z]);
            out.posts.push(hull([...row(0.05, () => 5.7), ...row(deep, () => 6.9), ...row(deep, (i) => back(i, 7.9))]));
            const hole = [[T - 0.45, z0 - 0.5], [T + 0.05, z0 - 0.5], [T + 0.65, z0 + 0.1], [T + 0.65, height + 1], [T - 0.45, height + 1]];
            ahead = ahead.subtract(hull(hole.flatMap(([i, z]) => [[inset(i), 5.5, z], [inset(i), back(i, 8), z]])))
              .subtract(hull([[8.8, 0], [10.1, 0.45]].flatMap(([s, d]) => [[T - 0.65, z0 - 0.5], [T + 0.05 + d, z0 - 0.5], [T + 0.05 + d, height + 1], [T - 0.65, height + 1]].map(([i, z]) => [inset(i), s, z]))));
          }
          out.panels.push(ahead);
        }
        const z0 = slopeZ - CLIP_TRAVEL;
        if (style.clips && z0 >= Math.max(BASE_H + FILLET, wall.low) + 0.2) {
          const { room, head, over, stem, rail, taper, thick } = CLIP;
          const side = (z) => stem + (z0 + rail - z) * taper;
          const full = T + room + head;
          // Rail with a head on each side of the cut. Its underside climbs at 45 degrees.
          const block = (i0, i1, extra) => hull([[z0, i0, i0], [z0, i1, i1], [z0 + rail, i0, i0], [z0 + rail, i1, i1]]
            .flatMap(([z, i]) => [-1, 1].map((d) => [inset(i), d * (side(z) + extra), z])));
          const cut = hull([[T, z0], [full + 0.1, z0 + full + 0.1 - T], [full + 0.1, z0 - 1], [T, z0 - 1]].flatMap(([i, z]) => [[inset(i), -9, z], [inset(i), 9, z]]));
          const post = Manifold.union([block(T - 0.35, full, 0), block(T + room, full, over)]).subtract(cut);
          out.clipPosts.push(post);
          const seat = wallClip(wasm).rotate([90, 0, 0]); // along x, up z, thickness toward -y
          const placed = alongX
            ? (inward > 0 ? seat.translate([0, thick, 0]) : seat)
            : seat.rotate([0, 0, 90]).translate([inward > 0 ? 0 : -thick, 0, 0]);
          const spot = at(inset(T + (room - thick) / 2), 0);
          out.clips.push(placed.translate([spot[0], spot[1], z0 + 0.02]));
        }
      }
    }
  }
  return out;
}
const REGION = 13; // reach of the stronger zone on both sides of a cut

function splitRanges(bucket, project) {
  const cell = project.grid.cell_mm;
  const { bed_x_mm: bedX, bed_y_mm: bedY } = project.printer;
  const { base_cells: base, body_mm: body } = bucket;
  if (!bucket.split?.enabled || bucket.split.strategy !== "naive" || (body.w <= bedX && body.d <= bedY)) return null;
  return {
    xs: splitAxisOnBaseCells({ baseStart: base.x, baseCount: base.w, bodyStart: body.x, bodySize: body.w, bedSize: bedX, cell }),
    ys: splitAxisOnBaseCells({ baseStart: base.y, baseCount: base.d, bodyStart: body.y, bodySize: body.d, bedSize: bedY, cell }),
  };
}

/** Which piece carries the join at each cut, and how much bed room it has left for it. */
function planSeams(spans, bed) {
  // Room left on the bed beside each piece, less 1 mm, shared if it carries two joins.
  const room = spans.map(([, , , size]) => bed - size - 1);
  return spans.slice(1).map((_, i) => {
    const later = room[i + 1] >= room[i], k = later ? i + 1 : i;
    const seam = { later, room: Math.max(0, room[k]) };
    room[k] -= Math.min(JOIN.reach, seam.room);
    return seam;
  });
}

const lipStart = (height, lip) => (lip ? height - LIP_H - 1.2 - (LIP_DEPTH - WALL) : height); // where the lip starts to lean in

/** Why a split bin cannot get all of the join it asks for: "room", "low" or null. */
export function joinLimit(bucket, project) {
  const ranges = splitRanges(bucket, project), style = JOINS[joinOf(bucket)];
  if (!ranges || !style) return null;
  const { bed_x_mm: bedX, bed_y_mm: bedY } = project.printer;
  if ([...planSeams(ranges.xs, bedX), ...planSeams(ranges.ys, bedY)].some((s) => s.room < JOIN.reach - 0.01)) return "room";
  const height = Math.max(MIN_HEIGHT, Number(bucket.height_mm));
  return style.clips && lipStart(height, bucket.include_lip !== false) - CLIP_TRAVEL < BASE_H + FILLET + 0.2 ? "low" : null;
}

/**
 * Printable parts of a bin, all at their place in the drawer. An oversized bin is
 * cut on cell lines into pieces that share one open interior.
 *   pieces   solids to print as they stand
 *   keys     butterfly keys, seated; print `joinKey` instead
 *   clips    wall clips, seated; print `wallClip` instead
 *   regions  zones around the joins to print solid
 */
export function binParts(wasm, bucket, project) {
  const cell = project.grid.cell_mm;
  const ranges = splitRanges(bucket, project);
  if (!ranges) return { pieces: buildBin(wasm, bucket, cell), keys: [], clips: [], regions: [] };
  const { xs, ys } = ranges, { Manifold } = wasm;
  const { bed_x_mm: bedX, bed_y_mm: bedY } = project.printer;
  const cutsX = xs.slice(1).map(([, , x]) => x), cutsY = ys.slice(1).map(([, , y]) => -y);
  const style = JOINS[joinOf(bucket)];
  const solids = buildBin(wasm, bucket, cell, style && ((x, y) => cutsX.some((v) => Math.abs(v - x) < cell / 3) || cutsY.some((v) => Math.abs(v - y) < cell / 3)));
  const far = 1e4, keys = [], clips = [], regions = [];

  const cutAlong = (parts, axis, spans, bed, others) => {
    const seams = planSeams(spans, bed);
    let done = [], rest = parts;
    for (let i = 1; i < spans.length; i++) {
      const { later, room } = seams[i - 1];
      const at = axis === "x" ? spans[i][2] : -spans[i][2];
      // `dir` points from the piece that carries the join into its neighbour.
      const dir = (axis === "x" ? 1 : -1) * (later ? -1 : 1);
      const seam = { axis, at, dir, room };
      const side = Manifold.cube([far, far, far]).translate(
        axis === "x" ? [dir > 0 ? at : at - far, -far / 2, -10] : [-far / 2, dir > 0 ? at : at - far, -10]);
      const j = join(wasm, bucket, cell, seam, others, style, solids);
      keys.push(...j.keys);
      clips.push(...j.clips);
      regions.push(...j.regions);
      const add = (solid, more) => (more.length ? Manifold.union([solid, ...more]) : solid);
      const cut = (solid, less) => (less.length ? solid.subtract(Manifold.union(less)) : solid);
      const touching = (solid, list = []) => list.filter((p) => !p.intersect(solid).isEmpty());
      const earlier = [], next = [];
      for (const solid of rest) {
        let other = solid.intersect(side), carrier = solid.subtract(side);
        if (!other.isEmpty() && !carrier.isEmpty() && j.males.length) {
          const base = add(carrier, touching(carrier, j.thickOwn));
          other = add(other, touching(other, j.thickNext));
          carrier = cut(base, j.own);
          carrier = add(carrier, [Manifold.union(j.males).intersect(other), ...j.arms.map((a) => a.intersect(solid))]);
          other = cut(other, [...j.females, ...j.carve]);
          carrier = add(cut(carrier, j.carve), j.panels.filter((p) => p.intersect(base).volume() > 0.01 || !p.intersect(carrier).isEmpty()));
          other = add(other, touching(other, j.posts));
          for (const post of touching(base, j.clipPosts)) {
            other = Manifold.union([other, post.intersect(side)]);
            carrier = Manifold.union([carrier, post.subtract(side)]);
          }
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
  return { pieces: pieces.flatMap((p) => p.decompose()), keys, clips, regions };
}

export const binPieces = (wasm, bucket, project) => binParts(wasm, bucket, project).pieces;

const flatMesh = (solid) => {
  const { numProp, vertProperties, triVerts } = solid.getMesh();
  const vertices = new Float32Array((vertProperties.length / numProp) * 3);
  for (let i = 0, k = 0; i < vertProperties.length; i += numProp) for (let j = 0; j < 3; j++) vertices[k++] = vertProperties[i + j];
  return { vertices, triangles: triVerts };
};

// Loose parts get more wall loops. The zones get solid infill instead: Bambu Studio
// prints a zone with its own number of loops as a separate body, which would cut
// every wall and foot in two at the zone's edge. Infill leaves the loops whole.
export const JOIN_LOOPS = 4;
const ZONE = { sparse_infill_density: "100%", sparse_infill_pattern: "zig-zag" };

/** Objects for a Bambu Studio project: every piece with its join zones, and the loose parts. */
export function projectObjects(wasm, name, { pieces, keys, clips, regions }) {
  const centred = (solid) => {
    const { min, max } = solid.boundingBox();
    return { move: [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]], size: [max[0] - min[0], max[1] - min[1]] };
  };
  const out = pieces.map((piece, i) => {
    const { move, size } = centred(piece);
    const zones = regions.map((r) => r.intersect(wasm.Manifold.cube([size[0] + 2, size[1] + 2, 1e3], true).translate([-move[0], -move[1], 0])))
      .filter((r) => !r.isEmpty() && !r.intersect(piece).isEmpty())
      .map((r) => ({ mesh: flatMesh(r.translate(move)), settings: ZONE }));
    return { name: pieces.length > 1 ? `${name} part ${i + 1}` : name, size, mesh: flatMesh(piece.translate(move)), zones };
  });
  const loose = (label, solid, count) => {
    const { move, size } = centred(solid);
    if (count) out.push({ name: `${name} ${label}`, size, mesh: flatMesh(solid.translate(move)), count, settings: { wall_loops: JOIN_LOOPS } });
  };
  if (keys.length) loose("key", joinKey(wasm), keys.length);
  if (clips.length) loose("clip", wallClip(wasm), clips.length);
  return out;
}

/** The same for one baseplate piece. */
export function plateObject(wasm, w, d, cell) {
  const plate = buildBaseplate(wasm, w, d, cell).translate([(-w * cell) / 2, (-d * cell) / 2, 0]);
  return { name: `Baseplate ${w} by ${d}`, size: [w * cell, d * cell], mesh: flatMesh(plate) };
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
