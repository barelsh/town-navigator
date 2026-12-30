// Bridge separation (TN-55). A bridge needs room over what it crosses: 5.8 m from its road to a road below, 3.8 m to a path,
// 2.3 m to a stream (the clearance plus a 0.8 m deck). Where the ground doesn't leave that much, the shortfall is made with
// earth: over a road half of it lifts the bridge and half lowers the road, over a path or a stream all of it lowers that.
//
// Each lift and cut is a trapezoid: full height over the crossing, then a 6% ramp along every connected way (by node), so a
// side road leaves an embankment or a cutting on a ramp too, and no two ways meet at different heights. A path only follows
// the road it joins, at up to 35%: its own cutting never drags a road down. Where a lift and a cut overlap they add up.
//
// A path's tunnel under a road is lowered the same way (TN-61), with the paths that lead into it, instead of raising the road
// over its roof: see findUnderpasses.
//
// The result, per way: `@lift` for bridges (the deck is a mesh of its own) and earthworks for everything else.

const LIFT_TAG = '@lift';
const NEED = { road: 5.8, path: 3.8, water: 2.3 };
const RAMP = 0.06, PATH_RAMP = 0.35;
const SHOULDER = 1, SLOPE_RUN = 1.5;
const STEP = 2.5;        // meters between an earthwork's points at most
const KEEP = 15;         // meters of approach behind every bridge end that no cutting may undermine
const MIN_SHORT = 0.05, MIN_DZ = 0.005;

// Underpasses (TN-61): a path's tunnel that is too shallow for the ways over it goes down, with the paths that lead into it.
// COVER is ARCH.path.crown + SLAB and MAX_DIP the dip of tunnelDeck, both in client/src/town/tunnels.ts.
const COVER = 3.8, MAX_DIP = 0.10;
const UNDERPASS_RAMP = 0.12; // the paths' slope out of an underpass, steeper only where a road they join is closer
const LANDING = 1.5;         // meters in front of a portal that stay level
const PATH_WALL = 0.9;       // from a path's edge to the outside of its bore: WALKWAY.path + WALL
const SKIRT_MAX = 9;         // as in tunnels.ts
const MESH = 2.5;            // COVER_STEP in tunnels.ts: the cover's mesh spreads the slab's edge this much further out
const MAX_BUMP = 0.03;       // meters a way on top may still rise
const MAX_DROP = 12;
const PORTAL_REACH = 14.65;  // Portal.reach of a path's bore: outer + COVER_REACH

// Widths and layers as in ROAD_STYLES (client/src/town/roadStyles.ts) and WATERWAY_WIDTHS (water.ts); earthworks.test.js
// keeps them in sync. Types not listed (e.g. proposed roads) are not drawn.
const LANE_WIDTH = 3.5, DRIVABLE_LAYER = 3;
const ROADS = {
  motorway: [12, 7], trunk: [11, 7], primary: [10, 7], secondary: [9, 6], tertiary: [8, 6],
  trunk_link: [5.5, 5], primary_link: [5.5, 5], secondary_link: [5.5, 5], tertiary_link: [5.5, 5],
  residential: [6.5, 4], unclassified: [6, 4], road: [6, 4], living_street: [5, 4], service: [4, 3], track: [3, 2],
  cycleway: [2.5, 1], pedestrian: [4, 0], footway: [2, 0], steps: [2, 0], path: [1.5, 0],
};
const WATERWAYS = { river: 8, canal: 4, stream: 3, drain: 1.5, ditch: 1.2 };

const isSet = (v) => v !== undefined && v !== 'no';

/** { kind: 'road' | 'path' | 'water', width } of a drawn way, or null. */
function styleOf(tags) {
  if (tags.highway) {
    const style = Object.hasOwn(ROADS, tags.highway) ? ROADS[tags.highway] : null;
    if (!style) return null;
    const lanes = parseInt(tags.lanes ?? '', 10);
    return { kind: style[1] >= DRIVABLE_LAYER ? 'road' : 'path', width: lanes > 0 ? lanes * LANE_WIDTH : style[0] };
  }
  const base = Object.hasOwn(WATERWAYS, tags.waterway ?? '') ? WATERWAYS[tags.waterway] : null;
  if (!base || Number(tags.layer) < 0) return null;
  const tagged = parseFloat(tags.width ?? '');
  return { kind: 'water', width: Number.isFinite(tagged) ? Math.min(Math.max(tagged, 0.5), 30) : base };
}

function readWays(features) {
  const ways = [];
  for (const f of features) {
    const tags = f.properties ?? {};
    const passage = Boolean(tags['@passage']); // through a building (TN-60): an ordinary way on the ground
    if (f.geometry?.type !== 'LineString' || f.id === undefined || (isSet(tags.tunnel) && !passage)) continue; // tunnels are TN-54's
    const style = styleOf(tags);
    if (!style) continue;
    const coords = f.geometry.coordinates;
    const bridge = Boolean(tags.highway) && isSet(tags.bridge);
    const at = [0];
    for (let i = 1; i < coords.length; i++) at.push(at[i - 1] + Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]));
    const layer = passage ? 0 : Number(tags.layer);
    ways.push({
      id: String(f.id), kind: style.kind, half: style.width / 2, bridge, coords, at, length: at[at.length - 1],
      layer: Number.isFinite(layer) && layer !== 0 ? layer : bridge ? 1 : 0,
      keys: coords.map((c, i) => (f.osm?.nodes ? f.osm.nodes[i] : `${c[0]},${c[1]}`)),
      box: [Math.min(...coords.map((c) => c[0])), Math.min(...coords.map((c) => c[1])), Math.max(...coords.map((c) => c[0])), Math.max(...coords.map((c) => c[1]))],
    });
  }
  return ways;
}

const boxesTouch = (a, b, margin = 0) => a[0] <= b[2] + margin && a[2] >= b[0] - margin && a[1] <= b[3] + margin && a[3] >= b[1] - margin;

/** Where two ways cross: the distance along each, and the point. */
function intersections(a, b) {
  const out = [];
  for (let i = 1; i < a.coords.length; i++) {
    const p = a.coords[i - 1], rx = a.coords[i][0] - p[0], ry = a.coords[i][1] - p[1];
    for (let j = 1; j < b.coords.length; j++) {
      const q = b.coords[j - 1], sx = b.coords[j][0] - q[0], sy = b.coords[j][1] - q[1];
      const det = rx * sy - ry * sx;
      if (Math.abs(det) < 1e-9) continue;
      const t = ((q[0] - p[0]) * sy - (q[1] - p[1]) * sx) / det, u = ((q[0] - p[0]) * ry - (q[1] - p[1]) * rx) / det;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      out.push({ x: p[0] + t * rx, y: p[1] + t * ry, sA: a.at[i - 1] + t * (a.at[i] - a.at[i - 1]), sB: b.at[j - 1] + u * (b.at[j] - b.at[j - 1]) });
    }
  }
  return out;
}

/** Every place a bridge crosses a lower drawn way it shares no node with there. `short` is the missing height. */
function findCrossings(ways, grades, groundAt) {
  const out = [];
  for (const bridge of ways) {
    const g = bridge.bridge && grades.get(bridge.id);
    if (!g) continue;
    for (const under of ways) {
      if (under === bridge || under.layer >= bridge.layer || !boxesTouch(bridge.box, under.box)) continue;
      const shared = new Set(bridge.keys);
      for (const hit of intersections(bridge, under)) {
        if (under.keys.some((k, i) => shared.has(k) && Math.hypot(under.coords[i][0] - hit.x, under.coords[i][1] - hit.y) < 0.5)) continue;
        const deck = g.h0 + (g.h1 - g.h0) * Math.min(Math.max((g.s0 + g.dir * hit.sA) / g.L, 0), 1);
        const separation = Math.max(0, deck - groundAt(hit.x, hit.y));
        const short = NEED[under.kind] - separation;
        const lift = short <= MIN_SHORT ? 0 : under.kind === 'road' ? short / 2 : 0;
        out.push({ bridge, under, ...hit, separation, short, lift, cut: short <= MIN_SHORT ? 0 : short - lift });
      }
    }
  }
  return out;
}

/** The ways of one kind joined at their nodes, for distances along them. */
function network(ways) {
  const edges = new Map(); // node -> [[node, meters]]
  const members = new Map(); // node -> ways
  const list = (map, k) => { if (!map.has(k)) map.set(k, []); return map.get(k); };
  for (const w of ways) {
    w.keys.forEach((k, i) => {
      if (!list(members, k).includes(w)) members.get(k).push(w);
      if (i === 0) return;
      list(edges, w.keys[i - 1]).push([k, w.at[i] - w.at[i - 1]]);
      list(edges, k).push([w.keys[i - 1], w.at[i] - w.at[i - 1]]);
    });
  }
  /** Meters from the start nodes ([node, meters]) to every node within `limit`. */
  const reach = (starts, limit) => {
    const best = new Map(), open = starts.filter(([, d]) => d <= limit).map((s) => [...s]);
    while (open.length) {
      let least = 0;
      for (let i = 1; i < open.length; i++) if (open[i][1] < open[least][1]) least = i;
      const [[node, d]] = open.splice(least, 1);
      if (best.has(node)) continue;
      best.set(node, d);
      for (const [next, l] of edges.get(node) ?? []) if (!best.has(next) && d + l <= limit) open.push([next, d + l]);
    }
    return best;
  };
  return { reach, members };
}

/** The vertices around distance s of a way, as starts for `reach`. */
function startsAt(way, s) {
  let i = 1;
  while (i < way.at.length - 1 && way.at[i] < s) i++;
  return [[way.keys[i - 1], s - way.at[i - 1]], [way.keys[i], way.at[i] - s]];
}

/** Distance from a source to the point s of a way, given the source's distances to the nodes. */
function distanceAt(way, s, nodes, i) {
  return Math.min((nodes.get(way.keys[i - 1]) ?? Infinity) + s - way.at[i - 1], (nodes.get(way.keys[i]) ?? Infinity) + way.at[i] - s);
}

/** A way's points at most STEP apart, its vertices included: { x, y, s, i } with i the segment's end vertex. */
function densify(way, extra = []) {
  const out = [];
  for (let i = 1; i < way.coords.length; i++) {
    const length = way.at[i] - way.at[i - 1], n = Math.max(1, Math.ceil(length / STEP));
    const ss = Array.from({ length: n + 1 }, (_, k) => way.at[i - 1] + (length * k) / n);
    for (const s of extra) if (s > way.at[i - 1] && s < way.at[i]) ss.push(s);
    for (const s of ss.sort((a, b) => a - b)) {
      if (out.length && s - out[out.length - 1].s < 1e-6) continue;
      const t = length === 0 ? 0 : (s - way.at[i - 1]) / length;
      out.push({ x: way.coords[i - 1][0] + (way.coords[i][0] - way.coords[i - 1][0]) * t, y: way.coords[i - 1][1] + (way.coords[i][1] - way.coords[i - 1][1]) * t, s, i });
    }
  }
  return out;
}

/**
 * Moves a path tunnel's portal inward where another path runs across it, so that path keeps its whole width in front of the
 * wall: by its half width plus 25 cm, but no closer than 40 cm to the first road over the tunnel. The stretch in between becomes
 * an open path of its own, "<id>@open<0|1>". Changes the features in place; call it before buildGradeChains.
 */
function insetPortals(features) {
  const ways = readWays(features), out = [];
  for (const f of features) {
    const tags = f.properties ?? {};
    if (f.geometry?.type !== 'LineString' || !f.osm?.nodes || !isSet(tags.tunnel) || tags['@passage'] || styleOf(tags)?.kind !== 'path') continue;
    for (const end of [0, 1]) {
      const coords = f.geometry.coordinates, nodes = f.osm.nodes, i = end ? coords.length - 1 : 0, j = end ? i - 1 : 1;
      const [x, y] = coords[i], l = Math.hypot(coords[j][0] - x, coords[j][1] - y), ux = (coords[j][0] - x) / l, uy = (coords[j][1] - y) / l;
      let need = 0;
      for (const w of ways) {
        if (w.kind !== 'path') continue;
        w.keys.forEach((k, n) => {
          if (k !== nodes[i]) return;
          for (const m of [n - 1, n + 1]) {
            if (!w.coords[m]) continue;
            const dx = w.coords[m][0] - x, dy = w.coords[m][1] - y;
            if (Math.abs(dx * ux + dy * uy) < Math.hypot(dx, dy) / 2) need = Math.max(need, w.half + 0.25); // more than 60° off the tunnel
          }
        });
      }
      if (!need) continue;
      const roads = ways.filter((w) => w.kind === 'road').map((w) => ({ half: w.half, points: w.coords.map((c) => ({ x: c[0], y: c[1], dz: 0 })) }));
      let room = 0;
      while (room < need && room < l / 2 && !roads.some((w) => nearestOn(w.points, x + ux * (room + 0.4), y + uy * (room + 0.4)).r <= w.half)) room += 0.05;
      const inset = Math.min(need, room);
      if (inset < 0.2) continue;
      const portal = [Math.round((x + ux * inset) * 100) / 100, Math.round((y + uy * inset) * 100) / 100], id = `${f.id}@open${end}`;
      const { tunnel, layer, ...open } = tags;
      out.push({ type: 'Feature', id, properties: { ...open, '@id': id }, geometry: { type: 'LineString', coordinates: [[x, y], portal] }, osm: { nodes: [nodes[i], id] } });
      f.geometry = { ...f.geometry, coordinates: coords.with(i, portal) };
      f.osm = { ...f.osm, nodes: nodes.with(i, id) };
    }
  }
  features.push(...out);
  return out;
}

/** The closest point of a line of { x, y, s } to a point: where it is, how far along and how far away. */
function alongOf(points, x, y) {
  let best = { r: Infinity, s: 0, x: 0, y: 0 };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const px = a.x + t * dx, py = a.y + t * dy, r = Math.hypot(x - px, y - py);
    if (r < best.r) best = { r, s: a.s + (b.s - a.s) * t, x: px, y: py, ux: dx / (Math.hypot(dx, dy) || 1), uy: dy / (Math.hypot(dx, dy) || 1) };
  }
  return best;
}

/** The deck of a path's tunnel at chain distance s, as tunnelDeck in client/src/town/tunnels.ts. */
function tunnelDeckAt(g, drop, s, ground) {
  const h0 = g.h0 - drop, h1 = g.h1 - drop, straight = h0 + (h1 - h0) * Math.min(Math.max(s / g.L, 0), 1);
  const fromPortals = Math.max(h0 - MAX_DIP * s, h1 - MAX_DIP * (g.L - s));
  return Math.max(Math.min(straight, ground - COVER), Math.min(straight, fromPortals));
}

/**
 * The paths' tunnels under drawn roads and paths whose slab would stand out of the ground there, and how far each has to
 * go down: { id, grade, drop, over, portals: [{ node, x, y, dx, dy }] }, (dx, dy) pointing out of the tunnel.
 */
function findUnderpasses(features, ways, grades, groundAt) {
  const tunnels = features.filter((f) => f.geometry?.type === 'LineString' && grades.has(f.id) && isSet(f.properties?.tunnel)
    && !f.properties['@passage'] && styleOf(f.properties)?.kind === 'path');
  const out = [];
  for (const f of tunnels) {
    const g = grades.get(f.id);
    if (g.s0 !== (g.dir > 0 ? 0 : g.L)) continue; // a chain of several ways: none in the data
    const coords = f.geometry.coordinates, keys = coords.map((c, i) => f.osm?.nodes?.[i] ?? `${c[0]},${c[1]}`), at = [0];
    for (let i = 1; i < coords.length; i++) at.push(at[i - 1] + Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]));
    const t = { coords, at, keys, half: styleOf(f.properties).width / 2 };
    const box = boxOf(coords.map(([x, y]) => ({ x, y })), 0), layer = Number(f.properties.layer) || -1;
    const over = ways.filter((w) => w.kind !== 'water' && w.layer > layer && !w.bridge && boxesTouch(w.box, box) && !w.keys.some((k) => keys.includes(k)) && intersections(t, w).length);
    if (!over.length) continue;
    // Every meter of every way on top, across its whole width: how high the earth over the tunnel would stand there.
    const axis = densify(t), points = [], outer = t.half + PATH_WALL;
    for (const w of over) {
      for (let i = 1; i < w.coords.length; i++) {
        const [x0, y0] = w.coords[i - 1], l = w.at[i] - w.at[i - 1], ux = (w.coords[i][0] - x0) / l, uy = (w.coords[i][1] - y0) / l;
        for (let d = 0; d < l; d += 1) for (let k = -4; k <= 4; k++) {
          const u = (w.half * k) / 4, x = x0 + ux * d - uy * u, y = y0 + uy * d + ux * u, near = alongOf(axis, x, y);
          if (near.r > outer + SKIRT_MAX) continue;
          const over = (o) => groundAt(near.x + near.ux * o * g.dir, near.y + near.uy * o * g.dir);
          points.push({ s: g.dir > 0 ? near.s : g.L - near.s, before: over(-MESH / 2), after: over(MESH / 2), ground: groundAt(x, y), skirt: Math.max(0, near.r - outer - MESH) / SLOPE_RUN });
        }
      }
    }
    const clears = (d) => points.every((p) => {
      // The client joins deck heights 2.5 m apart with straight lines, which run a little above a bend.
      const deck = (tunnelDeckAt(g, d, p.s - MESH / 2, p.before) + tunnelDeckAt(g, d, p.s + MESH / 2, p.after)) / 2;
      return deck + COVER - p.skirt <= p.ground + MAX_BUMP;
    });
    let drop = 0;
    if (!clears(0)) {
      let lo = 0, hi = MAX_DROP;
      while (hi - lo > 0.005) { const mid = (lo + hi) / 2; if (clears(mid)) hi = mid; else lo = mid; }
      drop = hi;
    }
    if (drop <= MIN_SHORT) continue;
    drop = Math.ceil(drop * 100) / 100;
    const portals = [[0, 1], [coords.length - 1, coords.length - 2]].map(([i, j]) => {
      const dx = coords[i][0] - coords[j][0], dy = coords[i][1] - coords[j][1], l = Math.hypot(dx, dy);
      return { node: keys[i], x: coords[i][0], y: coords[i][1], dx: dx / l, dy: dy / l };
    });
    out.push({ id: f.id, grade: g, half: t.half, drop, over, portals });
  }
  return out;
}

/** How far each affected way moves, up or down: Map(way -> dense points with `dz`). */
function moveWays(ways, crossings, underpasses = []) {
  const nets = Object.fromEntries(['road', 'path', 'water'].map((kind) => [kind, network(ways.filter((w) => w.kind === kind))]));
  const moves = new Map(); // way -> [{ sign, height, plateau, nodes, s? }]
  const kinks = new Map(); // way -> distances where its profile bends
  const add = (way, s, sign, height, plateau) => {
    if (height <= 0) return;
    const nodes = nets[way.kind].reach(startsAt(way, s), plateau + height / RAMP);
    const touched = new Set([way]);
    for (const k of nodes.keys()) for (const w of nets[way.kind].members.get(k)) touched.add(w);
    for (const w of touched) {
      if (!moves.has(w)) moves.set(w, []);
      moves.get(w).push({ sign, height, plateau, nodes, s: w === way ? s : undefined });
    }
    if (!kinks.has(way)) kinks.set(way, []);
    kinks.get(way).push(s, s - plateau, s + plateau);
  };
  for (const c of crossings) {
    add(c.bridge, c.sA, 1, c.lift, c.under.half + SHOULDER + c.cut * SLOPE_RUN);
    add(c.under, c.sB, -1, c.cut, c.bridge.half + 2);
  }
  // The paths that lead out of an underpass climb evenly, and are up where the first road joins them.
  const roadNodes = new Set(nets.road.members.keys());
  for (const u of underpasses) {
    for (const portal of u.portals) {
      const steepest = u.drop / PATH_RAMP + LANDING, longest = u.drop / UNDERPASS_RAMP + LANDING;
      const nodes = nets.path.reach([[portal.node, 0]], longest);
      const road = Math.min(Infinity, ...[...nodes].filter(([k]) => roadNodes.has(k)).map(([, d]) => d));
      const run = Math.max(steepest, Math.min(longest, road)) - LANDING;
      const touched = new Set();
      for (const k of nodes.keys()) for (const w of nets.path.members.get(k) ?? []) touched.add(w);
      for (const w of touched) {
        if (!moves.has(w)) moves.set(w, []);
        moves.get(w).push({ sign: -1, height: u.drop, plateau: LANDING, nodes, ramp: u.drop / run });
      }
    }
  }
  const ownMove = (way, p) => {
    let up = 0, down = 0;
    for (const m of moves.get(way) ?? []) {
      const d = Math.min(distanceAt(way, p.s, m.nodes, p.i), m.s === undefined ? Infinity : Math.abs(p.s - m.s));
      const v = Math.min(m.height, m.height - (d - m.plateau) * (m.ramp ?? RAMP));
      if (m.sign > 0) up = Math.max(up, v); else down = Math.max(down, v);
    }
    return up - down;
  };
  const out = new Map();
  const roadAt = new Map(); // node -> how far the road there moves
  for (const w of ways) {
    if (w.kind === 'path') continue;
    if (moves.has(w)) out.set(w, densify(w, kinks.get(w)).map((p) => ({ ...p, dz: ownMove(w, p) })));
    if (w.kind === 'road') w.keys.forEach((k, i) => roadAt.set(k, moves.has(w) ? ownMove(w, { s: w.at[i], i: Math.max(i, 1) }) : roadAt.get(k) ?? 0));
  }
  // A path keeps to the roads it joins, within 35% of them.
  const holds = new Map(); // path -> [{ v, nodes }]
  const furthest = (NEED.road / 2 + NEED.path) / PATH_RAMP;
  for (const [k, members] of nets.path.members) {
    const v = roadAt.get(k);
    if (v === undefined) continue;
    const nodes = nets.path.reach([[k, 0]], furthest), touched = new Set(members);
    for (const n of nodes.keys()) for (const w of nets.path.members.get(n)) touched.add(w);
    for (const w of touched) if (moves.has(w) || Math.abs(v) > MIN_DZ) { if (!holds.has(w)) holds.set(w, []); }
    for (const w of touched) if (holds.has(w) || moves.has(w)) { if (!holds.has(w)) holds.set(w, []); holds.get(w).push({ v, nodes }); }
  }
  for (const w of ways) {
    if (w.kind !== 'path' || (!moves.has(w) && !holds.has(w))) continue;
    out.set(w, densify(w, kinks.get(w)).map((p) => {
      let low = -Infinity, high = Infinity;
      for (const { v, nodes } of holds.get(w) ?? []) {
        const d = distanceAt(w, p.s, nodes, p.i) * PATH_RAMP;
        low = Math.max(low, v - d);
        high = Math.min(high, v + d);
      }
      return { ...p, dz: Math.min(Math.max(ownMove(w, p), low), high) };
    }));
  }
  return out;
}

const cm = (v) => Math.round(v * 100) / 100;

/** Drops the points that the ones around them already imply, to a centimeter. */
function thin(points, keys) {
  const out = [points[0]];
  let from = 0;
  for (let i = 2; i < points.length; i++) {
    const a = points[from], b = points[i];
    const implied = points.slice(from + 1, i).every((p) => {
      const t = (p.s - a.s) / (b.s - a.s);
      return keys.every((k) => Math.abs(a[k] + (b[k] - a[k]) * t - p[k]) < 0.006);
    });
    if (!implied) { from = i - 1; out.push(points[from]); }
  }
  out.push(points[points.length - 1]);
  return out;
}

/** Distance from a point to an earthwork's axis, and how far it moves there. */
function nearestOn(points, x, y) {
  let best = { r: Infinity, dz: 0 };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / l2));
    const r = Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
    if (r < best.r) best = { r, dz: a.dz + (b.dz - a.dz) * t };
  }
  return best;
}

const boxOf = (points, margin) => [
  Math.min(...points.map((p) => p.x)) - margin, Math.min(...points.map((p) => p.y)) - margin,
  Math.max(...points.map((p) => p.x)) + margin, Math.max(...points.map((p) => p.y)) + margin,
];

/** The furthest an earthwork reaches from its axis: its core, then the slope, which runs on a little where the ground falls away. */
const reachOf = (core, dz) => core + (Math.max(0, ...dz.map(Math.abs)) + 1.5) * SLOPE_RUN;

/**
 * features: the town's features. grades: Map(way id -> grade) of buildGradeChains. groundAt(x, y): ground above sea level.
 * Returns { crossings, lifts: Map(way id -> [[d, dz], ...]), earthworks }.
 */
function buildEarthworks(features, grades, groundAt) {
  const ways = readWays(features);
  const crossings = findCrossings(ways, grades, groundAt);
  const underpasses = findUnderpasses(features, ways, grades, groundAt);
  for (const u of underpasses) for (const { node, x, y, dx, dy } of u.portals) {
    if (ways.some((w) => w.keys.includes(node))) continue;
    // Nothing leads into it: a ramp of its own.
    const length = u.drop / UNDERPASS_RAMP + LANDING, end = [x + dx * length, y + dy * length];
    ways.push({ id: `${u.id}@${x < end[0] ? 'w' : 'e'}`, kind: 'path', half: u.half, bridge: false, coords: [[x, y], end], at: [0, length], length, layer: 0,
      keys: [node, `ramp ${node}`], box: [Math.min(x, end[0]), Math.min(y, end[1]), Math.max(x, end[0]), Math.max(y, end[1])] });
  }
  const moved = moveWays(ways, crossings.filter((c) => c.short > MIN_SHORT), underpasses);
  for (const { grade, drop } of underpasses) { grade.h0 -= drop; grade.h1 -= drop; }
  const lifts = new Map();
  for (const [w, points] of moved) {
    if (w.bridge && points.some((p) => Math.abs(p.dz) > MIN_DZ)) lifts.set(w.id, thin(points, ['dz']).map((p) => [cm(p.s), cm(p.dz)]));
  }

  // Runs of a way that go down.
  const runs = (points, wanted) => {
    const out = [];
    for (let i = 0; i < points.length; i++) {
      if (!wanted(points[i], i)) continue;
      let j = i;
      while (j + 1 < points.length && wanted(points[j + 1], j + 1)) j++;
      // With the point on each side, where the move has run out, unless the way already moves the other way there.
      const opposite = (p, q) => p && p.dz < -MIN_DZ && q.dz >= -MIN_DZ;
      const first = i > 0 && !opposite(points[i - 1], points[i]) ? i - 1 : i;
      out.push(points.slice(first, opposite(points[j + 1], points[j]) ? j + 1 : j + 2));
      i = j;
    }
    return out.filter((run) => run.length > 1);
  };
  const cuts = [];
  for (const [w, points] of moved) {
    if (w.bridge) continue;
    for (const run of runs(points, (p) => p.dz < -MIN_DZ)) {
      cuts.push({ way: w, core: w.half + SHOULDER, points: run.map((p) => ({ ...p, dz: Math.min(p.dz, 0) })) });
    }
  }

  // Where each bridge ends on a road that is not a bridge: the abutments, with the direction away from the bridge.
  const nodeWays = new Map();
  for (const w of ways) if (w.kind !== 'water') for (const k of new Set(w.keys)) { if (!nodeWays.has(k)) nodeWays.set(k, []); nodeWays.get(k).push(w); }
  const abutments = [];
  for (const w of ways) {
    if (!w.bridge) continue;
    for (const [i, j] of [[0, 1], [w.keys.length - 1, w.keys.length - 2]]) {
      const joined = nodeWays.get(w.keys[i]).filter((o) => o !== w);
      if (joined.some((o) => o.bridge)) continue;
      const [x, y] = w.coords[i], dx = x - w.coords[j][0], dy = y - w.coords[j][1], l = Math.hypot(dx, dy) || 1;
      const dz = moved.get(w)?.reduce((best, p) => (Math.abs(p.s - w.at[i]) < Math.abs(best.s - w.at[i]) ? p : best)).dz ?? 0;
      abutments.push({ node: w.keys[i], x, y, dx: dx / l, dy: dy / l, half: w.half, dz });
    }
  }

  // Fills: every run that goes up, the first meters behind every abutment, where the road levels out to meet the deck and no
  // cutting may undermine it, and any road along or across a path's or a stream's cutting.
  const nets = Object.fromEntries(['road', 'path'].map((kind) => [kind, network(ways.filter((w) => w.kind === kind && !w.bridge))]));
  const behind = new Map(); // way -> Map(abutment it leads to -> node distances from it)
  for (const a of abutments) {
    for (const net of Object.values(nets)) {
      if (!net.members.has(a.node)) continue;
      const nodes = net.reach([[a.node, 0]], KEEP);
      for (const k of nodes.keys()) for (const w of net.members.get(k)) { if (!behind.has(w)) behind.set(w, new Map()); behind.get(w).set(a, nodes); }
    }
  }
  const cutBoxes = cuts.map((c) => ({ ...c, box: boxOf(c.points, reachOf(c.core, c.points.map((p) => p.dz))) }));
  const fills = [];
  for (const w of ways) {
    if (w.bridge || w.kind === 'water') continue;
    const near = cutBoxes.filter((c) => c.way !== w && boxesTouch(c.box, w.box, w.half + SHOULDER));
    if (!moved.has(w) && !behind.has(w) && !(near.length && w.kind === 'road')) continue;
    const core = w.half + SHOULDER;
    const holds = (p) => {
      if (p.dz < -MIN_DZ) return false;
      if ([...behind.get(w)?.values() ?? []].some((nodes) => distanceAt(w, p.s, nodes, p.i) <= KEEP)) return true;
      return w.kind === 'road' && near.some((c) => {
        const { r, dz } = nearestOn(c.points, p.x, p.y);
        // A road crosses a lowered path or stream on a wall of its own, but gives way to a lowered road.
        return (r > c.core || c.way.kind !== 'road') && r < c.core + -dz * SLOPE_RUN + core + 2;
      });
    };
    const points = moved.get(w) ?? densify(w).map((p) => ({ ...p, dz: 0 }));
    for (const run of runs(points, (p) => p.dz > MIN_DZ || holds(p))) fills.push({ way: w, core, points: run.map((p) => ({ ...p, dz: Math.max(p.dz, 0) })) });
  }

  const earthworks = [];
  const write = (mode, list) => {
    const seen = new Map();
    for (const { way, core, points } of list) {
      const n = seen.get(way.id) ?? 0;
      seen.set(way.id, n + 1);
      const kept = thin(points.map((p) => ({ ...p, h: groundAt(p.x, p.y) })), ['x', 'y', 'h', 'dz']);
      const reach = reachOf(core, kept.map((p) => p.dz));
      // It stops at the bridges it leads to: right at one with all its width, a few meters on only under the deck.
      const ends = mode === 'cut'
        ? underpasses.flatMap((u) => u.portals).filter((a) => nearestOn(kept, a.x, a.y).r < reach)
        : [...behind.get(way)?.keys() ?? []].filter((a) => nearestOn(kept, a.x, a.y).r < reach);
      const widthAt = (a) => mode === 'cut' ? PORTAL_REACH : a.half + SHOULDER + (way.keys.includes(a.node) ? (Math.max(a.dz, 0) + 1.5) * SLOPE_RUN : 0);
      earthworks.push({
        id: `${mode}:${way.id}${n ? `#${n}` : ''}`, mode, core: cm(core), reach: cm(reach),
        path: kept.map((p) => [cm(p.x), cm(p.y)]), h: kept.map((p) => cm(p.h)), dz: kept.map((p) => cm(Math.abs(p.dz))),
        // Whether the run stops inside its way: the hold then fades out instead of letting go at once.
        ...(mode === 'fill' ? { fade: [points[0].s > 0.01, points[points.length - 1].s < way.length - 0.01] } : {}),
        ...(ends.length ? { ends: ends.map((a) => [a.x, a.y, Math.round(a.dx * 1e4) / 1e4, Math.round(a.dy * 1e4) / 1e4, cm(widthAt(a))]) } : {}),
      });
    }
  };
  write('fill', fills);
  write('cut', cuts);
  return { crossings, underpasses, lifts, earthworks, moved };
}

/** The earthwork's bounds, with everything it reaches. */
const earthworkBox = (e) => boxOf(e.path.map(([x, y]) => ({ x, y })), e.reach);

/** The `@lift` string "d0 dz0 d1 dz1 …" of a piece of a way that starts `start` meters along it and is `length` meters long. */
function liftString(lift, start = 0, length = Infinity) {
  const at = (d) => {
    for (let i = 1; i < lift.length; i++) {
      if (d > lift[i][0] && i < lift.length - 1) continue;
      const [a, b] = [lift[i - 1], lift[i]], t = b[0] === a[0] ? 0 : Math.min(1, Math.max(0, (d - a[0]) / (b[0] - a[0])));
      return a[1] + (b[1] - a[1]) * t;
    }
    return lift[0][1];
  };
  const end = Math.min(start + length, lift[lift.length - 1][0]);
  const ds = [start, ...lift.map(([d]) => d).filter((d) => d > start + 0.01 && d < end - 0.01), end];
  return ds.map((d) => `${cm(d - start)} ${cm(at(d))}`).join(' ');
}

module.exports = { insetPortals, LIFT_TAG, NEED, ROADS, WATERWAYS, styleOf, findUnderpasses, buildEarthworks, earthworkBox, liftString };
