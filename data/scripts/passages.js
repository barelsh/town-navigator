// Passages through buildings (TN-60). A tunnel way that runs mostly under one building is not underground: it is an
// opening through that building at ground level. The tiler stamps `@passage` on both features:
//   on the way:      the building's id,
//   on the building: "<half> <clear> x0 y0 x1 y1 …": half the opening's width, its clear height, and the way's points.

const { gradeKind } = require('./grade.js');
const { styleOf } = require('./earthworks.js');

const PASSAGE_TAG = '@passage';
const PASSAGE_SHARE = 0.6;        // of a tunnel's length under one building
const SIDE = 0.5;                 // meters between the road's edge and the wall
const CLEAR = { road: 4, path: 2.5 }; // meters

const inRing = ([x, y], ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};

/**
 * How often the line meets the ring. The line reaches 1 m on past its ends, which may lie exactly on the wall.
 * Same rule as carveFootprint in client/src/town/passages.ts, which needs one way in and one way out.
 */
function ringCuts(line, ring) {
  const cuts = [];
  let travelled = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [px, py] = line[i], length = Math.hypot(line[i + 1][0] - px, line[i + 1][1] - py);
    if (length === 0) continue;
    const dx = (line[i + 1][0] - px) / length, dy = (line[i + 1][1] - py) / length;
    for (let k = 0; k + 1 < ring.length; k++) { // GeoJSON rings repeat their first point
      const [ax, ay] = ring[k], ex = ring[k + 1][0] - ax, ey = ring[k + 1][1] - ay;
      const det = dx * ey - dy * ex;
      if (Math.abs(det) < 1e-9) continue;
      const t = ((ax - px) * ey - (ay - py) * ex) / det, u = ((ax - px) * dy - (ay - py) * dx) / det;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      if (t >= (i === 0 ? -1 : 0) && t <= length + (i + 2 === line.length ? 1 : 0)) cuts.push(travelled + t);
    }
    travelled += length;
  }
  return cuts.sort((a, b) => a - b).filter((s, k, all) => k === 0 || s - all[k - 1] > 0.05).length;
}

/**
 * The tunnels that are really passages through a building: Map(way id -> building id). A tunnel that runs under a
 * building but can't be cut through it (a courtyard, or not once in and once out) goes to `skipped` and stays a tunnel.
 */
function findPassages(features, skipped = []) {
  const buildings = features.filter((f) => f.properties?.building && f.geometry?.type === 'Polygon');
  const found = new Map();
  for (const f of features) {
    if (f.geometry?.type !== 'LineString' || gradeKind(f.properties) !== 'tunnel') continue;
    const c = f.geometry.coordinates, points = [];
    for (let i = 1; i < c.length; i++) {
      const [a, b] = [c[i - 1], c[i]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5);
      for (let k = 0; k < n; k++) points.push([a[0] + ((b[0] - a[0]) * (k + 0.5)) / n, a[1] + ((b[1] - a[1]) * (k + 0.5)) / n]);
    }
    for (const b of buildings) {
      const share = points.filter((p) => inRing(p, b.geometry.coordinates[0])).length / points.length;
      if (share < PASSAGE_SHARE || [...found.values()].includes(b.id)) continue;
      if (styleOf(f.properties) && b.geometry.coordinates.length === 1 && ringCuts(c, b.geometry.coordinates[0]) === 2) found.set(f.id, b.id);
      else skipped.push(f.id);
      break;
    }
  }
  return found;
}

/** Finds the passages and writes `@passage` on their ways and buildings, in place. */
function stampPassages(features) {
  const skipped = [];
  const passages = findPassages(features, skipped);
  const byId = new Map(features.map((f) => [f.id, f]));
  for (const [wayId, buildingId] of passages) {
    const way = byId.get(wayId), building = byId.get(buildingId);
    const { kind, width } = styleOf(way.properties);
    way.properties = { ...way.properties, [PASSAGE_TAG]: buildingId };
    building.properties = {
      ...building.properties,
      [PASSAGE_TAG]: [width / 2 + SIDE, CLEAR[kind], ...way.geometry.coordinates.flat()].join(' '),
    };
  }
  return { passages, skipped };
}

module.exports = { PASSAGE_TAG, findPassages, stampPassages };
