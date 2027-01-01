import { COVER_CELL, FINE_CELL, type Cover, type HeightField } from '../scene/heightField.ts';

/** The terrain's cell size. Cells are global (multiples of 10 m from the origin), which lines up with the 500 m tile grid. */
const CELL = 10;
const MIN_AREA = 0.01; // m²; smaller pieces are slivers from an edge on a grid line
const MIN_SEAM_AREA = 1e-5; // and where a ramp's edge cuts them
const MIN_FINE_AREA = 0.0002; // the same under a tunnel's cover, where the cells and the pieces are smaller

/** A point as east, north. */
export type P = [x: number, n: number];

const area = (poly: P[]): number => {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** Drops points that repeat their neighbour, which clipping emits when an edge runs along the clip line. */
function dedupe(poly: P[]): P[] {
  const out = poly.filter((p, i) => {
    const q = poly[(i + poly.length - 1) % poly.length];
    return Math.abs(p[0] - q[0]) > 1e-9 || Math.abs(p[1] - q[1]) > 1e-9;
  });
  return out;
}

/** Sutherland–Hodgman against one half-plane: keeps the points where f(p) ≥ 0. Keeps the winding. */
export function clip(poly: P[], f: (p: P) => number): P[] {
  const out: P[] = [];
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k], b = poly[(k + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) {
      const t = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * Cuts a triangle (or any convex polygon) along the terrain's 10 m cells and their south-west to north-east diagonals, the
 * split TN-49's mesh and heightAt use. Emits the pieces, one per (cell, half), each convex and inside one ground triangle, in
 * the input's winding. Under a tunnel's cover the mesh is finer: `step` is then 2.5 m.
 */
export function cutToCells(tri: P[], emit: (piece: P[]) => void, step = CELL): void {
  const xs = tri.map(p => p[0]), ns = tri.map(p => p[1]);
  const maxX = Math.max(...xs), maxN = Math.max(...ns), minN = Math.min(...ns);
  for (let i = Math.floor(Math.min(...xs) / step); i * step < maxX; i++) {
    for (let j = Math.floor(minN / step); j * step < maxN; j++) {
      const x0 = i * step, n0 = j * step;
      let cell = clip(tri, p => p[0] - x0);
      cell = clip(cell, p => x0 + step - p[0]);
      cell = clip(cell, p => p[1] - n0);
      cell = clip(cell, p => n0 + step - p[1]);
      if (cell.length < 3) continue;
      // The diagonal from (x0, n0) to (x0 + step, n0 + step): side 1 is the south-east half, -1 the north-west.
      for (const side of [1, -1]) {
        const half = dedupe(clip(cell, p => side * ((p[0] - x0) - (p[1] - n0))));
        if (half.length >= 3 && Math.abs(area(half)) > (step < CELL ? MIN_FINE_AREA : MIN_AREA)) emit(half);
      }
    }
  }
}

/**
 * Cuts a convex piece to the finer cells the ground has under covers: 2.5 m, and 1.25 m where one of them needs it.
 * Emits every piece with the covers that heightAt looks at there.
 */
export function cutToCover(piece: P[], emit: (piece: P[], covers: Cover[]) => void, field: Pick<HeightField, 'coversIn'>): void {
  cutToCells(piece, half => {
    // The cell the piece is in, not the piece's own bounds: heightAt decides per cell.
    let x = 0, n = 0;
    for (const p of half) { x += p[0] / half.length; n += p[1] / half.length; }
    const x0 = Math.floor(x / COVER_CELL) * COVER_CELL, n0 = Math.floor(n / COVER_CELL) * COVER_CELL;
    const covers = field.coversIn(x0, -n0 - COVER_CELL, x0 + COVER_CELL, -n0);
    if (covers.some(c => c.fine)) cutToCells(half, fine => emit(fine, covers), FINE_CELL);
    else emit(half, covers);
  }, COVER_CELL);
}

/**
 * Cuts a small convex piece where a tunnel makes the ground step: along the portals that cross it and around the ramps in
 * front of them. Emits every part with its center: the hint that tells heightAt which side its corners belong to.
 */
export function splitAtSeams(piece: P[], covers: Cover[], emit: (piece: P[], center: { x: number; z: number }) => void): void {
  let parts = [piece];
  for (const { portals } of covers) {
    for (const portal of portals) {
      const along = ([x, n]: P) => (x - portal.x) * portal.dx + (-n - portal.z) * portal.dz;
      const across = ([x, n]: P) => (x - portal.x) * portal.dz - (-n - portal.z) * portal.dx;
      parts = parts.flatMap(part => {
        if (part.every(p => across(p) > portal.reach) || part.every(p => across(p) < -portal.reach)) return [part];
        if (part.every(p => along(p) >= -1e-6) || part.every(p => along(p) <= 1e-6)) return [part];
        return [dedupe(clip(part, along)), dedupe(clip(part, p => -along(p)))].filter(half => half.length >= 3);
      });
    }
  }
  // Most ramps and cores under a cover are nowhere near this small piece: its bounds rule them out without cutting.
  let minX = Infinity, maxX = -Infinity, minN = Infinity, maxN = -Infinity;
  for (const [x, n] of piece) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minN = Math.min(minN, n); maxN = Math.max(maxN, n); }
  const apart = (corners: P[]) => corners.every(p => p[0] <= minX) || corners.every(p => p[0] >= maxX)
    || corners.every(p => p[1] <= minN) || corners.every(p => p[1] >= maxN);
  const splitAll = (corners: P[]) => { if (!apart(corners)) parts = parts.flatMap(part => splitAtPiece(part, corners)); };
  for (const { ramps } of covers) for (const [a, b, c] of ramps) splitAll([[a.x, -a.z], [b.x, -b.z], [c.x, -c.z]]);
  if (covers.some(c => c.cut)) { // the ground steps around a fill's core only where a cut meets it
    for (const { holds } of covers) for (const hold of holds ?? []) splitAll(hold.map(([x, z]): P => [x, -z]));
  }
  for (const part of parts) {
    let x = 0, n = 0;
    for (const p of part) { x += p[0]; n += p[1]; }
    emit(part, { x: x / part.length, z: -n / part.length });
  }
}

/** The part of a convex piece on another one (a ramp's triangle, a fill's core), and the convex parts around it. */
function splitAtPiece(piece: P[], corners: P[]): P[][] {
  const xs = corners.map(p => p[0]), ns = corners.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minN = Math.min(...ns), maxN = Math.max(...ns);
  if (piece.every(p => p[0] <= minX) || piece.every(p => p[0] >= maxX)
    || piece.every(p => p[1] <= minN) || piece.every(p => p[1] >= maxN)) return [piece];
  if (area(corners) < 0) corners = [...corners].reverse();
  const out: P[][] = [];
  let inside = piece;
  for (let k = 0; k < corners.length; k++) {
    const a = corners[k], b = corners[(k + 1) % corners.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const within = (p: P) => ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / length;
    const rest = dedupe(clip(inside, p => -within(p)));
    if (rest.length >= 3 && Math.abs(area(rest)) > MIN_SEAM_AREA) out.push(rest);
    inside = dedupe(clip(inside, within));
    if (inside.length < 3 || Math.abs(area(inside)) <= MIN_SEAM_AREA) return out.length > 1 ? [piece] : out.length ? out : [piece];
  }
  return [...out, inside];
}

export interface Draped {
  /** x, y, z per vertex, three vertices per triangle. */
  position: number[];
  /** The terrain's normal at each vertex; empty for paint, which isn't shaded. */
  normal: number[];
}

/**
 * Lays world triangles (x, any, z triples; z = -north) on the terrain: each is cut to the ground triangles it covers
 * and every corner is lifted to heightAt + lift, with the terrain's normal there. Pieces keep the input winding.
 */
export function drapeTriangles(flat: ArrayLike<number>, field: HeightField, lift = 0): Draped {
  const triangles: P[][] = [];
  for (let k = 0; k + 8 < flat.length; k += 9) triangles.push([[flat[k], -flat[k + 2]], [flat[k + 3], -flat[k + 5]], [flat[k + 6], -flat[k + 8]]]);
  return drapePolygons(triangles, field, lift);
}

/** Lays convex polygons on the terrain, like drapeTriangles. `shaded` off leaves out the normals. */
export function drapePolygons(polygons: P[][], field: HeightField, lift = 0, shaded = true): Draped {
  const position: number[] = [], normal: number[] = [];
  const n = { x: 0, y: 1, z: 0 };
  for (const polygon of polygons) {
    const lay = (piece: P[], side?: { x: number; z: number }) => {
      // Each corner of the convex piece is lifted once; the piece is fanned from its first point.
      const m = piece.length, ys = new Array<number>(m), ns = new Array<number>(m * 3);
      for (let c = 0; c < m; c++) {
        const x = piece[c][0], z = -piece[c][1];
        ys[c] = field.heightAt(x, z, side) + lift;
        if (!shaded) continue;
        field.normalAt(x, z, n, side);
        ns[c * 3] = n.x; ns[c * 3 + 1] = n.y; ns[c * 3 + 2] = n.z;
      }
      const put = (c: number) => {
        position.push(piece[c][0], ys[c], -piece[c][1]);
        if (shaded) normal.push(ns[c * 3], ns[c * 3 + 1], ns[c * 3 + 2]);
      };
      for (let c = 1; c + 1 < m; c++) { put(0); put(c); put(c + 1); }
    };
    cutToCells(polygon, piece => {
      const xs = piece.map(p => p[0]), ns = piece.map(p => p[1]);
      const covers = field.coversIn(Math.min(...xs), -Math.max(...ns), Math.max(...xs), -Math.min(...ns));
      if (!covers.length) lay(piece);
      else cutToCover(piece, (fine, near) => splitAtSeams(fine, near, lay), field);
    });
  }
  return { position, normal };
}
