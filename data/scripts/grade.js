// Bridge and tunnel grades (TN-51). A run of connected bridge (or tunnel) ways is one chain; its deck runs on a straight
// grade from the ground at one end to the ground at the other, instead of dipping with the valley or climbing the hill.
// The tiler stamps every piece of a chain with `@grade`, the string "<h0> <h1> <L> <s0> <dir>":
//   h0, h1  ground height above sea level at the chain's first and last point (meters),
//   L       the chain's length,
//   s0      the distance along the chain at the piece's first coordinate,
//   dir     +1 when the piece's coordinates run with the chain, -1 when they run against it.
// A point d meters along the piece is at s = s0 + dir * d on the chain, and the deck is h0 + (h1 - h0) * s / L there.

const GRADE_TAG = '@grade';

/** 'bridge', 'tunnel' or null for a way's tags. Any value but "no" counts. A passage through a building (TN-60) is neither. */
function gradeKind(tags) {
  const p = tags ?? {};
  if (!p.highway || p['@passage']) return null;
  if (p.bridge && p.bridge !== 'no') return 'bridge';
  if (p.tunnel && p.tunnel !== 'no') return 'tunnel';
  return null;
}

function lengthOf(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i++) total += Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
  return total;
}

/**
 * Groups graded ways into chains and works out each way's grade.
 * ways: [{ id, kind, layer, coords, nodes? }] (nodes: OSM node ids per coordinate; without them, coordinates name the nodes).
 * groundAt(x, y): ground height above sea level at a point in town meters.
 * Returns { grades: Map(id -> { h0, h1, L, s0, dir }), stats: { chains, bridges, tunnels, fallbacks } }.
 * A chain is a simple path when every end node joins at most 2 member ways. Anything else (a branch, a ring) is a
 * "branching fallback": each of its ways is graded between its own two ends.
 */
function buildGradeChains(ways, groundAt) {
  const grades = new Map();
  const stats = { chains: 0, bridges: 0, tunnels: 0, fallbacks: 0 };
  const info = ways.map((way) => {
    const last = way.coords.length - 1;
    const key = (i) => (way.nodes ? way.nodes[i] : `${way.coords[i][0]},${way.coords[i][1]}`);
    const sign = Number.isFinite(Number(way.layer)) && Number(way.layer) !== 0 ? Math.sign(Number(way.layer)) : way.kind === 'tunnel' ? -1 : 1;
    return { way, first: key(0), last: key(last), group: `${way.kind}|${sign}`, length: lengthOf(way.coords) };
  });
  for (const w of info) stats[w.way.kind === 'bridge' ? 'bridges' : 'tunnels']++;

  // Union ways that share an end node within one group.
  const parent = info.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const atNode = new Map(); // "group|node" -> way indexes
  info.forEach((w, i) => {
    for (const node of new Set([w.first, w.last])) {
      const k = `${w.group}|${node}`;
      if (!atNode.has(k)) atNode.set(k, []);
      atNode.get(k).push(i);
    }
  });
  for (const members of atNode.values()) for (const i of members) parent[find(i)] = find(members[0]);
  const components = new Map();
  info.forEach((_, i) => {
    const root = find(i);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(i);
  });

  const endPoint = (w, dir, atEnd) => {
    const c = w.way.coords;
    return (dir === 1) === atEnd ? c[c.length - 1] : c[0];
  };
  const record = (steps) => { // steps: [{ w, dir }] in chain order
    const total = steps.reduce((sum, { w }) => sum + w.length, 0);
    const start = endPoint(steps[0].w, steps[0].dir, false), end = endPoint(steps[steps.length - 1].w, steps[steps.length - 1].dir, true);
    const h0 = groundAt(start[0], start[1]), h1 = groundAt(end[0], end[1]);
    let offset = 0;
    for (const { w, dir } of steps) {
      grades.set(w.way.id, { h0, h1, L: total, s0: dir === 1 ? offset : offset + w.length, dir });
      offset += w.length;
    }
    stats.chains++;
  };

  for (const members of components.values()) {
    const degree = new Map(); // node -> number of member ways ending there
    for (const i of members) for (const node of new Set([info[i].first, info[i].last])) degree.set(node, (degree.get(node) ?? 0) + 1);
    const ends = [...degree].filter(([, d]) => d === 1).map(([node]) => node);
    const simple = [...degree.values()].every((d) => d <= 2) && ends.length === 2 && members.every((i) => info[i].first !== info[i].last);
    if (!simple) {
      if (members.length > 1) stats.fallbacks++;
      for (const i of members) record([{ w: info[i], dir: 1 }]);
      continue;
    }
    const left = new Set(members);
    const steps = [];
    let node = ends[0];
    while (left.size) {
      const next = [...left].find((i) => info[i].first === node || info[i].last === node);
      const w = info[next];
      const dir = w.first === node ? 1 : -1;
      steps.push({ w, dir });
      node = dir === 1 ? w.last : w.first;
      left.delete(next);
    }
    record(steps);
  }
  return { grades, stats };
}

/** The `@grade` string of a piece of a graded way that starts `pieceStart` meters along the way's coordinates. */
function gradeString({ h0, h1, L, s0, dir }, pieceStart = 0) {
  const f = (v) => String(Math.round(v * 100) / 100);
  return `${f(h0)} ${f(h1)} ${f(L)} ${f(s0 + dir * pieceStart)} ${dir}`;
}

/** The inverse of gradeString, or null for a missing or malformed value. */
function parseGrade(value) {
  if (typeof value !== 'string') return null;
  const [h0, h1, L, s0, dir] = value.trim().split(/\s+/).map(Number);
  return [h0, h1, L, s0].every(Number.isFinite) && (dir === 1 || dir === -1) && L > 0 ? { h0, h1, L, s0, dir } : null;
}

module.exports = { GRADE_TAG, gradeKind, buildGradeChains, gradeString, parseGrade, lengthOf };
