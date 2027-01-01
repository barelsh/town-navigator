/**
 * Where an on-road overlay (the junction overlay, turn arrows, the route line) sits. A number is one flat height, as
 * before TN-51. A function gives the height at a point: the road or ground there plus the overlay's own offset. `nearY` is
 * the height of the previous point of the path, which picks the deck over the valley or the road below it.
 */
export type Lift = (x: number, z: number, nearY?: number) => number;
export type Height = number | Lift;

/** The height at each point of a path; a function chains `nearY` from one point to the next. */
export function heightsAlong(path: ReadonlyArray<{ x: number; z: number }>, height: Height): number[] {
  if (typeof height === 'number') return path.map(() => height);
  let near: number | undefined;
  return path.map(p => (near = height(p.x, p.z, near)));
}

/** A path with a point at least every `step` meters, for a ribbon that bends with the ground. Points in between get their own `along`. */
export function densify<P extends { x: number; z: number; along?: number }>(path: P[], step: number): P[] {
  const out: P[] = [];
  for (let i = 0; i < path.length; i++) {
    out.push(path[i]);
    if (i + 1 >= path.length) break;
    const a = path[i], b = path[i + 1];
    const pieces = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step);
    for (let k = 1; k < pieces; k++) {
      const p = { ...a, x: a.x + (b.x - a.x) * k / pieces, z: a.z + (b.z - a.z) * k / pieces };
      if (a.along !== undefined && b.along !== undefined) p.along = a.along + (b.along - a.along) * k / pieces;
      out.push(p);
    }
  }
  return out;
}
