import type { HeightField } from '../scene/heightField.ts';

/** The terrain's cell size. Cells are global (multiples of 10 m from the origin), which lines up with the 500 m tile grid. */
const CELL = 10;
const MIN_AREA = 0.01; // m²; smaller pieces are slivers from an edge on a grid line

/** A point as east, north. */
type P = [x: number, n: number];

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
function clip(poly: P[], f: (p: P) => number): P[] {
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
 * Cuts a triangle along the terrain's 10 m cells and their south-west to north-east diagonals, the split TN-49's mesh and
 * heightAt use. Emits the pieces, one per (cell, half), each convex and inside one ground triangle, in the triangle's winding.
 */
export function cutToCells(tri: [P, P, P], emit: (piece: P[]) => void): void {
  const xs = tri.map(p => p[0]), ns = tri.map(p => p[1]);
  const maxX = Math.max(...xs), maxN = Math.max(...ns), minN = Math.min(...ns);
  for (let i = Math.floor(Math.min(...xs) / CELL); i * CELL < maxX; i++) {
    for (let j = Math.floor(minN / CELL); j * CELL < maxN; j++) {
      const x0 = i * CELL, n0 = j * CELL;
      let cell = clip(tri, p => p[0] - x0);
      cell = clip(cell, p => x0 + CELL - p[0]);
      cell = clip(cell, p => p[1] - n0);
      cell = clip(cell, p => n0 + CELL - p[1]);
      if (cell.length < 3) continue;
      // The diagonal from (x0, n0) to (x0 + 10, n0 + 10): side 1 is the south-east half, -1 the north-west.
      for (const side of [1, -1]) {
        const half = dedupe(clip(cell, p => side * ((p[0] - x0) - (p[1] - n0))));
        if (half.length >= 3 && Math.abs(area(half)) > MIN_AREA) emit(half);
      }
    }
  }
}

export interface Draped {
  /** x, y, z per vertex, three vertices per triangle. */
  position: number[];
  /** The terrain's normal at each vertex. */
  normal: number[];
}

/**
 * Lays world triangles (x, any, z triples; z = -north) on the terrain: each is cut to the ground triangles it covers
 * and every corner is lifted to heightAt + lift, with the terrain's normal there. Pieces keep the input winding.
 */
export function drapeTriangles(flat: ArrayLike<number>, field: HeightField, lift = 0): Draped {
  const position: number[] = [], normal: number[] = [];
  const n = { x: 0, y: 1, z: 0 };
  for (let k = 0; k + 8 < flat.length; k += 9) {
    const tri: [P, P, P] = [[flat[k], -flat[k + 2]], [flat[k + 3], -flat[k + 5]], [flat[k + 6], -flat[k + 8]]];
    cutToCells(tri, piece => {
      // Each corner of the convex piece is lifted once; the piece is fanned from its first point.
      const m = piece.length, ys = new Array<number>(m), ns = new Array<number>(m * 3);
      for (let c = 0; c < m; c++) {
        const x = piece[c][0], z = -piece[c][1];
        ys[c] = field.heightAt(x, z) + lift;
        field.normalAt(x, z, n);
        ns[c * 3] = n.x; ns[c * 3 + 1] = n.y; ns[c * 3 + 2] = n.z;
      }
      const put = (c: number) => {
        position.push(piece[c][0], ys[c], -piece[c][1]);
        normal.push(ns[c * 3], ns[c * 3 + 1], ns[c * 3 + 2]);
      };
      for (let c = 1; c + 1 < m; c++) { put(0); put(c); put(c + 1); }
    });
  }
  return { position, normal };
}
