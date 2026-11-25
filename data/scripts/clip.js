// Clipping of rings, polygons and lines to an axis-aligned rectangle [minX, minY, maxX, maxY].
// Shared by the normalizer (clip to the ground) and the tiler (clip areas at tile borders).

const round = (value) => Math.round(value * 100) / 100; // 1 cm

const atX = ([ax, ay], [bx, by], x) => [x, ay + ((by - ay) * (x - ax)) / (bx - ax)];
const atY = ([ax, ay], [bx, by], y) => [ax + ((bx - ax) * (y - ay)) / (by - ay), y];

/** Absolute area of a ring ([x, y][], closed or not). */
function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    sum += ax * by - bx * ay;
  }
  return Math.abs(sum) / 2;
}

/** Clips a closed ring ([x, y][], first == last) to the rectangle. Returns a closed ring or null. */
function clipRing(ring, [minX, minY, maxX, maxY]) {
  let points = ring.slice(0, -1);
  const edges = [
    [(p) => p[0] >= minX, (a, b) => atX(a, b, minX)],
    [(p) => p[0] <= maxX, (a, b) => atX(a, b, maxX)],
    [(p) => p[1] >= minY, (a, b) => atY(a, b, minY)],
    [(p) => p[1] <= maxY, (a, b) => atY(a, b, maxY)],
  ];
  for (const [inside, cross] of edges) {
    const out = [];
    points.forEach((b, i) => {
      const a = points[(i + points.length - 1) % points.length];
      if (inside(b)) {
        if (!inside(a)) out.push(cross(a, b));
        out.push(b);
      } else if (inside(a)) {
        out.push(cross(a, b));
      }
    });
    points = out;
    if (points.length < 3) return null;
  }
  const rounded = points.map(([x, y]) => [round(x), round(y)]);
  return [...rounded, rounded[0]];
}

/** Polygon rings (outer first, then holes) -> clipped rings, or null when the outer ring is gone. */
function clipPolygon([outer, ...holes], rect) {
  const clipped = clipRing(outer, rect);
  if (!clipped || ringArea(clipped) < 1) return null;
  return [clipped, ...holes.map((hole) => clipRing(hole, rect)).filter(Boolean)];
}

/** Clips a polyline to the rectangle. Returns the pieces inside it, each with 2+ positions. */
function clipLine(coords, [minX, minY, maxX, maxY]) {
  const pieces = [];
  let current = null;
  for (let i = 1; i < coords.length; i++) {
    const [ax, ay] = coords[i - 1];
    const [bx, by] = coords[i];
    // Liang-Barsky: the part of the segment with t in [t0, t1] lies inside.
    let t0 = 0;
    let t1 = 1;
    const dx = bx - ax;
    const dy = by - ay;
    let visible = true;
    for (const [p, q] of [[-dx, ax - minX], [dx, maxX - ax], [-dy, ay - minY], [dy, maxY - ay]]) {
      if (p === 0) {
        if (q < 0) visible = false;
      } else {
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
    }
    if (!visible || t0 > t1) {
      current = null;
      continue;
    }
    const start = t0 === 0 ? [ax, ay] : [round(ax + dx * t0), round(ay + dy * t0)];
    const end = t1 === 1 ? [bx, by] : [round(ax + dx * t1), round(ay + dy * t1)];
    if (!current) {
      current = [start];
      pieces.push(current);
    }
    current.push(end);
    if (t1 < 1) current = null; // left the rectangle
  }
  return pieces.filter((piece) => piece.length >= 2);
}

const boundsOf = (ring) => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
};

module.exports = { clipRing, clipPolygon, clipLine, ringArea, boundsOf };
