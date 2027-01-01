// Bridge and tunnel grades (TN-51). A run of connected bridge (or tunnel) ways is one chain; its deck runs on a straight
// grade from the ground at one end to the ground at the other, instead of dipping with the valley or climbing the hill.
// Bridges that branch, or join another one along the way, as in an interchange, are a network: each way is a chain of its
// own, and all the ways at a joint share one height there, held up by the ends of the network that do reach the ground.
// Where a ramp runs into a bridge or out of one, their decks overlap for a while beside the joint, and are level there too.
// The tiler stamps every piece of a chain with `@grade`, the string "<h0> <h1> <L> <s0> <dir>[ <s> <h>]...":
//   h0, h1  ground height above sea level at the chain's first and last point (meters),
//   L       the chain's length,
//   s0      the distance along the chain at the piece's first coordinate,
//   dir     +1 when the piece's coordinates run with the chain, -1 when they run against it,
//   s h     each joint with another bridge, and the points beside it where their decks overlap: where on the chain, and the
//           deck's height. One at 0 or L: the bridge goes on there.
// A point d meters along the piece is at s = s0 + dir * d on the chain, and the deck runs straight between h0 at 0, the
// joints and h1 at L.

const { DRIVABLE_HIGHWAYS } = require('./roadRules.js');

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

/** The deck's height `s` meters along the chain: straight between its ends and the joints on the way. */
function gradeAt({ h0, h1, L, joints = [] }, s) {
  let a = [0, h0];
  for (const b of [...joints, [L, h1]]) {
    if (s <= b[0]) return b[0] === a[0] ? b[1] : a[1] + (b[1] - a[1]) * Math.max(0, (s - a[0]) / (b[0] - a[0]));
    a = b;
  }
  return h1;
}

const OVERLAP_STEP = 5;  // meters between the points where two overlapping decks are tied together
const TIE = 1e5;         // how firmly: far more than anything else holds them
const MAX_OVERLAP = 100; // meters from the joint

/** The point `s` meters along a way, and the closest point of a way to (x, y): how far along it and how far away. */
function pointOn({ way: { coords }, at }, s) {
  let i = 1;
  while (i < coords.length - 1 && at[i] < s) i++;
  const t = at[i] === at[i - 1] ? 0 : (s - at[i - 1]) / (at[i] - at[i - 1]);
  return [coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t];
}
function closestOn({ way: { coords }, at }, x, y) {
  let best = { s: 0, r: Infinity };
  for (let i = 1; i < coords.length; i++) {
    const [ax, ay] = coords[i - 1], dx = coords[i][0] - ax, dy = coords[i][1] - ay;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    const r = Math.hypot(x - ax - t * dx, y - ay - t * dy);
    if (r < best.r) best = { s: at[i - 1] + (at[i] - at[i - 1]) * t, r };
  }
  return best;
}

/**
 * Where the decks of two ways that meet at a joint (`sa` along a, `sb` along b) overlap on the way there: pairs [s on a, s on b]
 * of points side by side. None where one goes on from the other or crosses it: only the joint itself is then beside the other.
 */
function overlapOf(a, sa, b, sb) {
  const out = [];
  if (!a.way.half || !b.way.half) return out;
  for (const dir of [1, -1]) {
    for (let d = OVERLAP_STEP; d <= MAX_OVERLAP; d += OVERLAP_STEP) {
      const s = sa + dir * d;
      if (s < 0 || s > a.length) break;
      const near = closestOn(b, ...pointOn(a, s));
      if (near.r >= a.way.half + b.way.half || Math.abs(near.s - sb) < d / 2) break;
      out.push([s, near.s]);
    }
  }
  return out;
}

/** How firmly a bridge keeps its own straight line where others join it: a road runs on, its ramps bend to it, a path most of all. */
function firmness(highway) {
  if (!DRIVABLE_HIGHWAYS.has(highway)) return 0.01;
  return highway === 'service' || highway.endsWith('_link') ? 1 : 100;
}

/**
 * The heights at the joints of a network of bridges, all at once: each is the average of the joints and ends next to it,
 * the closer ones counting more, so every stretch is as even as the others allow. (On a single line that is a straight grade.)
 * spans: [{ a, b, length, firm }] between nodes; fixed: Map(node -> height). Every node must lead to a fixed one.
 */
function jointHeights(spans, fixed) {
  const free = [...new Set(spans.flatMap(({ a, b }) => [a, b]))].filter((node) => !fixed.has(node));
  const index = new Map(free.map((node, i) => [node, i]));
  const rows = free.map(() => new Array(free.length + 1).fill(0)); // the last column is the right-hand side
  for (const { a, b, length, firm } of spans) {
    const pull = firm / Math.max(length, 0.01);
    for (const [from, to] of [[a, b], [b, a]]) {
      const row = rows[index.get(from)];
      if (!row) continue;
      row[index.get(from)] += pull;
      if (index.has(to)) row[index.get(to)] -= pull; else row[free.length] += pull * fixed.get(to);
    }
  }
  for (let i = 0; i < free.length; i++) {
    for (let k = i + 1; k < free.length; k++) {
      const f = rows[k][i] / rows[i][i];
      if (f) for (let c = i; c <= free.length; c++) rows[k][c] -= f * rows[i][c];
    }
  }
  const heights = new Map(fixed);
  for (let i = free.length - 1; i >= 0; i--) {
    const rest = rows[i].slice(i + 1, free.length).reduce((sum, v, k) => sum + v * heights.get(free[i + 1 + k]), 0);
    heights.set(free[i], (rows[i][free.length] - rest) / rows[i][i]);
  }
  return heights;
}

/**
 * Groups graded ways into chains and works out each way's grade.
 * ways: [{ id, kind, layer, highway, half, coords, nodes? }] (nodes: OSM node ids per coordinate; without them, coordinates name
 * the nodes; half: half the deck's width, without it no overlap is looked for).
 * groundAt(x, y): ground height above sea level at a point in town meters.
 * Returns { grades: Map(id -> { h0, h1, L, s0, dir, joints? }), stats: { chains, bridges, tunnels, networks, fallbacks } }.
 * A chain is a simple path when every end node joins at most 2 member ways. Bridges that meet in any other way are a network
 * (see jointHeights); tunnels that do, or bridges in a ring that never reaches the ground, are a "branching fallback": each
 * of the ways is graded between its own two ends.
 */
function buildGradeChains(ways, groundAt) {
  const grades = new Map();
  const stats = { chains: 0, bridges: 0, tunnels: 0, networks: 0, fallbacks: 0 };
  const info = ways.map((way) => {
    const last = way.coords.length - 1;
    const key = (i) => (way.nodes ? way.nodes[i] : `${way.coords[i][0]},${way.coords[i][1]}`);
    const sign = Number.isFinite(Number(way.layer)) && Number(way.layer) !== 0 ? Math.sign(Number(way.layer)) : way.kind === 'tunnel' ? -1 : 1;
    const at = [0];
    for (let i = 1; i <= last; i++) at.push(at[i - 1] + Math.hypot(way.coords[i][0] - way.coords[i - 1][0], way.coords[i][1] - way.coords[i - 1][1]));
    return { way, at, first: key(0), last: key(last), keys: way.coords.map((_, i) => key(i)), group: `${way.kind}|${sign}`, length: at[last] };
  });
  for (const w of info) stats[w.way.kind === 'bridge' ? 'bridges' : 'tunnels']++;

  // Union ways that share an end node within one group, and bridges that share any node: one can join another along the way.
  const parent = info.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const atNode = new Map(); // "group|node" -> way indexes
  info.forEach((w, i) => {
    for (const node of new Set(w.way.kind === 'bridge' ? w.keys : [w.first, w.last])) {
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

  /** Grades the bridges of a network: every way between its own ends, through the heights of the joints. False without an end on the ground. */
  const recordNetwork = (members) => {
    const waysAt = new Map(); // node -> the member ways it is on, and where
    for (const w of members) w.keys.forEach((node, i) => { if (!waysAt.has(node)) waysAt.set(node, new Map()); waysAt.get(node).set(w, w.at[i]); });
    const isJoint = (node) => waysAt.get(node).size > 1;
    const fixed = new Map(), spans = [], stops = new Map(); // way -> [[s, node, whether other bridges join]]: its ends and joints
    for (const w of members) {
      const last = w.keys.length - 1;
      stops.set(w, w.keys.flatMap((node, i) => (isJoint(node) || i === 0 || i === last ? [[w.at[i], node, isJoint(node)]] : [])));
      for (const i of [0, last]) if (!isJoint(w.keys[i])) fixed.set(w.keys[i], groundAt(...w.way.coords[i]));
    }
    if (!fixed.size) return false;
    // The overlaps: a point on each of the two ways, tied to each other.
    const firm = (w) => firmness(w.way.highway);
    for (const [node, on] of waysAt) {
      for (const [a, sa] of on) for (const [b, sb] of on) {
        if (a === b || firm(a) > firm(b) || (firm(a) === firm(b) && members.indexOf(a) > members.indexOf(b))) continue; // the one that gives way is walked
        for (const [s, t] of overlapOf(a, sa, b, sb)) {
          const [p, q] = [a, b].map((w, i) => `${node}|${a.way.id}|${b.way.id}|${s}|${i}`);
          stops.get(a).push([s, p, true]);
          stops.get(b).push([t, q, true]);
          spans.push({ a: p, b: q, length: 1, firm: TIE });
        }
      }
    }
    for (const [w, on] of stops) {
      on.sort((p, q) => p[0] - q[0]);
      for (let i = 1; i < on.length; i++) spans.push({ a: on[i - 1][1], b: on[i][1], length: on[i][0] - on[i - 1][0], firm: firm(w) });
    }
    const heights = jointHeights(spans, fixed);
    for (const [w, on] of stops) {
      grades.set(w.way.id, {
        h0: heights.get(w.first), h1: heights.get(w.last), L: w.length, s0: 0, dir: 1,
        joints: on.filter(([, , joined]) => joined).map(([s, node]) => [s, heights.get(node)]),
      });
      stats.chains++;
    }
    stats.networks++;
    return true;
  };

  for (const members of components.values()) {
    const inside = new Set(members.flatMap((i) => info[i].keys.slice(1, -1)));
    const joinsInside = info[members[0]].way.kind === 'bridge' && (members.some((i) => inside.has(info[i].first) || inside.has(info[i].last))
      || inside.size < members.reduce((sum, i) => sum + new Set(info[i].keys.slice(1, -1)).size, 0));
    const degree = new Map(); // node -> number of member ways ending there
    for (const i of members) for (const node of new Set([info[i].first, info[i].last])) degree.set(node, (degree.get(node) ?? 0) + 1);
    const ends = [...degree].filter(([, d]) => d === 1).map(([node]) => node);
    const simple = !joinsInside && [...degree.values()].every((d) => d <= 2) && ends.length === 2 && members.every((i) => info[i].first !== info[i].last);
    if (!simple) {
      if (members.length > 1 && info[members[0]].way.kind === 'bridge' && recordNetwork(members.map((i) => info[i]))) continue;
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
function gradeString({ h0, h1, L, s0, dir, joints = [] }, pieceStart = 0) {
  const f = (v) => String(Math.round(v * 100) / 100);
  return [f(h0), f(h1), f(L), f(s0 + dir * pieceStart), dir, ...joints.flat().map(f)].join(' ');
}

/** The inverse of gradeString, or null for a missing or malformed value. */
function parseGrade(value) {
  if (typeof value !== 'string') return null;
  const [h0, h1, L, s0, dir, ...rest] = value.trim().split(/\s+/).map(Number);
  if (![h0, h1, L, s0, ...rest].every(Number.isFinite) || (dir !== 1 && dir !== -1) || !(L > 0) || rest.length % 2) return null;
  const joints = Array.from({ length: rest.length / 2 }, (_, i) => [rest[2 * i], rest[2 * i + 1]]);
  return { h0, h1, L, s0, dir, ...(joints.length ? { joints } : {}) };
}

module.exports = { GRADE_TAG, gradeKind, buildGradeChains, gradeAt, gradeString, parseGrade, lengthOf };
