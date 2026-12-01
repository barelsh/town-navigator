// The anchor of a playground's playset (TN-47): the center and radius of the largest circle inside
// the polygon, and the direction of its longest outer edge. Positions are [x east, y north] meters.

const { boundsOf } = require('./clip.js');

const MIN_RADIUS = 1; // thinner than this has no room for a playset

const segmentDistance = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};

const inRing = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};

const round = (n) => Math.round(n * 100) / 100;

/** [x, y, radius, angle] of the largest circle inside a polygon ([outer, ...holes]), or undefined. */
function playsetAnchor(polygon) {
  const [outer, ...holes] = polygon;
  const [minX, minY, maxX, maxY] = boundsOf(outer);
  const inside = (x, y) => inRing(x, y, outer) && !holes.some((h) => inRing(x, y, h));
  const edge = (x, y) => {
    let best = Infinity;
    for (const r of polygon) {
      for (let i = 1; i < r.length; i++) best = Math.min(best, segmentDistance(x, y, r[i - 1][0], r[i - 1][1], r[i][0], r[i][1]));
    }
    return best;
  };
  let best = { x: 0, y: 0, r: -1 };
  const probe = (x, y) => {
    if (!inside(x, y)) return;
    const r = edge(x, y);
    if (r > best.r) best = { x, y, r };
  };
  let step = Math.max(maxX - minX, maxY - minY) / 20;
  for (let x = minX + step / 2; x < maxX; x += step) for (let y = minY + step / 2; y < maxY; y += step) probe(x, y);
  for (let k = 0; k < 12 && best.r >= 0; k++) { // halve the step around the best point
    step /= 2;
    const { x: bx, y: by } = best;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) probe(bx + i * step, by + j * step);
  }
  if (best.r < MIN_RADIUS) return undefined;
  let length = 0, angle = 0; // the longest outer edge sets the turn
  for (let i = 0; i < outer.length - 1; i++) {
    const dx = outer[i + 1][0] - outer[i][0], dy = outer[i + 1][1] - outer[i][1];
    if (Math.hypot(dx, dy) > length) { length = Math.hypot(dx, dy); angle = Math.atan2(dy, dx); }
  }
  return [round(best.x), round(best.y), round(best.r), Math.round(angle * 1000) / 1000];
}

/** The anchor of a Polygon or MultiPolygon geometry: the polygon with the largest radius wins. */
function bestAnchor(geometry) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  let best;
  for (const polygon of polygons) {
    const anchor = playsetAnchor(polygon);
    if (anchor && (!best || anchor[2] > best[2])) best = anchor;
  }
  return best;
}

module.exports = { playsetAnchor, bestAnchor };
