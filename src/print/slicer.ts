/**
 * The slicer: turns a watertight mesh into the toolpath a printer would follow.
 * Nothing here is faked. Every layer is the real cross-section of the mesh, the
 * perimeters are real offsets of it and the infill is really clipped to the walls.
 */
import { BED_CENTER_MM, MOTION } from '../core/constants.ts';
import { MOVE_KIND } from '../core/types.ts';
import type { Bounds, LayerInfo, MoveKind, SliceMesh, SliceSettings, Toolpath } from '../core/types.ts';

const FILAMENT_AREA = Math.PI * (1.75 / 2) ** 2;
/** Two points closer than this are the same point. */
const POINT_EPSILON = 1e-3;
/** A vertex this close to the cut plane counts as above it. */
const ON_PLANE = 1e-9;
/** Offset outlines are simplified to this tolerance, in mm (under 8% of a road width). */
const OUTLINE_TOLERANCE = 0.035;

/** A closed polygon as flat [x, y, x, y, ...]. The last point joins back to the first. */
type Loop = Float64Array;

interface Segments {
  x0: number[];
  y0: number[];
  x1: number[];
  y1: number[];
}

/** Output slot of mix(): where an edge meets the cut plane. */
let mixX = 0;
let mixY = 0;

function pointKey(x: number, y: number): string {
  return `${Math.round(x / POINT_EPSILON)},${Math.round(y / POINT_EPSILON)}`;
}

function signedArea(loop: Loop): number {
  let twice = 0;
  const n = loop.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    twice += loop[i * 2] * loop[j * 2 + 1] - loop[j * 2] * loop[i * 2 + 1];
  }
  return twice / 2;
}

/**
 * Cut every triangle with the plane at height z. Each crossing becomes a directed
 * segment: for a triangle whose vertices wind counter-clockwise seen from outside,
 * the material ends up on the left of the segment.
 */
function cutLayer(mesh: SliceMesh, triangles: Int32Array, from: number, to: number, z: number, out: Segments): void {
  const p = mesh.positions;
  const idx = mesh.indices;
  const c = [0, 0, 0];
  const d = [0, 0, 0];
  const above = [false, false, false];

  for (let b = from; b < to; b++) {
    const tri = triangles[b];
    let count = 0;
    for (let k = 0; k < 3; k++) {
      c[k] = idx ? idx[tri * 3 + k] * 3 : tri * 9 + k * 3;
      const dz = p[c[k] + 2] - z;
      d[k] = Math.abs(dz) < ON_PLANE ? ON_PLANE : dz;
      above[k] = d[k] > 0;
      if (above[k]) count++;
    }
    if (count === 0 || count === 3) continue;

    // Where the edge from corner `from` to corner `to` meets the plane.
    const mix = (from: number, to: number): void => {
      const t2 = d[from] / (d[from] - d[to]);
      mixX = p[c[from]] + (p[c[to]] - p[c[from]]) * t2;
      mixY = p[c[from] + 1] + (p[c[to] + 1] - p[c[from] + 1]) * t2;
    };

    let startFrom: number;
    let startTo: number;
    let endFrom: number;
    let endTo: number;
    if (count === 1) {
      // One vertex above: walk from its outgoing edge to its incoming edge.
      const s = above[0] ? 0 : above[1] ? 1 : 2;
      startFrom = s;
      startTo = (s + 1) % 3;
      endFrom = (s + 2) % 3;
      endTo = s;
    } else {
      // One vertex below: the other way round, from its incoming edge to its outgoing one.
      const u = above[0] ? (above[1] ? 2 : 1) : 0;
      startFrom = (u + 2) % 3;
      startTo = u;
      endFrom = u;
      endTo = (u + 1) % 3;
    }
    mix(startFrom, startTo);
    const sx = mixX;
    const sy = mixY;
    mix(endFrom, endTo);
    out.x0.push(sx);
    out.y0.push(sy);
    out.x1.push(mixX);
    out.y1.push(mixY);
  }
}

/** Take the first unused segment from a list. `backwards` lists are keyed by their end. */
function take(candidates: number[] | undefined, used: Uint8Array): number {
  if (!candidates) return -1;
  for (let i = 0; i < candidates.length; i++) {
    const index = candidates[i];
    if (!used[index]) {
      used[index] = 1;
      return index;
    }
  }
  return -1;
}

/** Chain directed segments end to end into closed loops, dropping open chains and slivers. */
function chainLoops(segments: Segments): Loop[] {
  const n = segments.x0.length;
  const starts = new Map<string, number[]>();
  const ends = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const a = pointKey(segments.x0[i], segments.y0[i]);
    const b = pointKey(segments.x1[i], segments.y1[i]);
    const listA = starts.get(a);
    if (listA) listA.push(i);
    else starts.set(a, [i]);
    const listB = ends.get(b);
    if (listB) listB.push(i);
    else ends.set(b, [i]);
  }

  const used = new Uint8Array(n);
  const loops: Loop[] = [];
  const xs: number[] = [];
  const ys: number[] = [];

  for (let s = 0; s < n; s++) {
    if (used[s]) continue;
    xs.length = 0;
    ys.length = 0;
    used[s] = 1;
    xs.push(segments.x0[s], segments.x1[s]);
    ys.push(segments.y0[s], segments.y1[s]);
    const home = pointKey(segments.x0[s], segments.y0[s]);

    for (;;) {
      const here = pointKey(xs[xs.length - 1], ys[ys.length - 1]);
      if (here === home) break;
      const next = take(starts.get(here), used);
      if (next >= 0) {
        xs.push(segments.x1[next]);
        ys.push(segments.y1[next]);
        continue;
      }
      const back = take(ends.get(here), used);
      if (back < 0) break;
      xs.push(segments.x0[back]);
      ys.push(segments.y0[back]);
    }

    // A closed loop repeats its first point at the end: drop that and any duplicates.
    const last = xs.length - 1;
    if (last < 3 || pointKey(xs[last], ys[last]) !== home) continue;
    const loop: number[] = [];
    for (let i = 0; i < last; i++) {
      const size = loop.length;
      if (size >= 2 && Math.abs(loop[size - 2] - xs[i]) < POINT_EPSILON && Math.abs(loop[size - 1] - ys[i]) < POINT_EPSILON) {
        continue;
      }
      loop.push(xs[i] + BED_CENTER_MM, ys[i] + BED_CENTER_MM);
    }
    if (loop.length < 6) continue;
    const flat = Float64Array.from(loop);
    if (Math.abs(signedArea(flat)) >= 0.5) loops.push(flat);
  }
  return loops;
}

/* ---------- Outline geometry ---------- */

/** Subdivide a loop's segments so that no piece is longer than `step`. Corners stay corners. */
function resample(loop: Loop, step: number): Loop {
  const n = loop.length / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = loop[i * 2];
    const ay = loop[i * 2 + 1];
    const bx = loop[j * 2];
    const by = loop[j * 2 + 1];
    const pieces = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 0; k < pieces; k++) {
      const t = k / pieces;
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
    }
  }
  return Float64Array.from(out);
}

/**
 * Drop the points where an outline doubles back on itself. Offsetting a corner vertex by
 * vertex leaves a short spur there: the side runs past the inset corner and returns.
 */
function trimSpikes(points: number[]): number[] {
  let current = points;
  for (let pass = 0; pass < 8 && current.length >= 8; pass++) {
    const n = current.length / 2;
    const kept: number[] = [];
    let removed = false;
    for (let i = 0; i < n; i++) {
      const before = (i + n - 1) % n;
      const after = (i + 1) % n;
      const inX = current[i * 2] - current[before * 2];
      const inY = current[i * 2 + 1] - current[before * 2 + 1];
      const outX = current[after * 2] - current[i * 2];
      const outY = current[after * 2 + 1] - current[i * 2 + 1];
      const doublesBack = inX * outX + inY * outY < 0 && Math.hypot(inX, inY) > 1e-9 && Math.hypot(outX, outY) > 1e-9;
      if (doublesBack) removed = true;
      else kept.push(current[i * 2], current[i * 2 + 1]);
    }
    current = kept;
    if (!removed) break;
  }
  return current;
}

/**
 * Offset a densely resampled loop by `distance`: positive walks into the solid (the
 * left of a loop oriented with the material on its left), negative walks out of it.
 * Returns null when the loop collapses.
 */
function offset(loop: Loop, distance: number): Loop | null {
  const n = loop.length / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    const next = (i + 1) % n;
    const px = loop[i * 2];
    const py = loop[i * 2 + 1];
    const l1 = Math.hypot(px - loop[prev * 2], py - loop[prev * 2 + 1]) || 1;
    const l2 = Math.hypot(loop[next * 2] - px, loop[next * 2 + 1] - py) || 1;
    const e1x = (px - loop[prev * 2]) / l1;
    const e1y = (py - loop[prev * 2 + 1]) / l1;
    const e2x = (loop[next * 2] - px) / l2;
    const e2y = (loop[next * 2 + 1] - py) / l2;
    const n1x = -e1y;
    const n1y = e1x;
    const n2x = -e2y;
    const n2y = e2x;
    const turnsLeft = e1x * e2y - e1y * e2x >= 0;
    // The offset lines meet at a corner that bulges towards the side we offset to.
    if (turnsLeft === distance > 0) {
      const bx = n1x + n2x;
      const by = n1y + n2y;
      const length = Math.hypot(bx, by);
      if (length > 1e-6) {
        const cosHalf = Math.max((bx * n1x + by * n1y) / length, 0.45);
        const reach = distance / cosHalf;
        out.push(px + (bx / length) * reach, py + (by / length) * reach);
        continue;
      }
    }
    // Otherwise the lines spread apart: cut the corner with a short bevel.
    out.push(px + n1x * distance, py + n1y * distance, px + n2x * distance, py + n2y * distance);
  }
  const result = simplify(Float64Array.from(trimSpikes(out)), OUTLINE_TOLERANCE);
  if (!result || result.length < 6) return null;
  return Math.abs(signedArea(result)) >= 0.3 ? result : null;
}

function distanceToLine(points: Loop, index: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.hypot(dx, dy);
  if (length < 1e-12) return Math.hypot(points[index * 2] - ax, points[index * 2 + 1] - ay);
  return Math.abs(dy * (points[index * 2] - ax) - dx * (points[index * 2 + 1] - ay)) / length;
}

function douglasPeucker(points: Loop, from: number, to: number, tolerance: number, keep: Uint8Array): void {
  const n = points.length / 2;
  const stack = [from, to];
  while (stack.length > 0) {
    const end = stack.pop() as number;
    const start = stack.pop() as number;
    const ax = points[(start % n) * 2];
    const ay = points[(start % n) * 2 + 1];
    const bx = points[(end % n) * 2];
    const by = points[(end % n) * 2 + 1];
    let far = -1;
    let best = tolerance;
    for (let i = start + 1; i < end; i++) {
      const distance = distanceToLine(points, i % n, ax, ay, bx, by);
      if (distance > best) {
        best = distance;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far % n] = 1;
      stack.push(start, far, far, end);
    }
  }
}

/** Douglas-Peucker for a closed loop, split at the point farthest from the first. */
function simplify(loop: Loop, tolerance: number): Loop | null {
  const n = loop.length / 2;
  if (n <= 4) return loop;
  let far = 1;
  let best = -1;
  for (let i = 1; i < n; i++) {
    const dx = loop[i * 2] - loop[0];
    const dy = loop[i * 2 + 1] - loop[1];
    const square = dx * dx + dy * dy;
    if (square > best) {
      best = square;
      far = i;
    }
  }
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[far] = 1;
  douglasPeucker(loop, 0, far, tolerance, keep);
  douglasPeucker(loop, far, n, tolerance, keep);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(loop[i * 2], loop[i * 2 + 1]);
  }
  return out.length >= 6 ? Float64Array.from(out) : null;
}

/** Even-odd test: is the point inside the loop? */
function contains(loop: Loop, x: number, y: number): boolean {
  const n = loop.length / 2;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = loop[i * 2];
    const yi = loop[i * 2 + 1];
    const xj = loop[j * 2];
    const yj = loop[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Convex hull of a point list, counter-clockwise. */
function convexHull(points: number[]): Loop {
  const order: number[] = [];
  for (let i = 0; i < points.length / 2; i++) order.push(i);
  order.sort((a, b) => points[a * 2] - points[b * 2] || points[a * 2 + 1] - points[b * 2 + 1]);
  const cross = (o: number, a: number, b: number): number =>
    (points[a * 2] - points[o * 2]) * (points[b * 2 + 1] - points[o * 2 + 1]) -
    (points[a * 2 + 1] - points[o * 2 + 1]) * (points[b * 2] - points[o * 2]);
  const lower: number[] = [];
  const upper: number[] = [];
  for (const i of order) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop();
    lower.push(i);
  }
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop();
    upper.push(i);
  }
  const out: number[] = [];
  for (const i of lower) out.push(points[i * 2], points[i * 2 + 1]);
  for (let k = upper.length - 2; k >= 1; k--) out.push(points[upper[k] * 2], points[upper[k] * 2 + 1]);
  return Float64Array.from(out);
}

/** A convex, counter-clockwise loop grown by `distance`, with round corners. */
function offsetRound(hull: Loop, distance: number): Loop {
  const n = hull.length / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    const next = (i + 1) % n;
    const px = hull[i * 2];
    const py = hull[i * 2 + 1];
    const l1 = Math.hypot(px - hull[prev * 2], py - hull[prev * 2 + 1]) || 1;
    const l2 = Math.hypot(hull[next * 2] - px, hull[next * 2 + 1] - py) || 1;
    // Outside of a counter-clockwise loop is on the right of the direction of travel:
    // the right normal of (dx, dy) is (dy, -dx).
    const before = Math.atan2(-(px - hull[prev * 2]) / l1, (py - hull[prev * 2 + 1]) / l1);
    const after = Math.atan2(-(hull[next * 2] - px) / l2, (hull[next * 2 + 1] - py) / l2);
    let sweep = after - before;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep <= -Math.PI) sweep += Math.PI * 2;
    const steps = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
    for (let k = 0; k < steps; k++) {
      const a = before + (sweep * k) / steps;
      out.push(px + Math.cos(a) * distance, py + Math.sin(a) * distance);
    }
  }
  const ring = Float64Array.from(out);
  return simplify(ring, OUTLINE_TOLERANCE) ?? ring;
}

/* ---------- Layers ---------- */

function reverseLoop(loop: Loop): Loop {
  const n = loop.length / 2;
  const out = new Float64Array(loop.length);
  for (let i = 0; i < n; i++) {
    out[(n - 1 - i) * 2] = loop[i * 2];
    out[(n - 1 - i) * 2 + 1] = loop[i * 2 + 1];
  }
  return out;
}

/**
 * Sort a layer's loops big to small and work out which are holes: a loop inside an odd
 * number of others is a hole. Outer loops end up counter-clockwise, holes clockwise,
 * so the material is on the left of all of them.
 */
function orient(loops: Loop[]): Loop[] {
  loops.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  const oriented: Loop[] = [];
  for (let i = 0; i < loops.length; i++) {
    let depth = 0;
    for (let j = 0; j < i; j++) {
      if (contains(loops[j], loops[i][0], loops[i][1])) depth++;
    }
    const isHole = depth % 2 === 1;
    const area = signedArea(loops[i]);
    oriented.push(isHole === area > 0 ? reverseLoop(loops[i]) : loops[i]);
  }
  return oriented;
}

/**
 * `count` perimeter rings per surface, outermost first. The first ring sits half a road
 * width inside the surface. Also returns, per contour, its innermost ring: the infill
 * boundary.
 */
function perimeters(loops: Loop[], width: number, count: number): { rings: Loop[]; innermost: Loop[] } {
  const dense = loops.map((loop) => resample(loop, 0.4));
  const rings: Loop[] = [];
  const innermost: Loop[] = [];
  for (let k = 0; k < count; k++) {
    for (let i = 0; i < dense.length; i++) {
      const ring = offset(dense[i], width * (k + 0.5));
      if (!ring) continue;
      rings.push(ring);
      innermost[i] = ring;
    }
  }
  return { rings, innermost };
}

/**
 * Straight lines inside `loops`, `spacing` apart at `angle` radians, staggered by
 * `shift` along the lines' normal. Returns each line as [x0, y0, x1, y1].
 */
function fillLines(loops: Loop[], angle: number, spacing: number, shift: number): Loop[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const edges: number[] = []; // ex0, ey0, ex1, ey1 per edge, in the frame where lines are horizontal
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const loop of loops) {
    const n = loop.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = loop[i * 2] * cos + loop[i * 2 + 1] * sin;
      const ay = -loop[i * 2] * sin + loop[i * 2 + 1] * cos;
      const bx = loop[j * 2] * cos + loop[j * 2 + 1] * sin;
      const by = -loop[j * 2] * sin + loop[j * 2 + 1] * cos;
      edges.push(ax, ay, bx, by);
      yMin = Math.min(yMin, ay, by);
      yMax = Math.max(yMax, ay, by);
    }
  }
  const lines: Loop[] = [];
  if (edges.length === 0 || yMax - yMin < spacing) return lines;

  const minLength = Math.max(0.3, spacing * 0.25);
  const crossings: number[] = [];
  const order: number[] = [];
  for (let k = 0; (k + 0.5) * spacing + shift <= yMax - yMin; k++) {
    const y = yMin + (k + 0.5) * spacing + shift;
    crossings.length = 0;
    for (let e = 0; e < edges.length; e += 4) {
      const y0 = edges[e + 1];
      const y1 = edges[e + 3];
      // Half-open rule: an edge owns its lower end, so a vertex is never counted twice.
      if ((y0 <= y && y < y1) || (y1 <= y && y < y0)) {
        const t = (y - y0) / (y1 - y0);
        crossings.push(edges[e] + (edges[e + 2] - edges[e]) * t, y1 > y0 ? 1 : -1);
      }
    }
    if (crossings.length < 4) continue;
    order.length = 0;
    for (let c = 0; c < crossings.length; c += 2) order.push(c);
    order.sort((a, b) => crossings[a] - crossings[b]);

    // Walk the crossings keeping the winding number: material where it is not zero.
    let winding = 0;
    let start = 0;
    for (const c of order) {
      const wasInside = winding !== 0;
      winding += crossings[c + 1];
      if (!wasInside && winding !== 0) start = crossings[c];
      else if (wasInside && winding === 0 && crossings[c] - start >= minLength) {
        lines.push(Float64Array.of(start * cos - y * sin, start * sin + y * cos, crossings[c] * cos - y * sin, crossings[c] * sin + y * cos));
      }
    }
  }
  return lines;
}

/* ---------- Toolpath ---------- */

/** An extrusion waiting to be printed: a closed ring or an open polyline. */
interface Path {
  kind: MoveKind;
  points: Float64Array;
  closed: boolean;
}

/** Where the head is, and whether the filament is pulled back. */
interface Head {
  x: number;
  y: number;
  retracted: boolean;
}

/** Grows the flat arrays of a Toolpath. */
class ToolpathBuilder {
  readonly kind: number[] = [];
  readonly layer: number[] = [];
  readonly fromX: number[] = [];
  readonly fromY: number[] = [];
  readonly toX: number[] = [];
  readonly toY: number[] = [];
  readonly length: number[] = [];
  readonly extrude: number[] = [];
  readonly feed: number[] = [];
  readonly retract: number[] = [];
  private readonly layerHeight: number;

  constructor(layerHeight: number) {
    this.layerHeight = layerHeight;
  }

  get size(): number {
    return this.kind.length;
  }

  /** One move. `width` is the road width; travel moves pass a length of 0 for the extrusion. */
  push(kind: MoveKind, layer: number, fromX: number, fromY: number, toX: number, toY: number, length: number, width: number, feed: number, retract: number): void {
    this.kind.push(kind);
    this.layer.push(layer);
    this.fromX.push(fromX);
    this.fromY.push(fromY);
    this.toX.push(toX);
    this.toY.push(toY);
    this.length.push(Math.hypot(toX - fromX, toY - fromY));
    this.extrude.push(width > 0 ? (length * this.layerHeight * width) / FILAMENT_AREA : 0);
    this.feed.push(feed);
    this.retract.push(retract);
  }
}

/** Start a path where it comes closest to the head: rings rotate, open paths may reverse. */
function orderPath(path: Path, x: number, y: number): Float64Array {
  const points = path.points;
  const n = points.length / 2;
  if (!path.closed) {
    const toLast = Math.hypot(points[(n - 1) * 2] - x, points[(n - 1) * 2 + 1] - y);
    const toFirst = Math.hypot(points[0] - x, points[1] - y);
    return toLast < toFirst ? Float64Array.of(points[(n - 1) * 2], points[(n - 1) * 2 + 1], points[0], points[1]) : points;
  }
  let at = 0;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const square = (points[i * 2] - x) ** 2 + (points[i * 2 + 1] - y) ** 2;
    if (square < best) {
      best = square;
      at = i;
    }
  }
  if (at === 0) return points;
  const out = new Float64Array(points.length);
  for (let i = 0; i < n; i++) {
    const source = (at + i) % n;
    out[i * 2] = points[source * 2];
    out[i * 2 + 1] = points[source * 2 + 1];
  }
  return out;
}

/** Distance from the head to the nearest end of a path. */
function distanceToPath(path: Path, x: number, y: number): number {
  const points = path.points;
  const n = points.length / 2;
  if (!path.closed) {
    return Math.min(Math.hypot(points[0] - x, points[1] - y), Math.hypot(points[(n - 1) * 2] - x, points[(n - 1) * 2 + 1] - y));
  }
  let best = Infinity;
  for (let i = 0; i < n; i++) best = Math.min(best, Math.hypot(points[i * 2] - x, points[i * 2 + 1] - y));
  return best;
}

/** Print a group of paths, always hopping to the nearest one that is left. */
function emit(paths: Path[], head: Head, builder: ToolpathBuilder, layer: number, width: number, feedOf: (kind: MoveKind) => number, travelFeed: number): void {
  const left = paths.map(() => true);
  for (let done = 0; done < paths.length; done++) {
    let index = -1;
    let best = Infinity;
    for (let i = 0; i < paths.length; i++) {
      if (!left[i]) continue;
      const distance = distanceToPath(paths[i], head.x, head.y);
      if (distance < best) {
        best = distance;
        index = i;
      }
    }
    left[index] = false;
    const path = paths[index];
    const points = orderPath(path, head.x, head.y);
    const startX = points[0];
    const startY = points[1];
    const travel = Math.hypot(startX - head.x, startY - head.y);

    if (travel > POINT_EPSILON) {
      // Long hops pull the filament back so it does not string across the print.
      const retract = travel > 2 ? MOTION.retractLength : 0;
      builder.push(path.kind, layer, head.x, head.y, startX, startY, 0, 0, travelFeed, retract);
      head.retracted = retract > 0;
    }
    const prime = head.retracted ? -MOTION.retractLength : 0;
    head.retracted = false;

    const n = points.length / 2;
    const last = path.closed ? n : n - 1;
    let px = startX;
    let py = startY;
    for (let i = 1; i <= last; i++) {
      const j = i % n;
      const qx = points[j * 2];
      const qy = points[j * 2 + 1];
      const length = Math.hypot(qx - px, qy - py);
      if (length > POINT_EPSILON) builder.push(path.kind, layer, px, py, qx, qy, length, width, feedOf(path.kind), i === 1 ? prime : 0);
      px = qx;
      py = qy;
    }
    head.x = px;
    head.y = py;
  }
}

/**
 * Slice a watertight mesh, centred on the bed, into the toolpath a printer follows:
 * prime line, skirt, then perimeters and infill for every layer.
 */
export function sliceMesh(mesh: SliceMesh, settings: SliceSettings, modelId: string): Toolpath {
  const h = settings.layerHeight;
  const p = mesh.positions;
  const idx = mesh.indices;
  const corner = (t: number, k: number): number => (idx ? idx[t * 3 + k] * 3 : t * 9 + k * 3);
  const triCount = idx ? idx.length / 3 : p.length / 9;

  let zMax = 0;
  for (let i = 2; i < p.length; i += 3) zMax = Math.max(zMax, p[i]);
  const layerCount = Math.max(1, Math.round(zMax / h));

  // Bucket the triangles by the layers they span, so each layer only tests a few.
  const bucketStart = new Int32Array(layerCount + 1);
  const firstLayer = new Int32Array(triCount);
  const lastLayer = new Int32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = p[corner(t, 0) + 2];
    const b = p[corner(t, 1) + 2];
    const c = p[corner(t, 2) + 2];
    const low = Math.min(a, b, c);
    const high = Math.max(a, b, c);
    if (high - low < 1e-9) {
      firstLayer[t] = 1;
      lastLayer[t] = 0;
      continue;
    }
    const from = Math.max(0, Math.min(layerCount - 1, Math.floor(low / h)));
    const to = Math.max(0, Math.min(layerCount - 1, Math.floor((high - 1e-9) / h)));
    firstLayer[t] = from;
    lastLayer[t] = to;
    for (let i = from; i <= to; i++) bucketStart[i + 1]++;
  }
  for (let i = 0; i < layerCount; i++) bucketStart[i + 1] += bucketStart[i];
  const cursor = bucketStart.slice();
  const bucketTris = new Int32Array(bucketStart[layerCount]);
  for (let t = 0; t < triCount; t++) {
    for (let i = firstLayer[t]; i <= lastLayer[t]; i++) bucketTris[cursor[i]++] = t;
  }

  const builder = new ToolpathBuilder(h);
  const head: Head = { x: 12, y: 40, retracted: false };
  const segments: Segments = { x0: [], y0: [], x1: [], y1: [] };
  const layers: LayerInfo[] = [];
  let introMoves = 0;

  for (let i = 0; i < layerCount; i++) {
    const layerFirst = builder.size;
    const solid = i < settings.firstLayers || i >= layerCount - settings.topLayers;
    const width = i === 0 ? settings.firstLayerWidth : settings.extrusionWidth;
    const feedOf = (kind: MoveKind): number => {
      if (kind === MOVE_KIND.prime) return settings.feed.prime;
      if (i === 0) return settings.feed.firstLayer;
      return kind === MOVE_KIND.infill ? settings.feed.infill : settings.feed.perimeter;
    };

    segments.x0.length = 0;
    segments.y0.length = 0;
    segments.x1.length = 0;
    segments.y1.length = 0;
    const from = bucketStart[i];
    const to = bucketStart[i + 1];
    cutLayer(mesh, bucketTris, from, to, (i + 0.5) * h, segments);
    const contours = orient(chainLoops(segments));
    if (contours.length === 0) {
      layers.push({ index: i, z: (i + 1) * h, firstMove: layerFirst, moveCount: 0, solid });
      continue;
    }

    if (i === 0) {
      // Two slow passes along the left edge of the bed clean and prime the nozzle (bed coordinates).
      const prime = MOVE_KIND.prime;
      const paths: Path[] = [
        { kind: prime, closed: false, points: Float64Array.of(12, 40, 12, 190) },
        { kind: prime, closed: false, points: Float64Array.of(13.2, 190, 13.2, 40) },
      ];
      // The skirt is the hull of the first layer grown outward, with round corners.
      const outline: number[] = [];
      for (const loop of contours) {
        if (signedArea(loop) > 0) for (let k = 0; k < loop.length; k++) outline.push(loop[k]);
      }
      const hull = convexHull(outline);
      for (let k = 0; hull.length >= 6 && k < settings.skirtLoops; k++) {
        paths.push({ kind: MOVE_KIND.skirt, closed: true, points: offsetRound(hull, settings.skirtDistance + k * settings.extrusionWidth) });
      }
      emit(paths, head, builder, i, width, feedOf, settings.feed.travel);
      introMoves = builder.size;
    }

    const walls = perimeters(contours, settings.extrusionWidth, settings.perimeters);
    const rings: Path[] = walls.rings.map((ring) => ({ kind: MOVE_KIND.perimeter, points: ring, closed: true }));
    emit(rings, head, builder, i, width, feedOf, settings.feed.travel);

    // Infill fills what is left inside the innermost perimeter of every wall.
    const boundary = walls.innermost.filter((ring) => ring !== undefined);
    if (boundary.length > 0) {
      const spacing = solid ? settings.solidSpacing : settings.infillSpacing;
      const angle = (i % 2 === 0 ? 45 : 135) * (Math.PI / 180);
      const lines = fillLines(boundary, angle, spacing, ((i * 0.618) % 1) * spacing);
      emit(
        lines.map((line) => ({ kind: MOVE_KIND.infill, points: line, closed: false })),
        head,
        builder,
        i,
        width,
        feedOf,
        settings.feed.travel,
      );
    }
    layers.push({ index: i, z: (i + 1) * h, firstMove: layerFirst, moveCount: builder.size - layerFirst, solid });
  }

  const moveCount = builder.size;
  const bounds: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const extrudedBefore = new Uint32Array(moveCount + 1);
  let extrudingMoves = 0;
  let filamentMm = 0;
  for (let m = 0; m < moveCount; m++) {
    extrudedBefore[m] = extrudingMoves;
    const extrude = builder.extrude[m];
    if (extrude <= 0) continue;
    extrudingMoves++;
    filamentMm += extrude;
    if (builder.kind[m] === MOVE_KIND.perimeter || builder.kind[m] === MOVE_KIND.infill) {
      bounds.minX = Math.min(bounds.minX, builder.fromX[m], builder.toX[m]);
      bounds.minY = Math.min(bounds.minY, builder.fromY[m], builder.toY[m]);
      bounds.maxX = Math.max(bounds.maxX, builder.fromX[m], builder.toX[m]);
      bounds.maxY = Math.max(bounds.maxY, builder.fromY[m], builder.toY[m]);
    }
  }
  extrudedBefore[moveCount] = extrudingMoves;

  return {
    modelId,
    layerHeight: h,
    extrusionWidth: settings.extrusionWidth,
    layerCount,
    moveCount,
    kind: Uint8Array.from(builder.kind),
    layer: Uint16Array.from(builder.layer),
    fromX: Float32Array.from(builder.fromX),
    fromY: Float32Array.from(builder.fromY),
    toX: Float32Array.from(builder.toX),
    toY: Float32Array.from(builder.toY),
    length: Float32Array.from(builder.length),
    extrude: Float32Array.from(builder.extrude),
    feed: Float32Array.from(builder.feed),
    retract: Float32Array.from(builder.retract),
    layers,
    introMoves,
    bounds,
    height: zMax,
    filamentMm,
    extrudingMoves,
    extrudedBefore,
  };
}
