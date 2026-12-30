// Gridfinity geometry, built directly instead of through OpenSCAD.
//
// Every horizontal slice of a bin's walls, lip, cavity and feet is the same
// outline inset by some distance. `loft` turns an outline plus a list of
// [z, inset] pairs into a closed solid, for rectangles and for any other set of
// joined cells. Manifold only joins the feet and cuts holes, scoops and splits.
//
// Dimensions follow kennetek/gridfinity-rebuilt-openscad (MIT) and the spec at
// https://gridfinity.xyz/specification/.

import { splitAxisOnBaseCells } from "./split.js";
import { singleToothWallKey, singleToothWallReceiver } from "./approved-wall-key.js";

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

function feet(wasm, cells, outline, bucket, cell, ledge, nearCut) {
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
  // A vertical crop leaves a square edge which cannot enter another bin's lip.
  // Crop every exposed outline at the same heights/insets as a complete foot,
  // meeting the shell's existing lower ledge at FOOT_H.
  const setback = Math.max(0.01, ledge);
  const body = loft(wasm, outline.loops, footProfile(FOOT_H + 1).map(([z, d]) => [z, d + setback]));
  const clipped = wasm.Manifold.union(all).intersect(body);
  // A very narrow leftover strip may have no footprint once both slopes are
  // applied. Keep the full upper shell, not a foot that starts in mid-air.
  return clipped.decompose().filter((foot) => {
    if (foot.boundingBox().min[2] > EPS) return false;
    const contact = foot.slice(EPS);
    const seated = contact.area() > EPS;
    contact.delete();
    return seated;
  });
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
  return wasm.Manifold.union([shell, ...feet(wasm, cells, outline, bucket, cell, ledge, nearCut), ...extras]);
}

/** Solids for one bin, in drawer millimetres with y pointing to the back of the drawer. */
export function buildBin(wasm, bucket, cell, nearCut) {
  return cellGroups(bucket.cells_xy).map((group) => buildGroup(wasm, group, bucket, cell, nearCut));
}

/**
 * The join between the pieces of a split bin.
 *
 * The cut runs through the middle of a cell, where the bin is solid from the bed to
 * the floor. On a cell line the baseplate ridge leaves only a thin floor, and
 * anything that reaches across it starts on the bed as a loose island.
 *
 *   rods       grow out of one piece's foot and slide straight into the next. Their sides
 *              bulge halfway up, a dovetail to both sides, so the pieces cannot be levered
 *              apart. They narrow a little toward the tip and hold by friction.
 *   floor key  a tapered butterfly in each cell, pressed in to pull the cut shut
 *   wall key   slides down each wall from the top, over a dovetail rail that is half on
 *              either piece, and carries the lip across the cut
 *
 * The physically tested 12C wall key has a snap shoulder. Its broad exterior
 * face prints down, with automatic supports at the far (lip) end only.
 *
 * FIT is the clearance on each side in mm, set from test prints: at the root of a rod,
 * beside the rail at the foot of a wall key, and at the floor key
 * (nominal line contact at its recessed seating depth).
 */
// Keep the short slide fallback at its existing fit. The 12C snap alone uses
// the selected four-dot coupon clearance.
export const FIT = { rod: 0.04, rail: 0.06, snapRail: 0.12, floor: 0 };
const JOIN = { reach: 8, endGap: 0.15, thick: 10, taper: 4, bed: 0.35 };
// Hex B coupon: wider ridge and matching steep socket. Two bearing bands
// keep the 0.04 mm per-side fit; the central relief is intentional.
const ROD = { waist: 2.2, bulge: 4.2, apart: 12.6 };
const hexRows = (reach, fit) => [
  [-1, .065], [0, .065], [.65, .04], [1.8, .04], [2.65, .085], [4.75, .085], [5.60, .04], [7.1, .04], [8, .40],
].map(([s, less]) => [s < 0 ? s : s * reach / 8, less + fit - FIT.rod]);
const BUTTERFLY = { waist: 2.8, tip: 5.8, wing: 7.5, deep: 4.2, room: 0.5, sink: 0.2, slope: Math.tan(Math.PI / 30) };
// The rail stands `deep` on a wall that is `wall` thick beside it. Seen from above it grows
// from `root` to `root + flare` half width at its face, and by `slope` for each mm down.
// The key leaves `gap` over its face, where the back of the key prints as a bridge. Its long
// sides are blunt for `edge` at the wall, then ramp in at 45 degrees so nothing catches.
const RAIL = { wall: 1.25, deep: 1.2, root: 3, flare: 1, slope: 0.02, gap: 0.25, back: 0.8, side: 2.9, edge: 0.4, off: 0.1, cover: 0.3, shortest: 5 };

const polygon = (wasm, pts) => {
  const area = pts.reduce((sum, [x, y], i) => sum + x * pts[(i + 1) % pts.length][1] - y * pts[(i + 1) % pts.length][0], 0);
  return wasm.CrossSection.evenOdd([area > 0 ? pts : [...pts].reverse()]);
};

// Where the rail ends under the lip, or under the rim of a bin without one.
const railTop = (height, lip) => (lip ? lipStart(height, lip) : height - 1);
const railHalf = (height, lip) => RAIL.root + RAIL.flare + RAIL.slope * (railTop(height, lip) - BASE_H) + 0.3 + RAIL.side;

// A wall key from above, as [across the cut, away from the wall].
const rampOutline = (out, thick, edge = RAIL.edge) => [[-out, 0], [out, 0], [out, edge], [out - thick + edge, thick], [thick - edge - out, thick], [-out, edge]];

/**
 * Key for a whole wall in installed coordinates: the side toward the wall is z=0, across the cut in
 * x, up the wall in y. It slides down over the rail from above and stands on the floor.
 * Its top carries the lip across the gap that the bin's own lip leaves for it.
 */
// The tested latch needs a full lower web and the standard-width pin spacing.
// Low or nonstandard-width walls retain the matching sliding key instead.
const snapWallEligible = (height, lip, cell) => railTop(height, lip) - BASE_H >= 11 && cell >= 42;
function wallKeyPanel(wasm, { height, lip }, fit, marks, snap) {
  const { Manifold } = wasm, { root, flare, slope, gap, back, off, cover } = RAIL;
  const top = railTop(height, lip) - BASE_H, start = height - LIP_H - BASE_H, out = railHalf(height, lip), low = 0.05;
  const face = RAIL.deep + gap - off, thick = face + (snap ? 1.45 : back), seat = RAIL.wall + off; // heights over the bed
  // Outlines from the side as [height over the bed, up the wall], a hair inside the bin's lip.
  const lipIn = LIP_DEPTH - 0.1 - seat;
  const rim = lip
    ? [[0, start - 0.05], [lipIn, start - 0.05], [lipIn, start - 1.2], [thick, start - 1.2 - (thick - lipIn)]]
    : [[0, height - BASE_H - 0.1], [thick - 0.5, height - BASE_H - 0.1], [thick, height - BASE_H - 0.6]];
  const across = (pts) => Manifold.extrude(polygon(wasm, pts), 2 * out).translate([0, 0, -out]).transform([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
  const inner = (y, z) => root + fit + (flare * Math.max(0, z + off)) / RAIL.deep + slope * (top - y);
  const groove = Manifold.hull([low - 1, top + cover].flatMap((y) => [[-0.01, 0], [face, 0]].flatMap(([z]) => [-1, 1].map((d) => [d * inner(y, z), y, z]))));
  const lead = Manifold.hull([low - 1, top + cover].flatMap((y) => [[-0.01, 0.2], [0.2, 0]].flatMap(([z, more]) => [-1, 1].map((d) => [d * (inner(y, z) + more), y, z]))));
  const holes = Array.from({ length: marks }, (_, i) => Manifold.cylinder(2, 0.9, 0.9, 24).translate([0, top / 2 + (i - (marks - 1) / 2) * 3.5, face - 0.5]));
  const ramp = Manifold.extrude(polygon(wasm, rampOutline(out, thick, snap ? 1.60 : RAIL.edge)), height).rotate([90, 0, 0]).translate([0, height, 0]);
  const body = across([[0, low], ...rim, [thick, low]]).intersect(ramp);
  // The lip keeps square ends, to meet the bin's own.
  const lipPart = lip && across([[0, start - 1.2 - lipIn], [0, start + 2.9], [1.8 - seat, start + 2.4], [1.8 - seat, start + 0.65], [lipIn, start - 0.05], [lipIn, start - 1.2]]);
  return (lip ? body.add(lipPart) : body).subtract(Manifold.union([groove, lead, ...holes]));
}
export function wallKey(wasm, rail, fit, marks = 0) {
  const snap = rail.lock === "single-tooth" || (rail.lock == null && snapWallEligible(rail.height, rail.lip, 42));
  const panel = wallKeyPanel(wasm, rail, fit ?? rail.fit ?? (snap ? FIT.snapRail : FIT.rail), marks, snap);
  return snap ? singleToothWallKey(wasm, panel) : panel;
}

// Butterfly with its top at z = 0, wings along y. It narrows downward, so pressing it in
// draws both wings toward the middle.
function butterfly(wasm, z0, z1, grow, wing) {
  const { waist, tip, wing: full, slope } = BUTTERFLY;
  const half = (y, z) => waist + ((tip - waist) * y) / full + z * slope + grow;
  return wasm.Manifold.union([1, -1].map((d) => wasm.Manifold.hull([z0, z1].flatMap((z) => [-0.01, wing].flatMap((y) => (
    [-1, 1].map((m) => [m * half(Math.max(0, y), z), d * y, z])))))));
}

/** Butterfly key in the original coupon reference frame (installed top at z=0).
 * Production print orientation is applied in looseParts, not here, so the
 * assembled key and its proven receiver remain unchanged. */
export function floorKey(wasm, fit = FIT.floor, marks = 0) {
  const { deep, sink, slope } = BUTTERFLY, seated = -sink * slope - fit, wing = BUTTERFLY.wing + JOIN.endGap;
  const edge = butterfly(wasm, -0.3, 0, seated - 0.3, wing - 0.3), body = butterfly(wasm, -deep, -0.3, seated, wing);
  const solid = wasm.Manifold.union([edge, body]).rotate([180, 0, 0]);
  if (!marks) return solid;
  return solid.subtract(wasm.Manifold.union(Array.from({ length: marks }, (_, i) => wasm.Manifold.cylinder(1.4, 0.9, 0.9, 24).translate([0, (i - (marks - 1) / 2) * 4, -0.5]))));
}

const lipStart = (height, lip) => (lip ? height - LIP_H - 1.2 - (LIP_DEPTH - WALL) : height); // where the lip starts to lean in

function join(wasm, bucket, cell, seam, others, fit) {
  const { Manifold } = wasm;
  const out = { rods: [], sockets: [], pads: [[], []], ribs: [[], []], carve: [], loose: [] };
  const lip = bucket.include_lip !== false;
  const height = Math.max(MIN_HEIGHT, Number(bucket.height_mm));
  const top = lipStart(height, lip);
  const ramp = Number(bucket.scoop) > 0 ? Math.max(0, scoopRadius(Number(bucket.scoop), height, lip)) : 0;
  const reach = rodReach(cell);
  const alongX = seam.axis === "x";
  const line = Math.floor((alongX ? seam.at : -seam.at) / cell);

  // `a` runs across the cut line, `s` from the cut into the next piece.
  const at = (a, s) => (alongX ? [seam.at + seam.dir * s, a] : [a, seam.at + seam.dir * s]);
  const plan = (pts, z0, z1) => Manifold.extrude(polygon(wasm, pts.map(([a, s]) => at(a, s))), z1 - z0).translate([0, 0, z0]);
  const hull = (pts) => Manifold.hull(pts.map(([a, s, z]) => [...at(a, s), z]));
  // Sections across the slide, [half width, z], joined in the order of s. Each step is convex.
  const rod = (mid, rows) => rows.slice(1).flatMap(([s1, less1], i) => {
    const [s0, less0] = rows[i];
    return [[0, .4], [.4, 1.0], [1.0, BASE_H / 2], [BASE_H / 2, BASE_H]].map(([z0, z1]) => hull([[s0, less0], [s1, less1]].flatMap(([s, less]) => (
      [z0, z1].flatMap((z) => [-1, 1].map((m) => [mid + m * (rodHalf(z) - less - (z === 0 ? JOIN.bed : z === .4 ? .30 : 0)), z === 0 ? Math.min(s, reach - JOIN.bed) : s, z]))))));
  });
  const { waist, bulge, apart } = ROD;
  const rodHalf = (z) => bulge - (bulge - waist) * Math.abs(z / (BASE_H / 2) - 1);
  const socket = (mid) => {
    const s = [-0.01, reach + JOIN.endGap];
    const part = (rows) => hull(rows.flatMap(([half, z]) => s.flatMap((v) => [[mid - half, v, z], [mid + half, v, z]])));
    return [part([[waist, -1], [waist, 0]]), part([[waist, 0], [bulge, BASE_H / 2], [waist, BASE_H]]), part([[waist, BASE_H], [waist, BASE_H + .25]])];
  };

  for (const cells of cellGroups(bucket.cells_xy)) {
    const row = cells.filter(([x, y]) => (alongX ? x : y) === line).map(([x, y]) => (alongX ? -y - 1 : x)).sort((p, q) => p - q);
    if (!row.length) continue;
    for (const n of row) {
      const mid = (n + 0.5) * cell;
      // Where two cuts cross, the first one keeps the middle of the cell.
      if (others.some((v) => Math.abs(v - mid) < 1)) continue;
      for (const m of cell >= 36 ? [-1, 1] : [0]) {
        const c = mid + m * apart;
        out.rods.push(Manifold.union(rod(c, hexRows(reach, fit.rod))));
        out.sockets.push(...socket(c));
      }
      if (cell >= 36) {
        const turn = (solid) => (alongX ? solid.rotate([0, 0, 90]) : solid).translate([...at(mid, 0), BASE_H]);
        out.carve.push(turn(butterfly(wasm, -BUTTERFLY.deep - BUTTERFLY.room, 0.3, 0, BUTTERFLY.wing + 2 * JOIN.endGap)));
        out.loose.push({ solid: turn(floorKey(wasm, fit.floor).rotate([180, 0, 0]).translate([0, 0, -BUTTERFLY.sink])), kind: "floor", fit: fit.floor });
      }
    }
    // First layers spread on the bed: keep them from holding the cut open.
    const from = row[0] * cell - cell, to = row.at(-1) * cell + 2 * cell;
    out.carve.push(hull([from, to].flatMap((a) => [[a, 0, -1], [a, 0.4, -1], [a, 0.4, 0], [a, 0, 0.4]])));

    for (const loop of binOutline(cells, bucket, cell).loops) loop.forEach((c, i) => {
      const next = loop[(i + 1) % loop.length];
      if (alongX ? !c.dx : !c.dy) return;
      const span = (alongX ? [c.x, next.x] : [c.y, next.y]).map((v) => (v - seam.at) * seam.dir);
      const far = JOIN.thick + JOIN.taper;
      if (Math.max(...span) < far + R || Math.min(...span) > -far - R) return;
      const edge = alongX ? c.y : c.x, inward = alongX ? c.dx : -c.dy;
      const inset = (v) => edge + inward * v;
      const T = RAIL.wall;
      const ledge = c.dx === 1 && ramp > FILLET / 4 ? BASE_H + ramp : BASE_H;

      const end = railTop(height, lip);
      if (end - BASE_H < RAIL.shortest) return;
      const under = lip ? top + LIP_DEPTH - WALL - 0.05 : height; // nothing goes higher inside the lip
      const pad = (d) => plan([[WALL / 2, 0], [T, 0], [T, JOIN.thick], [WALL, far], [WALL / 2, far]].map(([v, s]) => [inset(v), d * s]), BASE_H, under);
      out.pads[0].push(pad(-1));
      out.pads[1].push(pad(1));
      const side = railHalf(height, lip) + 0.2, front = Math.max(T + RAIL.deep + RAIL.gap + RAIL.back + 0.15, WALL + FILLET + 0.1);
      const slot = (z0, z1) => plan([[T, -side], [T, side], [front, side], [front, -side]].map(([v, s]) => [inset(v), s]), z0, z1);
      // Room for the key: in the fillet or scoop at its foot, and all through the lip.
      const foot = [[side, T - RAIL.off], [-side, T - RAIL.off], ...rampOutline(side, front - T - RAIL.off).slice(2).reverse().map(([s, v]) => [s, v + T + RAIL.off])];
      out.carve.push(plan(foot.map(([s, v]) => [inset(v), s]), BASE_H, BASE_H + Math.max(FILLET, ledge - BASE_H) + 0.1));
      if (lip) out.carve.push(slot(top - 0.01, height + 1));
      [-1, 1].forEach((d, piece) => out.ribs[piece].push(hull([[BASE_H - 0.1, RAIL.slope * (end - BASE_H)], [end, 0]].flatMap(([z, w]) => (
        [[T - 0.3, 0], [T + RAIL.deep, 0], [T - 0.3, RAIL.root - 0.25 + w], [T, RAIL.root + w], [T + RAIL.deep, RAIL.root + RAIL.flare + w]].map(([v, s]) => [inset(v), d * s, z]))))));
      // Large scoops can extend toward the opposing wall. Preserve the old
      // sliding profile rather than introducing the deeper snap there.
      const snap = snapWallEligible(height, lip, cell) && ledge === BASE_H && ramp <= cell - 8;
      const rail = { height, lip, lock: snap ? "single-tooth" : "slide", fit: snap ? (fit.snapRail ?? fit.rail) : fit.rail };
      // Identical transform for the key, blind receiver pocket and pad.
      const turn = (solid) => {
        const up = solid.rotate([90,0,0]);
        const turned = alongX ? up.rotate([0,0,inward > 0 ? 180 : 0]) : up.rotate([0,0,inward > 0 ? 90 : -90]);
        return turned.translate([...at(inset(T + RAIL.off), 0), BASE_H]);
      };
      if (snap) {
        const { pad, pocket } = singleToothWallReceiver(wasm);
        const globalPad = turn(pad), far = 1e4;
        const positive = Manifold.cube([far, far, far]).translate(alongX ? [seam.at, -far / 2, -10] : [-far / 2, seam.at - far, -10]);
        out.pads[0].push(globalPad.subtract(positive));
        out.pads[1].push(globalPad.intersect(positive));
        out.carve.push(turn(pocket));
      }
      out.loose.push({ solid: turn(wallKey(wasm, rail, rail.fit)), kind: "wall", rail });
    });
  }
  return out;
}
const rodReach = (cell) => Math.min(JOIN.reach, cell / 2 - GAP - 2.95 - 1.5);

/** A split bin gets the join unless it asks for plain cuts. */
export const hasJoin = (bucket) => bucket.split?.join !== "none";

/**
 * Where a bin is cut, as [cell, cells, start, size] per piece and axis, or null for
 * a bin that stays whole. A join needs a cut in the middle of a cell and bed room for
 * the rods. If that takes more pieces than plain cuts, the axis gets plain cuts.
 */
function splitRanges(bucket, project) {
  const cell = project.grid.cell_mm;
  const { bed_x_mm: bedX, bed_y_mm: bedY } = project.printer;
  const { base_cells: base, body_mm: body } = bucket;
  if (!bucket.split?.enabled || bucket.split.strategy !== "naive" || (body.w <= bedX && body.d <= bedY)) return null;
  const axis = (baseStart, baseCount, bodyStart, bodySize, bedSize) => {
    const plain = splitAxisOnBaseCells({ baseStart, baseCount, bodyStart, bodySize, bedSize, cell });
    if (plain.length === 1 || !hasJoin(bucket)) return { spans: plain, joined: false };
    const spans = [], end = bodyStart + bodySize;
    let start = bodyStart, from = baseStart;
    while (end - start > bedSize - 1) {
      // Leave the last piece more than the half cell that would do.
      let n = Math.max(0, baseStart + baseCount - 2);
      while (n >= from && (n + 0.5) * cell - start > bedSize - 1 - rodReach(cell)) n--;
      if (n < from) return { spans: plain, joined: false };
      spans.push([from, n + 0.5 - from, start, (n + 0.5) * cell - start]);
      start = (n + 0.5) * cell;
      from = n + 1;
    }
    spans.push([from, baseStart + baseCount - from, start, end - start]);
    return spans.length > plain.length ? { spans: plain, joined: false } : { spans, joined: true };
  };
  return { x: axis(base.x, base.w, body.x, body.w, bedX), y: axis(base.y, base.d, body.y, body.d, bedY) };
}

/** Why a split bin cannot get all of the join it asks for: "room", "low" or null. */
export function joinLimit(bucket, project) {
  const ranges = splitRanges(bucket, project);
  if (!ranges || !hasJoin(bucket)) return null;
  if ([ranges.x, ranges.y].some((r) => r.spans.length > 1 && !r.joined)) return "room";
  const lip = bucket.include_lip !== false, height = Math.max(MIN_HEIGHT, Number(bucket.height_mm));
  if (railTop(height, lip) - BASE_H < RAIL.shortest) return "low";
  return !snapWallEligible(height, lip, project.grid.cell_mm) || Number(bucket.scoop) > 0 ? "slide" : null;
}

/**
 * Printable parts of a bin, all at their place in the drawer. An oversized bin is
 * cut into pieces that share one open interior.
 *   pieces   solids to print as they stand
 *   loose    keys, seated, as { solid, kind, rail }; `looseParts` has them ready to print
 *   cuts     where the bin is cut, as { x, y } positions
 */
export function binParts(wasm, bucket, project, fit = FIT) {
  const cell = project.grid.cell_mm;
  const ranges = splitRanges(bucket, project);
  if (!ranges) return { pieces: buildBin(wasm, bucket, cell), loose: [], cuts: { x: [], y: [] } };
  const { Manifold } = wasm, { x, y } = ranges;
  const cutsX = x.spans.slice(1).map(([, , at]) => at), cutsY = y.spans.slice(1).map(([, , at]) => -at);
  const near = rodReach(cell) + JOIN.endGap + 3.6;
  const solids = buildBin(wasm, bucket, cell, (hx, hy) => (x.joined && cutsX.some((v) => Math.abs(v - hx) < near)) || (y.joined && cutsY.some((v) => Math.abs(v - hy) < near)));
  const far = 1e4, loose = [];

  const add = (solid, more) => {
    const touching = more.filter((p) => p.intersect(solid).volume() > EPS);
    return touching.length ? Manifold.union([solid, ...touching]) : solid;
  };
  const cut = (solid, less) => (less.length ? solid.subtract(Manifold.union(less)) : solid);
  const cutAlong = (parts, axis, cuts, joined, others) => {
    const done = [];
    let rest = parts;
    for (const at of cuts) {
      // `dir` points from the piece that carries the rods into the next one.
      const dir = axis === "x" ? 1 : -1;
      const side = Manifold.cube([far, far, far]).translate(
        axis === "x" ? [at, -far / 2, -10] : [-far / 2, at - far, -10]);
      const j = joined ? join(wasm, bucket, cell, { axis, at, dir }, others, fit) : null;
      if (j) loose.push(...j.loose);
      const later = [];
      for (const solid of rest) {
        let next = solid.intersect(side), own = solid.subtract(side);
        if (j && !next.isEmpty() && !own.isEmpty()) {
          own = add(cut(add(own, j.pads[0]), j.carve), [...j.ribs[0], ...j.rods]);
          next = add(cut(add(next, j.pads[1]), [...j.carve, ...j.sockets]), j.ribs[1]);
        }
        if (!own.isEmpty()) done.push(own);
        if (!next.isEmpty()) later.push(next);
      }
      rest = later;
    }
    return [...done, ...rest];
  };
  const strips = cutAlong(solids, "x", cutsX, x.joined, y.joined ? cutsY : []);
  const pieces = cutAlong(strips, "y", cutsY, y.joined, x.joined ? cutsX : []);
  return { pieces: pieces.flatMap((p) => p.decompose()), loose, cuts: { x: cutsX, y: cutsY } };
}

/**
 * How the parts of a split bin go together, for the 3D view: one list of moves for each
 * piece, then for each loose key. A move is [step, x, y, z], how far away a part is before
 * that step. The steps run in the order of ASSEMBLY, so pins only ever slide straight in.
 */
export const ASSEMBLY = ["y", "x", "floor", "wall"];
export const APART = 36; // mm between pieces before they go together
export function assembly({ pieces, loose, cuts }) {
  const top = Math.max(...pieces.map((p) => p.boundingBox().max[2]));
  const away = (at, middle) => (at.filter((v) => v < middle).length - at.length / 2) * APART;
  return [
    ...pieces.map((p) => {
      const { min, max } = p.boundingBox();
      return [["y", 0, away(cuts.y, (min[1] + max[1]) / 2), 0], ["x", away(cuts.x, (min[0] + max[0]) / 2), 0, 0]].filter((m) => m[1] || m[2]);
    }),
    ...loose.map(({ kind }) => [[kind, 0, 0, top + 10]]),
  ];
}

/** The loose keys as they print, one of each kind: [{ kind, name, solid, count }]. */
export function looseParts(wasm, loose) {
  const kinds = new Map();
  for (const { kind, rail, fit } of loose) {
    const lock = rail?.lock === "single-tooth";
    const spec = rail ? [kind, rail.height, rail.lip, rail.lock, rail.fit].join(":") : [kind, fit].join(":");
    if (!kinds.has(spec)) {
      const local = rail ? wallKey(wasm, rail, rail.fit) : floorKey(wasm, fit);
      // The selected butterfly prints with its installed top facing UP.
      // This is just a print transform; the installed key is still the same
      // 01 geometry. C snap keys retain their tested exterior-face-down pose.
      const printed = !rail || lock ? local.rotate([180, 0, 0]) : local;
      kinds.set(spec, { kind, name: rail ? (lock ? "wall key" : "wall slide key") : "butterfly", count: 0,
        solid: printed, ...(lock ? { rightEndSupports: true } : {}) });
    }
    kinds.get(spec).count++;
  }
  return [...kinds.values()];
}

export const binPieces = (wasm, bucket, project) => binParts(wasm, bucket, project).pieces;

const flatMesh = (solid) => {
  const { numProp, vertProperties, triVerts } = solid.getMesh();
  const vertices = new Float32Array((vertProperties.length / numProp) * 3);
  for (let i = 0, k = 0; i < vertProperties.length; i += numProp) for (let j = 0; j < 3; j++) vertices[k++] = vertProperties[i + j];
  return { vertices, triangles: triVerts };
};

// Project the finished solid (including joins and lip) down Z. Bound every
// connected component in each horizontal band. These rectangles can cover
// extra material at curves, but never open up space inside a bin wall.
function footprint(wasm, shadow, [w, d]) {
  if (shadow.isEmpty() || shadow.area() >= 0.98 * w * d) return;
  const cuts = [0, d];
  for (const loop of shadow.toPolygons()) {
    for (let i = 0; i < loop.length; i++) {
      const [x, y] = loop[i], [u, v] = loop[(i + 1) % loop.length];
      // Isolate the transition itself. A tiny sliver of the next arm must
      // not widen the bounds of an entire band below it.
      const level = y + d / 2;
      if (Math.abs(y - v) < 0.001 && Math.abs(x - u) > 5 && level > 0.05 && level < d - 0.05) {
        cuts.push(level - 0.02, level + 0.02);
      }
    }
  }
  cuts.sort((a, b) => a - b);
  const boxes = [];
  let start = 0;
  for (const end of cuts) {
    if (end - start < 0.01 && end !== d) continue;
    if (end <= start || end > d) continue;
    const band = wasm.CrossSection.square([w + 2, end - start]).translate([-w / 2 - 1, start - d / 2]);
    for (const part of shadow.intersect(band).decompose()) {
      const { min, max } = part.bounds();
      // Pad the internal boundaries for projection and 3MF rounding.
      boxes.push({ x: Math.max(0, min[0] + w / 2 - 0.01), right: Math.min(w, max[0] + w / 2 + 0.01),
        y: Math.max(0, start - 0.01), top: Math.min(d, end + 0.01) });
    }
    start = end;
  }
  if (boxes.length > 1) return boxes;
}

/** Share the actual top projection with the preview. Packing alone uses the padded bands. */
export function projectObjects(wasm, name, { pieces, loose, cuts }, binId) {
  const centred = (solid) => {
    const { min, max } = solid.boundingBox();
    return { move: [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]], size: [max[0] - min[0], max[1] - min[1]] };
  };
  const out = pieces.map((piece, i) => {
    const { move, size } = centred(piece);
    const centered = piece.translate(move), shadow = centered.project();
    return {
      name: pieces.length > 1 ? `${name} part ${i + 1}` : name, size, mesh: flatMesh(centered),
      footprint: footprint(wasm, shadow, size), outline: shadow.toPolygons(),
      binId, kind: "bin", section: pieces.length > 1 ? i + 1 : 0, home: [-move[0], move[1]], cuts,
    };
  });
  for (const { kind, name: label, solid, count, rightEndSupports } of looseParts(wasm, loose)) {
    const { move, size } = centred(solid), centered = solid.translate(move);
    // Reserve a 5 mm support envelope around a snap key, using its centred
    // actual mesh; this avoids packing another object in the support skirt.
    const packingSize = rightEndSupports ? [size[0] + 10, size[1] + 10, size[2]] : size;
    out.push({ name: `${name} ${label}`, size: packingSize, mesh: flatMesh(centered), count, binId, kind,
      outline: centered.project().toPolygons(), ...(rightEndSupports ? { rightEndSupports } : {}) });
  }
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
  wrap(wasm.CrossSection, ["evenOdd", "square"]);
  wrap(wasm.CrossSection.prototype, ["translate", "intersect", "decompose"]);
  wrap(wasm.Manifold.prototype, ["translate", "rotate", "transform", "mirror", "add", "subtract", "intersect", "decompose", "project"]);
  return () => {
    for (const object of live) object.delete();
    const count = live.size;
    live.clear();
    return count;
  };
}
