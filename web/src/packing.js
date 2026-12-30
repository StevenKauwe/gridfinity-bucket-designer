// Local bed coordinates in mm, +Y up. Search a bounded set of arrangements
// so planning stays interactive even on the phone.
const SPACING = 6;
const MAX_PLATES = 36;
const EPS = 1e-6;

// Subtract a padded footprint from every overlapping free rectangle. Keeping
// overlapping strips lets a narrow bin use the full space beside a large one.
function reserve(free, { x, y, right, top }, gap) {
  const next = [];
  for (const r of free) {
    if (r.right <= x - gap || r.top <= y - gap || r.x >= right + gap || r.y >= top + gap) {
      next.push(r);
      continue;
    }
    if (r.x < x - gap) next.push({ ...r, right: x - gap });
    if (r.y < y - gap) next.push({ ...r, top: y - gap });
    if (right + gap < r.right) next.push({ ...r, x: right + gap });
    if (top + gap < r.top) next.push({ ...r, y: top + gap });
  }
  // Remove contained strips, keeping the first of any exact duplicates.
  const contains = (a, b) => a.x <= b.x && a.y <= b.y && a.right >= b.right && a.top >= b.top;
  return next.filter((r, i) => !next.some((s, j) => contains(s, r) && (j < i || !contains(r, s))));
}

function rotations({ size: [w, d], footprint }) {
  const turns = [];
  let boxes = footprint ?? [{ x: 0, y: 0, right: w, top: d }];
  for (let turn = 0; turn < (footprint ? 4 : w === d ? 1 : 2); turn++) {
    turns.push({ w, d, boxes, turn });
    boxes = boxes.map((r) => ({ x: d - r.top, y: r.x, right: d - r.y, top: r.right }));
    [w, d] = [d, w];
  }
  return turns;
}

const move = (r, x, y) => ({ x: r.x + x, y: r.y + y, right: r.right + x, top: r.top + y });
const fits = (r, s) => r.x >= s.x - EPS && r.y >= s.y - EPS && r.right <= s.right + EPS && r.top <= s.top + EPS;

// The usual case needs just one free rectangle. Also try wrapping a concave
// piece around an already placed one, with each arm in its own free strip.
function place(free, turns, start) {
  let best;
  for (const r of free) {
    for (let i = 0; i < turns.length; i++) {
      const t = turns[(i + start) % turns.length];
      const dx = r.right - r.x - t.w, dy = r.top - r.y - t.d;
      if (dx < -EPS || dy < -EPS) continue;
      const score = Math.min(dx, dy);
      if (!best || score < best.score) best = { x: r.x, y: r.y, t, score };
    }
  }
  if (best || turns.length < 4) return best;
  for (const t of turns) for (const r of free) for (const arm of t.boxes) {
    if (arm.right - arm.x > r.right - r.x + EPS || arm.top - arm.y > r.top - r.y + EPS) continue;
    for (const x of [r.x - arm.x, r.right - arm.right]) for (const y of [r.y - arm.y, r.top - arm.top]) {
      if (t.boxes.every((b) => free.some((s) => fits(move(b, x, y), s)))) return { x, y, t };
    }
  }
}

function pack(order, empty, width, depth, center, start, limit) {
  const plates = [], out = [];
  for (const { index, turns } of order) {
    for (let p = 0; p <= plates.length; p++) {
      if (p >= limit) return;
      const free = plates[p] ?? empty;
      const spot = place(free, turns, start);
      if (!spot) {
        if (p === plates.length) return;
        continue;
      }
      const { x, y, t } = spot;
      const boxes = t.boxes.map((b) => move(b, x, y));
      plates[p] = boxes.reduce((spaces, box) => reserve(spaces, box, SPACING), free);
      out[index] = { plate: p, x: x + t.w / 2, y: y + t.d / 2, turn: t.turn, rotated: t.turn % 2 === 1, boxes };
      break;
    }
  }
  if (center) {
    for (let p = 0; p < plates.length; p++) {
      const group = out.filter((o) => o.plate === p), bounds = group.flatMap((o) => o.boxes);
      const dx = (width - Math.min(...bounds.map((r) => r.x)) - Math.max(...bounds.map((r) => r.right))) / 2;
      const dy = (depth - Math.min(...bounds.map((r) => r.y)) - Math.max(...bounds.map((r) => r.top))) / 2;
      for (const o of group) {
        o.x += dx;
        o.y += dy;
        o.boxes = o.boxes.map((b) => move(b, dx, dy));
      }
    }
  }
  return { spots: out, plates: plates.length };
}

function packObjects(copies, width, depth, exclude = [], limit = MAX_PLATES) {
  const margin = (room) => Math.max(0, Math.min(2, room / 2));
  let x = margin(width - Math.max(...copies.map((o) => o.size[0])));
  let y = margin(depth - Math.max(...copies.map((o) => o.size[1])));
  const usable = (mx, my) => exclude.reduce((space, box) => reserve(space, box, 1),
    [{ x: mx, y: my, right: width - mx, top: depth - my }]);
  let empty = usable(x, y);
  const pieces = [];
  for (const [index, o] of copies.entries()) {
    const [w, d] = o.size, turns = rotations(o);
    if (!place(empty, turns, 0)) {
      // A long, narrow part can need the near-edge allowance on the other axis.
      // Keep the normal layout if it fits. Never shrink a keep-out or part spacing.
      const mx = Math.min(x, margin(width - d)), my = Math.min(y, margin(depth - w));
      const retries = [];
      if (d <= width + EPS && w <= depth + EPS) retries.push([mx, my]);
      // An exclusion may leave enough room for the original orientation
      // only if the optional outer margin is reduced. Preserve the existing
      // rotated retry first, and ignore the outer margin only on refusal.
      if (exclude.length) retries.push([0, y], [x, 0], [0, 0]);
      const retry = retries.find(([a, b]) => (a !== x || b !== y) && place(usable(a, b), turns, 0));
      if (!retry) return { unfit: [w, d] };
      [x, y] = retry;
      empty = usable(x, y);
    }
    pieces.push({ index, turns, area: w * d, long: Math.max(w, d), short: Math.min(w, d), perimeter: w + d });
  }
  // The original area-first rectangular layout remains a candidate. Only
  // change it on a strict reduction, including when comparing tile splits.
  const area = (a, b) => b.area - a.area;
  let best;
  const attempt = (order, start = 0) => {
    const result = pack(order, empty, width, depth, !exclude.length, start, best ? best.plates - 1 : limit);
    if (result) best = result;
  };
  const shaped = copies.some((o) => o.footprint);
  if (shaped) attempt(pieces.map((p) => ({ ...p, turns: rotations({ size: copies[p.index].size }) })).sort(area));
  else attempt([...pieces].sort(area));
  const baseline = best?.plates;
  for (const key of ["area", "long", "short", "perimeter"]) {
    const order = [...pieces].sort((a, b) => b[key] - a[key] || area(a, b));
    const first = !shaped && key === "area" ? 1 : 0;
    for (let start = first; start < (shaped ? 4 : 2) && best?.plates !== 1; start++) attempt(order, start);
  }
  // Even when the rectangular layout wins, show each bin's actual arms.
  if (shaped && best && best.plates === baseline) {
    for (const [i, spot] of best.spots.entries()) {
      const { boxes, w, d } = pieces[i].turns[spot.turn];
      spot.boxes = boxes.map((b) => move(b, spot.x - w / 2, spot.y - d / 2));
    }
  }
  return { ...best, baseline };
}

// Keep the number of seams. Move whole cells between spans, trying the
// balanced division first and bounding the search for unusually large beds.
function divisions(spans, max) {
  const options = [spans];
  for (const current of options) {
    for (let i = 0; i < current.length - 1; i++) {
      if (current[i] >= max || current[i] === current[i - 1]) continue;
      for (let j = current.length - 1; j > i; j--) {
        if (current[j] <= 1 || current[j] === current[j + 1]) continue;
        const next = [...current];
        next[i]++;
        next[j]--;
        if (!options.some((o) => o.every((v, k) => v === next[k]))) options.push(next);
        if (options.length === 5) return options;
      }
    }
  }
  return options;
}

export function baseTiles({ xs, ys, cell }) {
  const tiles = new Map();
  for (const d of ys) for (const w of xs) {
    const name = `Baseplate ${w} by ${d}`;
    if (!tiles.has(name)) tiles.set(name, { name, tile: [w, d, cell], size: [w * cell, d * cell], count: 0 });
    tiles.get(name).count++;
  }
  return [...tiles.values()];
}

export function optimize(objects, width, depth, exclude, base) {
  const columns = base ? divisions(base.xs, Math.floor(base.bedX / base.cell)) : [[]];
  const rows = base ? divisions(base.ys, Math.floor(base.bedY / base.cell)) : [[]];
  let best, unfit, baseline;
  for (const xs of columns) for (const ys of rows) {
    const spans = base && { ...base, xs, ys };
    const tiles = spans ? baseTiles(spans) : [];
    const copies = [...objects, ...tiles].flatMap((o) => Array(o.count ?? 1).fill(o));
    if (!copies.length) throw new Error("Choose at least one piece.");
    const result = packObjects(copies, width, depth, exclude, best && best.plates - 1);
    if (xs === columns[0] && ys === rows[0]) {
      baseline = result.baseline;
      unfit = result.unfit;
    }
    if (result.plates) best = { ...result, baseline, copies, spans, tiles };
    if (best?.plates === 1) return best;
  }
  if (best) return best;
  if (unfit) throw new Error(`A ${unfit.map((v) => +v.toFixed(5)).join(" × ")} mm piece won't fit the usable ${width} × ${depth} mm bed. Check bed dimensions and splits.`);
  throw new Error("This layout needs more than 36 plates. Download bins and baseplates separately or export smaller groups.");
}

export function layOut(sizes, bedX, bedY, exclude = []) {
  return optimize(sizes.map((size) => ({ size })), bedX, bedY, exclude).spots;
}
