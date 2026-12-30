// Passages through buildings (TN-60): the tiler stamps `@passage` on a tunnel that runs under a building
// (data/scripts/passages.js). The building is drawn with a ground-level opening cut through it.

import * as THREE from 'three';
import type { TownProperties } from '@town-navigator/shared';
import { Batch, type TunnelKit, type V3 } from './tunnels.ts';

type P = [x: number, n: number]; // east, north
const WALL_MIN = 0.3, STEP = 1; // meters
const UNDERSIDE_GAP = 0.01;     // the solid floors start this far above the highest ceiling, so the two never flicker
const ROAD_CLEAR = 4;           // a passage this high carries a road, a lower one a path
const FLOOR_OVER = { road: 3, path: 0.5 }; // meters of building over the opening
const ZONE = 20, RISE = 0.5;    // as at a tunnel: the camera eases down over the last 20 m before an opening
const LEVEL = 2;                // meters up or down from the passage's road that still count as on it
const STRIP_WIDTH = 0.25, STRIP_DROP = 0.02;
const CEILING_COLOR = 0x8d9197, LIGHT_COLOR = 0xfff1c4;

export interface PassageSpec {
  /** Half the opening's width. */
  half: number;
  clear: number;
  line: P[];
}

/** A building's `@passage`, "<half> <clear> x0 y0 x1 y1 …". Null without one, on a way, or when malformed. */
export function passageOf(tags: TownProperties): PassageSpec | null {
  const value = (tags as Record<string, unknown>)['@passage'];
  if (typeof value !== 'string') return null;
  const [half, clear, ...rest] = value.trim().split(/\s+/).map(Number);
  if (rest.length < 4 || rest.length % 2 || ![half, clear, ...rest].every(Number.isFinite) || half <= 0 || clear <= 0) return null;
  return { half, clear, line: Array.from({ length: rest.length / 2 }, (_, i): P => [rest[2 * i], rest[2 * i + 1]]) };
}

/** The lowest a building with this passage may be: room for the opening and what is over it. */
export const passageHeight = ({ clear }: PassageSpec): number => clear + (clear >= ROAD_CLEAR ? FLOOR_OVER.road : FLOOR_OVER.path);

const cross = (a: P, b: P) => a[0] * b[1] - a[1] * b[0];

/** Where the line p + t·d meets the ring: t, and the place on the ring as edge index + share of the edge. */
function ringHits(ring: P[], p: P, d: P): { t: number; k: number }[] {
  return ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length], e: P = [b[0] - a[0], b[1] - a[1]], det = cross(d, e);
    if (Math.abs(det) < 1e-9) return [];
    const w: P = [a[0] - p[0], a[1] - p[1]], t = cross(w, e) / det, u = cross(w, d) / det;
    return u >= -1e-9 && u <= 1 + 1e-9 ? [{ t, k: i + Math.min(1, Math.max(0, u)) }] : [];
  });
}

export interface Station { p: P; /** Unit normal, to the left of the way. */ n: P; left: number; right: number }

export interface Carved {
  /** What stays standing at road level, left and right of the way. */
  pieces: [P[], P[]];
  stations: Station[];
  /** Per mouth, where its left and right side meet the outer wall. */
  mouths: [[P, P], [P, P]];
}

/** Cuts a passage `half` wide to each side along `line` out of a footprint. Null unless the line goes in once and out once. */
export function carveFootprint(ring: P[], line: P[], half: number): Carved | null {
  const at = [0];
  for (let i = 1; i < line.length; i++) at.push(at[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const last = line.length - 2;
  const unit = (i: number): P => [(line[i + 1][0] - line[i][0]) / (at[i + 1] - at[i]), (line[i + 1][1] - line[i][1]) / (at[i + 1] - at[i])];
  const segmentAt = (s: number) => { let i = 0; while (i < last && s >= at[i + 1]) i++; return i; };
  const pointAt = (s: number, i = segmentAt(s)): P => [line[i][0] + unit(i)[0] * (s - at[i]), line[i][1] + unit(i)[1] * (s - at[i])];

  // The two mouths. The line reaches 1 m on past its ends, which may lie exactly on the wall.
  const cuts = line.slice(0, -1).flatMap((p, i) => ringHits(ring, p, unit(i))
    .filter(h => h.t >= (i === 0 ? -1 : 0) && h.t <= at[i + 1] - at[i] + (i === last ? 1 : 0)).map(h => at[i] + h.t))
    .sort((a, b) => a - b).filter((s, k, all) => k === 0 || s - all[k - 1] > 0.05);
  if (cuts.length !== 2) return null;
  const [s0, s1] = cuts;

  // Stations every meter and at the bends, each side as wide as `half` or as the building leaves behind a 0.3 m wall.
  const bends = at.filter(s => s > s0 + 0.5 && s < s1 - 0.5);
  const between = Array.from({ length: Math.ceil((s1 - s0) / STEP) - 1 }, (_, k) => s0 + (k + 1) * STEP)
    .filter(s => bends.every(b => Math.abs(b - s) > half));
  const stationAt = (s: number): Station & { s: number } => {
    const i = segmentAt(s), b = unit(i), a = bends.includes(s) ? unit(i - 1) : b, l = Math.hypot(a[0] + b[0], a[1] + b[1]);
    const n: P = [-(a[1] + b[1]) / l, (a[0] + b[0]) / l], p = pointAt(s, i);
    const room = (sign: 1 | -1) => Math.min(half * 2 / l, ...ringHits(ring, p, n).map(h => h.t * sign).filter(t => t > 1e-3).map(t => t - WALL_MIN));
    return { s, p, n, left: room(1), right: room(-1) };
  };
  // Where each side line leaves the building, on the ring.
  const corner = (s: number, sign: 1 | -1) => {
    const i = segmentAt(s), d = unit(i), p = pointAt(s, i), o: P = [p[0] - d[1] * half * sign, p[1] + d[0] * half * sign];
    const hit = ringHits(ring, o, d).sort((a, b) => Math.abs(a.t) - Math.abs(b.t))[0];
    return { s: s + hit.t, k: hit.k, p: [o[0] + d[0] * hit.t, o[1] + d[1] * hit.t] as P };
  };
  const ends = { left: [corner(s0, 1), corner(s1, 1)], right: [corner(s0, -1), corner(s1, -1)] };
  // Beside a slanted mouth one side is already out of the building: it keeps its full width there.
  const inside = [...between, ...bends].sort((a, b) => a - b).map(s => {
    const q = stationAt(s), within = ([a, b]: { s: number }[]) => s > a.s + 0.1 && s < b.s - 0.1;
    return { ...q, left: within(ends.left) ? q.left : half, right: within(ends.right) ? q.right : half };
  });
  const walk = (from: number, to: number): P[] => { // the ring's corners from one place on it to another
    const out: P[] = [], end = to > from ? to : to + ring.length;
    for (let k = Math.floor(from + 1e-9) + 1; k < end - 1e-9; k++) out.push(ring[k % ring.length]);
    return out;
  };
  const counterClockwise = ring.reduce((sum, a, i) => sum + cross(a, ring[(i + 1) % ring.length]), 0) > 0;
  const piece = (sign: 1 | -1): P[] => {
    const [a, b] = sign === 1 ? ends.left : ends.right;
    const around = (sign === 1) !== counterClockwise ? walk(a.k, b.k) : walk(b.k, a.k).reverse();
    const wall = inside.filter(q => q.s > a.s + 0.1 && q.s < b.s - 0.1).map((q): P => {
      const w = sign === 1 ? q.left : -q.right;
      return [q.p[0] + q.n[0] * w, q.p[1] + q.n[1] * w];
    });
    return [a.p, ...around, b.p, ...wall.reverse()];
  };
  const mouth = (s: number): Station => ({ ...stationAt(s), left: half, right: half });
  return { pieces: [piece(1), piece(-1)], stations: [mouth(s0), ...inside, mouth(s1)],
    mouths: [[ends.left[0].p, ends.right[0].p], [ends.left[1].p, ends.right[1].p]] };
}

interface XZ { x: number; z: number }

/** A passage as built, in world coordinates. */
export interface Passage {
  half: number;
  clear: number;
  /** Along the centre line from one opening to the other: the road's height `y` and the walls' distances. */
  stations: (XZ & { y: number; nx: number; nz: number; left: number; right: number })[];
  mouths: [[XZ, XZ], [XZ, XZ]];
  /** Per opening, how far a slanted ceiling edge reaches out past the last station. */
  lips: [number, number];
  /** Where the solid floors over the opening begin. */
  underside: number;
  /** The building's wall color. */
  color: THREE.Color;
}

export function passageFrom(
  carved: Carved, { half, clear }: PassageSpec, heightAt: (x: number, z: number) => number, color: THREE.Color,
): Passage {
  const world = ([x, n]: P): XZ => ({ x, z: -n });
  const stations = carved.stations.map(({ p, n, left, right }) =>
    ({ ...world(p), y: heightAt(p[0], -p[1]), nx: n[0], nz: -n[1], left, right }));
  const [a, b] = carved.mouths;
  const mouths: Passage['mouths'] = [[world(a[0]), world(a[1])], [world(b[0]), world(b[1])]];
  const lip = (corners: [XZ, XZ], end: XZ, next: XZ) => {
    const dx = end.x - next.x, dz = end.z - next.z, length = Math.hypot(dx, dz);
    return Math.max(0, ...corners.map(c => ((c.x - end.x) * dx + (c.z - end.z) * dz) / length));
  };
  const last = stations.length - 1;
  return {
    half, clear, stations, color, mouths,
    lips: [lip(mouths[0], stations[0], stations[1]), lip(mouths[1], stations[last], stations[last - 1])],
    underside: Math.max(...stations.map(s => s.y)) + clear + UNDERSIDE_GAP,
  };
}

export interface ChunkPassages { dispose(): void }

/** The ceilings, the walls over the openings and the light strips of a chunk's passages: three meshes at most. */
export function addPassages(
  parent: THREE.Object3D, passages: Passage[], walls: THREE.Material, kit: Pick<TunnelKit, 'arch' | 'strips'>,
): ChunkPassages {
  if (!passages.length) return { dispose() {} };
  const wall = new Batch(), ceiling = new Batch(), lights = new Batch();
  const gray = new THREE.Color(CEILING_COLOR), glow = new THREE.Color(LIGHT_COLOR);
  const down: V3 = [0, -1, 0];
  const flat = (batch: Batch, points: [V3, V3, V3, V3], normal: V3, color: THREE.Color) =>
    batch.quad(points, [normal, normal, normal, normal], [color, color, color, color]);

  for (const passage of passages) {
    const { stations, mouths, clear, underside, color, half } = passage;
    const last = stations.length - 1;
    /** The left and right end of the ceiling at a station; at the openings, on the outer wall. */
    const edge = stations.map((s, i): [V3, V3] => {
      const y = s.y + clear;
      if (i === 0 || i === last) {
        const [l, r] = mouths[i === 0 ? 0 : 1];
        return [[l.x, y, l.z], [r.x, y, r.z]];
      }
      return [[s.x + s.nx * s.left, y, s.z + s.nz * s.left], [s.x - s.nx * s.right, y, s.z - s.nz * s.right]];
    });
    const offsets = clear >= ROAD_CLEAR ? [-1, 1].map(side => side * (half - 0.5) / 2) : [0]; // a quarter of the road's width
    for (let i = 0; i < last; i++) {
      flat(ceiling, [edge[i][0], edge[i][1], edge[i + 1][1], edge[i + 1][0]], down, gray);
      for (const u of offsets) {
        const at = (s: Passage['stations'][number], o: number): V3 => [s.x + s.nx * o, s.y + clear - STRIP_DROP, s.z + s.nz * o];
        const [f, g] = [stations[i], stations[i + 1]], w = STRIP_WIDTH / 2;
        flat(lights, [at(f, u - w), at(f, u + w), at(g, u + w), at(g, u - w)], down, glow);
      }
    }
    for (const end of [0, 1]) {
      const [left, right] = edge[end === 0 ? 0 : last];
      // The face looks out of the building: square to the two corners, away from the next station.
      const here = stations[end === 0 ? 0 : last], next = stations[end === 0 ? 1 : last - 1];
      let nx = right[2] - left[2], nz = left[0] - right[0];
      const length = Math.hypot(nx, nz) * (nx * (here.x - next.x) + nz * (here.z - next.z) < 0 ? -1 : 1);
      nx /= length;
      nz /= length;
      flat(wall, [left, right, [right[0], underside, right[2]], [left[0], underside, left[2]]], [nx, 0, nz], color);
    }
  }

  const meshes: THREE.Mesh[] = [];
  const add = (batch: Batch, material: THREE.Material, name: string, casts: boolean, receives = casts) => {
    if (!batch.position.length) return;
    const mesh = batch.mesh(material);
    mesh.name = name;
    mesh.castShadow = casts;
    mesh.receiveShadow = receives;
    meshes.push(mesh);
  };
  add(wall, walls, 'passage walls', true);
  add(ceiling, kit.arch, 'passage ceilings', false, true); // the roof already keeps the sun out
  add(lights, kit.strips, 'passage lights', false);
  parent.add(...meshes);
  return {
    dispose() {
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
    },
  };
}

/** A point against a passage's centre line: how far beside it, how far beyond its openings, and the road's height. */
function project({ stations, lips }: Passage, x: number, z: number): { off: number; past: number; ground: number } {
  let best = Infinity, out = { off: Infinity, past: Infinity, ground: 0 };
  const last = stations.length - 2;
  for (let i = 0; i <= last; i++) {
    const a = stations[i], b = stations[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
    if (length === 0) continue;
    const raw = ((x - a.x) * dx + (z - a.z) * dz) / (length * length), t = Math.min(1, Math.max(0, raw));
    const r = Math.hypot(x - a.x - t * dx, z - a.z - t * dz);
    if (r >= best) continue;
    best = r;
    out = {
      off: Math.abs((x - a.x) * dz - (z - a.z) * dx) / length,
      past: Math.max(0, i === 0 ? -raw * length - lips[0] : 0, i === last ? (raw - 1) * length - lips[1] : 0),
      ground: a.y + (b.y - a.y) * t,
    };
  }
  return out;
}

/** The ceiling over a point in a passage, rising in front of its openings. For a car on the road's level. World height. */
export function passageCeiling(passages: Passage[], x: number, z: number, y: number): number | undefined {
  for (const passage of passages) {
    const { off, past, ground } = project(passage, x, z);
    if (past > ZONE || off > passage.half + past / 2 || Math.abs(y - ground) > LEVEL) continue;
    return ground + passage.clear + past * RISE;
  }
  return undefined;
}
