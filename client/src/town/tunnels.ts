import * as THREE from 'three';
import type { RoadFeature, TownFeature } from '@town-navigator/shared';
import { STEP, type Cover, type HeightField, type Portal, type RampCorner, type RampFace } from '../scene/heightField.ts';
import { deckProfile } from './roads.ts';
import {
  BRIDGE_SIDE_COLOR, CONCRETE, MIN_DRIVABLE_LAYER, gradeKindOf, gradeOf, roadStyle, roadSurfaceY, type Grade,
} from './roadStyles.ts';

/** Inside heights above the deck: walls up to the spring line, then one circular arc up to the crown. */
export const ARCH = { road: { spring: 3.0, crown: 5.5 }, path: { spring: 2.0, crown: 3.0 } };
export const ARCH_SEGMENTS = 16; // straight pieces across the arc
export const SLAB = 0.8, WALL = 0.4, KERB = 0.15;
export const MAX_DIP = 0.10; // grade from either portal
export const SKIRT_RUN = 1.5, SKIRT_MAX = 9; // the skirt falls 1 m per 1.5 m, at most 9 m out
export const COVER_STEP = 2.5; // meters between a bore's points
/** How far past the walls the cover shapes the mesh: a skirt cut off at SKIRT_MAX still slopes down over the cell it ends in. */
const COVER_REACH = SKIRT_MAX + 1.5 * COVER_STEP;
const WALKWAY = { road: 2.5, path: 0.5 }; // meters from the road's edge to the wall
const PORTAL_TOLERANCE = 0.5; // meters from a chain's end that still count as the end
const HIDE_MARGIN = 1;        // a path this far past a road bore's wall is still inside it
const RAMP = 25;              // meters in front of a road tunnel's portal that are graded
const RAMP_STEP = 2.5;
const RAMP_SHOULDER = 1;      // meters beside the road at the ramp's outer end; at the portal it is as wide as the box
const FOOT = 0.5;             // meters the headwall reaches into the ground
const RING_WIDTH = 0.4, RING_PROUD = 0.05;
const STRIP_WIDTH = 0.25, STRIP_DROP = 0.02;
const MAX_MITRE = 2;

const WALL_COLOR = 0xc4c7ca, RING_COLOR = 0xa3a8ae, SPRING_COLOR = 0x8d9197, CROWN_COLOR = 0x5f6369, LIGHT_COLOR = 0xfff1c4;

/** The arch a road of this layer gets. */
export const archOf = (layer: number) => (layer >= MIN_DRIVABLE_LAYER ? ARCH.road : ARCH.path);

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

/**
 * Deck height above sea level at chain distance s, for a bore needing `cover` over it: as deep as the bare ground asks
 * for, but no deeper than a 10% grade from either portal, and never above the straight grade between them.
 */
export function tunnelDeck(g: Grade, s: number, ground: number, cover: number): number {
  const straight = g.h0 + (g.h1 - g.h0) * clamp01(s / g.L);
  const deep = Math.min(straight, ground - cover);
  const fromPortals = Math.max(g.h0 - MAX_DIP * s, g.h1 - MAX_DIP * (g.L - s));
  return Math.max(deep, Math.min(straight, fromPortals));
}

export interface BorePoint { x: number; z: number; /** Chain distance, rising along the points. */ s: number; /** World height. */ deck: number }

/** A line across a ramp: its left and right end, seen from the tunnel. */
export interface RampStation {
  left: RampCorner;
  right: RampCorner;
  /** On the outermost line, where the ground takes over: every point from left to right where the ground bends. */
  bends?: RampCorner[];
}

/** One tunnel piece: a box with an arched inside, along a sampled center line. */
export interface Bore {
  id: string;
  /** The chain's grade; with ramps, its ends lie on the even grade from ramp to ramp instead of on the ground at the portals. */
  grade: Grade;
  /** The graded ramps in front of the portals, from the portal outward. */
  ramps: RampStation[][];
  drivable: boolean;
  /** Half the road's width. */
  road: number;
  /** Half widths inside and outside the walls. */
  inner: number;
  outer: number;
  spring: number;
  crown: number;
  /** Radius of the arc from the spring line to the crown. */
  radius: number;
  /** The road surface above the deck line. */
  surface: number;
  points: BorePoint[];
  /** Whether the first and last point are ends of the whole chain, where a headwall stands. */
  portals: { start: boolean; end: boolean };
  bbox: [minX: number, minZ: number, maxX: number, maxZ: number];
}

/** Height of the arch over the deck at lateral offset u (|u| ≤ inner). */
export function archHeight(b: Pick<Bore, 'spring' | 'crown' | 'radius'>, u: number): number {
  return b.crown - b.radius + Math.sqrt(Math.max(0, b.radius ** 2 - u * u));
}

/** The inside outline as (u, v) pairs, v above the deck: left wall up, arc across, right wall down. */
export function archProfile(b: Pick<Bore, 'inner' | 'spring' | 'crown' | 'radius'>): [u: number, v: number][] {
  const out: [number, number][] = [[-b.inner, -0.2], [-b.inner, b.spring]];
  for (let i = 1; i < ARCH_SEGMENTS; i++) {
    const u = -b.inner + (2 * b.inner * i) / ARCH_SEGMENTS;
    out.push([u, archHeight(b, u)]);
  }
  out.push([b.inner, b.spring], [b.inner, -0.2]);
  return out;
}

export function arcRadius(inner: number, spring: number, crown: number): number {
  const rise = crown - spring;
  return (inner * inner + rise * rise) / (2 * rise);
}

export interface Projection {
  /** Closest distance to the center line. */
  r: number;
  /** Signed offset, positive to the left of the points' direction. */
  u: number;
  /** Deck height at the closest point. */
  deck: number;
  /** Meters past the first or last point, along the bore's direction there; 0 between them. */
  pastStart: number;
  pastEnd: number;
}

/** A point against a bore's center line. */
export function project(b: Bore, x: number, z: number): Projection {
  const out: Projection = { r: Infinity, u: 0, deck: 0, pastStart: 0, pastEnd: 0 };
  const last = b.points.length - 2;
  for (let i = 0; i <= last; i++) {
    const p = b.points[i], q = b.points[i + 1];
    const dx = q.x - p.x, dz = q.z - p.z, length = Math.hypot(dx, dz);
    const raw = ((x - p.x) * dx + (z - p.z) * dz) / (length * length), t = clamp01(raw);
    const r = Math.hypot(x - (p.x + t * dx), z - (p.z + t * dz));
    if (r >= out.r) continue;
    out.r = r;
    out.u = ((x - p.x) * dz - (z - p.z) * dx) / length;
    out.deck = p.deck + (q.deck - p.deck) * t;
    out.pastStart = i === 0 ? Math.max(0, -raw * length) : 0;
    out.pastEnd = i === last ? Math.max(0, (raw - 1) * length) : 0;
  }
  return out;
}

/** The earth cover over a deck at lateral distance r: the slab's top over the box, then a skirt falling 1 m per 1.5 m. */
export function coverAt(b: Pick<Bore, 'outer' | 'crown'>, deck: number, r: number): number {
  const top = deck + b.crown + SLAB;
  if (r <= b.outer) return top;
  const d = r - b.outer;
  return d > SKIRT_MAX ? -Infinity : top - d / SKIRT_RUN;
}

/** The bore's portals, each with the unit vector that points into the bore. */
export function portalsOf(b: Bore): Portal[] {
  const reach = b.outer + COVER_REACH, out: Portal[] = [];
  const add = (p: BorePoint, q: BorePoint) => {
    const length = Math.hypot(q.x - p.x, q.z - p.z);
    out.push({ x: p.x, z: p.z, dx: (q.x - p.x) / length, dz: (q.z - p.z) / length, reach });
  };
  const { points } = b;
  if (b.portals.start) add(points[0], points[1]);
  if (b.portals.end) add(points[points.length - 1], points[points.length - 2]);
  return out;
}

/** The bore as the height field sees it: an earth cover that stops at its portals. */
export function coverOf(b: Bore): Cover {
  const portals = portalsOf(b);
  /** The side of a portal the point counts to. A hint near the portal decides it, so both sides can be asked on its line. */
  const outside = (x: number, z: number, side?: { x: number; z: number }) => portals.some(p => {
    const along = (x - p.x) * p.dx + (z - p.z) * p.dz;
    if (Math.abs((x - p.x) * p.dz - (z - p.z) * p.dx) > p.reach || Math.abs(along) > 2 * COVER_STEP) return false;
    // Without a hint, a hair inside the line still counts as outside: a road ends on it.
    return side ? (side.x - p.x) * p.dx + (side.z - p.z) * p.dz < 0 : along < 0.05;
  });
  return {
    bbox: b.bbox,
    portals,
    // The cuttings that lead into a path's tunnel (TN-61) use the fine mesh: on the same cells, no crack opens between them.
    fine: !b.drivable,
    at(x, z, side) {
      if (outside(x, z, side)) return -Infinity;
      const p = project(b, x, z);
      const pastStart = b.portals.start && p.pastStart > 0, pastEnd = b.portals.end && p.pastEnd > 0;
      // Past a portal, only a hint from inside still sees the cover (a mesh triangle that the portal cuts).
      if ((pastStart || pastEnd) && (!side || Math.max(p.pastStart, p.pastEnd) > 2 * COVER_STEP)) return -Infinity;
      return coverAt(b, p.deck, pastStart || pastEnd ? Math.abs(p.u) : p.r);
    },
    ramps: b.ramps.flatMap(stations => stations.slice(1).flatMap((next, i): RampFace[] => {
      const { left, right } = stations[i];
      const edge = next.bends ?? [next.left, next.right];
      return [[left, right, next.right], ...edge.slice(1).map((p, k): RampFace => [left, p, edge[k]])];
    })),
  };
}

export interface BorePlan {
  bores: Bore[];
  /** Paths that run inside a road's bore: its walkways stand in for them. */
  hidden: Set<TownFeature>;
  boreOf: Map<TownFeature, Bore>;
}

interface XZ { x: number; z: number }

/** The first `length` meters of a line, with a point at least every RAMP_STEP. */
function walk(line: [number, number][], length: number): (XZ & { s: number })[] {
  const out: (XZ & { s: number })[] = [{ x: line[0][0], z: line[0][1], s: 0 }];
  let s = 0;
  for (let i = 0; i + 1 < line.length && s < length; i++) {
    const [ax, az] = line[i], [bx, bz] = line[i + 1], full = Math.hypot(bx - ax, bz - az);
    if (full === 0) continue;
    const used = Math.min(full, length - s), steps = Math.ceil(used / RAMP_STEP);
    for (let k = 1; k <= steps; k++) {
      const t = used * k / steps;
      out.push({ x: ax + (bx - ax) * t / full, z: az + (bz - az) * t / full, s: s + t });
    }
    s += used;
  }
  return out;
}

/** The roads that lead into a whole road tunnel, walked outward from its first and last chain point. Null when the piece is
 *  only a part of its chain, or no road meets one of its ends: the tunnel then keeps the grade between its portals. */
function approachesOf(line: [number, number][], grade: Grade, features: TownFeature[], field: Pick<HeightField, 'groundAt'>) {
  const near = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= PORTAL_TOLERANCE;
  const length = line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line[i][0], p[1] - line[i][1]), 0);
  if (Math.abs(length - grade.L) > 2 * PORTAL_TOLERANCE) return null;
  const from = (end: [number, number]) => {
    for (const { geometry, properties } of features) {
      if (geometry.type !== 'LineString' || gradeKindOf(properties)) continue;
      if ((roadStyle(properties)?.layer ?? -1) < MIN_DRIVABLE_LAYER) continue;
      const road = geometry.coordinates.map(([x, y]): [number, number] => [x, -y]);
      if (near(road[road.length - 1], end)) road.reverse();
      if (!near(road[0], end)) continue;
      const path = walk(road, RAMP);
      if (path.length > 1 && path.every(p => field.groundAt(p.x, p.z) !== 0)) return path;
    }
    return null;
  };
  const first = from(line[0]), last = from(line[line.length - 1]);
  if (!first || !last) return null;
  return grade.dir > 0 ? { start: first, end: last } : { start: last, end: first };
}

/** One even grade from the outer end of one ramp, through the tunnel, to the outer end of the other. */
function evenGrade(grade: Grade, { start, end }: { start: (XZ & { s: number })[]; end: (XZ & { s: number })[] }, field: Pick<HeightField, 'groundAt' | 'datum'>): Grade {
  const a = start[start.length - 1], b = end[end.length - 1];
  const from = field.groundAt(a.x, a.z) + field.datum, to = field.groundAt(b.x, b.z) + field.datum;
  const slope = (to - from) / (a.s + grade.L + b.s);
  return { ...grade, h0: from + slope * a.s, h1: to - slope * b.s };
}

/** A ramp from a portal (whose next point into the bore is `inner`) along its road: level across, then turning into the ground's own slope. */
function rampOf(path: (XZ & { s: number })[], portal: BorePoint, inner: XZ, wide: number, narrow: number, field: Pick<HeightField, 'groundAt'>): RampStation[] {
  const last = path[path.length - 1], outerY = field.groundAt(last.x, last.z);
  const frames = framesOf(path);
  // The first line across is the portal's own, so the ramp meets the headwall and the tunnel's floor.
  const out = Math.hypot(portal.x - inner.x, portal.z - inner.z);
  frames[0] = { at: { ...path[0], x: portal.x, z: portal.z }, nx: (portal.z - inner.z) / out, nz: -(portal.x - inner.x) / out, mitre: 1 };
  const stations = frames.map(({ at, nx, nz }): RampStation => {
    const t = at.s / last.s, half = wide + (narrow - wide) * t, y = portal.deck + (outerY - portal.deck) * t;
    const ground = field.groundAt(at.x, at.z), settle = THREE.MathUtils.smoothstep(t, 0.4, 1);
    const corner = (side: number) => {
      const x = at.x + nx * half * side, z = at.z + nz * half * side;
      return { x, z, y: y + (field.groundAt(x, z) - ground) * settle }; // only the ground's slope across, not its hump along the road
    };
    return { left: corner(1), right: corner(-1) };
  });
  const end = stations[stations.length - 1];
  end.bends = groundBends(end.left, end.right, field);
  return stations;
}

/** The points of a line where it crosses the terrain's cells and their diagonals, both ends included: the ground is straight between them. */
function groundBends(a: RampCorner, b: RampCorner, field: Pick<HeightField, 'groundAt'>): RampCorner[] {
  const ts = [0, 1];
  for (const axis of [(p: XZ) => p.x, (p: XZ) => -p.z, (p: XZ) => p.x + p.z]) {
    const from = axis(a) / STEP, to = axis(b) / STEP;
    for (let k = Math.ceil(Math.min(from, to)); k <= Math.max(from, to); k++) if (from !== to) ts.push((k - from) / (to - from));
  }
  return ts.sort((p, q) => p - q).filter((t, i) => i === 0 || t - ts[i - 1] > 1e-6).map(t => {
    const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
    return { x, z, y: field.groundAt(x, z) };
  });
}

/** The bores of the graded tunnels among the features. None with Heights off. */
export function planBores(features: TownFeature[], field: Pick<HeightField, 'groundAt' | 'datum' | 'enabled'>): BorePlan {
  const plan: BorePlan = { bores: [], hidden: new Set(), boreOf: new Map() };
  if (!field.enabled) return plan;
  const tunnels = features.flatMap(feature => {
    if (feature.geometry.type !== 'LineString' || gradeKindOf(feature.properties) !== 'tunnel') return [];
    const style = roadStyle(feature.properties), grade = gradeOf(feature.properties);
    return style && grade ? [{ feature: feature as RoadFeature, style, grade, drivable: style.layer >= MIN_DRIVABLE_LAYER }] : [];
  }).sort((a, b) => Number(b.drivable) - Number(a.drivable));

  for (const { feature, style, grade: stamped, drivable } of tunnels) {
    const line = feature.geometry.coordinates.map(([x, y]): [number, number] => [x, -y]);
    if (!drivable && plan.bores.some(b => b.drivable && line.every(([x, z]) => project(b, x, z).r <= b.inner + HIDE_MARGIN))) {
      plan.hidden.add(feature);
      continue;
    }
    const { spring, crown } = archOf(style.layer);
    const ways = drivable ? approachesOf(line, stamped, features, field) : null;
    const grade = ways ? evenGrade(stamped, ways, field) : stamped;
    const points: BorePoint[] = [];
    const along: number[] = [];
    const profile = deckProfile(line, (d, x, z) => {
      const s = grade.s0 + grade.dir * d;
      along.push(s);
      return tunnelDeck(grade, s, field.groundAt(x, z) + field.datum, crown + SLAB) - field.datum;
    }, COVER_STEP);
    profile.forEach((p, i) => points.push({ x: p.x, z: p.z, s: along[i], deck: p.y }));
    if (points.length < 2) continue;
    if (grade.dir < 0) points.reverse();
    const road = style.width / 2, inner = road + (drivable ? WALKWAY.road : WALKWAY.path), outer = inner + WALL, reach = outer + COVER_REACH;
    const ramps = ways ? [rampOf(ways.start, points[0], points[1], outer, road + RAMP_SHOULDER, field),
      rampOf(ways.end, points[points.length - 1], points[points.length - 2], outer, road + RAMP_SHOULDER, field)] : [];
    const rim = ramps.flat().flatMap(s => [s.left, s.right]);
    const xs = [...points, ...rim].map(p => p.x), zs = [...points, ...rim].map(p => p.z);
    const bore: Bore = {
      grade, ramps,
      id: String(feature.id ?? feature.properties['@id'] ?? ''),
      drivable, road, inner, outer, spring, crown,
      radius: arcRadius(inner, spring, crown),
      surface: roadSurfaceY(style),
      points,
      portals: {
        start: Math.abs(points[0].s) <= PORTAL_TOLERANCE,
        end: Math.abs(points[points.length - 1].s - grade.L) <= PORTAL_TOLERANCE,
      },
      bbox: [Math.min(...xs) - reach, Math.min(...zs) - reach, Math.max(...xs) + reach, Math.max(...zs) + reach],
    };
    plan.bores.push(bore);
    plan.boreOf.set(feature, bore);
  }
  return plan;
}

/** The deck's height at a point between a bore's walls, undefined outside. A piece's cut end reaches a little on, to meet the next. */
export function floorOf(b: Bore, x: number, z: number): number | undefined {
  const [minX, minZ, maxX, maxZ] = b.bbox;
  if (x < minX || x > maxX || z < minZ || z > maxZ) return undefined;
  const p = project(b, x, z);
  if (p.r > b.inner || (p.pastStart > 0 && b.portals.start) || (p.pastEnd > 0 && b.portals.end)) return undefined;
  return p.deck;
}

const CEILING_RISE = 0.5; // in front of a portal the limit rises this much per meter away from it, so the camera glides down to the arch
const CEILING_ZONE = 20;  // meters outside a road tunnel's portal: a car this far out may still have its camera in the bore. Roads only pass by a path's portal
// How far a car may be above or below the deck at the asked point and still belong to the bore. Above: less than the slab's top,
// where a road over it runs. Below: the point is up to 10 m behind the car, and the road can drop steeply out of a portal.
const CEILING_ABOVE = 4, CEILING_BELOW = 10;

/** The arch over a point inside a bore, or up to 20 m outside its portals, for a car at height y. World height. */
export function ceilingOf(bores: Bore[], x: number, z: number, y: number): number | undefined {
  let best: number | undefined, closest = Infinity;
  for (const b of bores) {
    const [minX, minZ, maxX, maxZ] = b.bbox;
    if (x < minX - CEILING_ZONE || x > maxX + CEILING_ZONE || z < minZ - CEILING_ZONE || z > maxZ + CEILING_ZONE) continue;
    const p = project(b, x, z);
    const past = Math.max(p.pastStart, p.pastEnd);
    if (Math.abs(p.u) > b.inner + past / 2) continue; // the road may bend away outside
    const zone = b.drivable ? CEILING_ZONE : 0;
    if (p.pastStart > (b.portals.start ? zone : 0) || p.pastEnd > (b.portals.end ? zone : 0)) continue;
    if (y - p.deck > Math.min(CEILING_ABOVE, b.crown + SLAB - 1) || p.deck - y > CEILING_BELOW) continue;
    const level = Math.abs(y - p.deck);
    if (level < closest) { closest = level; best = p.deck + archHeight(b, Math.min(Math.abs(p.u), b.inner)) + past * CEILING_RISE; }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Meshes.

/** Built once, shared by every chunk. Colors are in the vertices, so a tile's bores need three draw calls. */
export interface TunnelKit {
  /** Headwalls, arch rings, inner walls and walkways. */
  concrete: THREE.MeshLambertMaterial;
  arch: THREE.MeshLambertMaterial;
  strips: THREE.MeshBasicMaterial;
}

export function createTunnelKit(): TunnelKit {
  return {
    concrete: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    // Faces down, where the scene's light hardly reaches: the glow stands in for what the light strips would throw on it.
    arch: new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x4a4c50 }),
    strips: new THREE.MeshBasicMaterial({ color: LIGHT_COLOR, side: THREE.DoubleSide }),
  };
}

export interface ChunkTunnels {
  /** Walls, arches and headwalls, for camera collision. */
  occluders: THREE.Mesh[];
  dispose(): void;
}

export type V3 = [x: number, y: number, z: number];

/** Collects triangles with a normal and a color per vertex, wound to face along their normals. */
export class Batch {
  position: number[] = [];
  normal: number[] = [];
  color: number[] = [];

  tri(points: [V3, V3, V3], normals: [V3, V3, V3], colors: [THREE.Color, THREE.Color, THREE.Color]): void {
    const [a, b, c] = points, n = normals[0];
    const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], f = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const facing = (e[1] * f[2] - e[2] * f[1]) * n[0] + (e[2] * f[0] - e[0] * f[2]) * n[1] + (e[0] * f[1] - e[1] * f[0]) * n[2];
    for (const k of facing < 0 ? [0, 2, 1] : [0, 1, 2]) {
      this.position.push(...points[k]);
      this.normal.push(...normals[k]);
      this.color.push(colors[k].r, colors[k].g, colors[k].b);
    }
  }

  /** A quad a-b-c-d around its edge. */
  quad(p: [V3, V3, V3, V3], n: [V3, V3, V3, V3], c: [THREE.Color, THREE.Color, THREE.Color, THREE.Color]): void {
    this.tri([p[0], p[1], p[2]], [n[0], n[1], n[2]], [c[0], c[1], c[2]]);
    this.tri([p[0], p[2], p[3]], [n[0], n[2], n[3]], [c[0], c[2], c[3]]);
  }

  mesh(material: THREE.Material): THREE.Mesh {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    if ((material as THREE.MeshLambertMaterial).vertexColors) geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    return new THREE.Mesh(geometry, material);
  }
}

/** A bore point with its left normal, mitred at bends so the rings of two segments meet. */
interface Frame<P> { at: P; nx: number; nz: number; /** The normal's length. */ mitre: number }

export function framesOf<P extends { x: number; z: number }>(points: P[]): Frame<P>[] {
  const normal = (p: P, q: P) => {
    const length = Math.hypot(q.x - p.x, q.z - p.z);
    return [(q.z - p.z) / length, -(q.x - p.x) / length];
  };
  return points.map((p, i) => {
    const before = i > 0 ? normal(points[i - 1], p) : normal(p, points[i + 1]);
    const after = i + 1 < points.length ? normal(p, points[i + 1]) : before;
    const mx = before[0] + after[0], mz = before[1] + after[1], length = Math.hypot(mx, mz) || 1;
    const mitre = Math.min(MAX_MITRE, 2 / length); // 1 / cos(half the bend)
    return { at: p, nx: mx / length * mitre, nz: mz / length * mitre, mitre };
  });
}

function addInterior(b: Bore, concrete: Batch, arch: Batch, strips: Batch): void {
  const frames = framesOf(b.points);
  const at = (f: Frame<BorePoint>, u: number, v: number): V3 => [f.at.x + f.nx * u, f.at.deck + v, f.at.z + f.nz * u];
  /** A direction (across, up) of the section as a unit world vector. */
  const facing = (f: Frame<BorePoint>, across: number, up: number): V3 => [f.nx / f.mitre * across, up, f.nz / f.mitre * across];
  const wall = new THREE.Color(WALL_COLOR), kerb = new THREE.Color(CONCRETE), light = new THREE.Color(LIGHT_COLOR);
  const springColor = new THREE.Color(SPRING_COLOR), crownColor = new THREE.Color(CROWN_COLOR);
  const profile = archProfile(b), center = b.crown - b.radius;
  const shade = (v: number) => springColor.clone().lerp(crownColor, clamp01((v - b.spring) / (b.crown - b.spring)));
  const walk = b.surface + KERB;

  for (let i = 0; i + 1 < frames.length; i++) {
    const f = frames[i], g = frames[i + 1];
    /** One strip of the section, between two (u, v) points, with the section's normal at each. */
    const span = (batch: Batch, p: [number, number], q: [number, number], np: [number, number], nq: [number, number], cp: THREE.Color, cq: THREE.Color) =>
      batch.quad(
        [at(f, ...p), at(g, ...p), at(g, ...q), at(f, ...q)],
        [facing(f, ...np), facing(g, ...np), facing(g, ...nq), facing(f, ...nq)],
        [cp, cp, cq, cq]);
    for (let k = 0; k + 1 < profile.length; k++) {
      const p = profile[k], q = profile[k + 1];
      if (k === 0 || k === profile.length - 2) {
        const inward: [number, number] = [k === 0 ? 1 : -1, 0];
        span(concrete, p, q, inward, inward, wall, wall);
      } else {
        const toCenter = ([u, v]: [number, number]): [number, number] => [-u / b.radius, (center - v) / b.radius];
        span(arch, p, q, toCenter(p), toCenter(q), shade(p[1]), shade(q[1]));
      }
    }
    for (const side of [1, -1]) {
      span(concrete, [side * b.road, walk], [side * b.inner, walk], [0, 1], [0, 1], kerb, kerb);
      span(concrete, [side * b.road, -0.2], [side * b.road, walk], [-side, 0], [-side, 0], kerb, kerb);
      if (!b.drivable) continue;
      const u0 = side * (b.road / 2 - STRIP_WIDTH / 2), u1 = side * (b.road / 2 + STRIP_WIDTH / 2);
      span(strips, [u0, archHeight(b, u0) - STRIP_DROP], [u1, archHeight(b, u1) - STRIP_DROP], [0, -1], [0, -1], light, light);
    }
  }
}

/** The concrete wall across a portal: up to the cover, down into the ground, with the bore's arched mouth cut out. */
function addHeadwall(b: Bore, portal: Portal, deck: number, field: HeightField, concrete: Batch): void {
  const across = [portal.dz, -portal.dx];
  const at = (u: number, y: number, out = 0): V3 => [portal.x + across[0] * u - portal.dx * out, y, portal.z + across[1] * u - portal.dz * out];
  const n = Math.ceil(portal.reach * 4);
  const samples = Array.from({ length: 2 * n + 1 }, (_, i) => {
    const u = (i - n) / n * portal.reach, [x, , z] = at(u, 0);
    // Each side's own surface, so the wall gives way where the ramp of a tunnel beside this one passes.
    const above = field.heightAt(x, z, { x: x + portal.dx * 0.1, z: z + portal.dz * 0.1 });
    const below = field.heightAt(x, z, { x: x - portal.dx * 0.1, z: z - portal.dz * 0.1 });
    return { u, ground: below, top: Math.max(below, above), bottom: Math.min(below, above, deck) - FOOT };
  });
  // Where the cover has met the ground there is nothing to hold back.
  const stands = samples.map(s => s.top > s.ground + 0.005 || Math.abs(s.u) <= b.outer);
  const standing = samples.slice(Math.max(0, stands.indexOf(true) - 1), stands.lastIndexOf(true) + 2);
  // Points on a straight stretch add nothing to the outline.
  const straight = (a: number, b: number, c: number) => Math.abs(a - 2 * b + c) < 1e-3;
  const wall = standing.filter((s, i) => {
    const p = standing[i - 1], q = standing[i + 1];
    return !p || !q || !straight(p.top, s.top, q.top) || !straight(p.bottom, s.bottom, q.bottom);
  });

  const outline = [...wall.map(s => new THREE.Vector2(s.u, s.top)), ...wall.reverse().map(s => new THREE.Vector2(s.u, s.bottom))];
  const profile = archProfile(b);
  // The mouth ends at the floor, walkways and road, so a portal on a slope has a sill on its low side instead of a gap.
  const walk = b.surface + KERB, floor: [number, number][] = [[b.inner, walk], [b.road, walk], [b.road, b.surface], [-b.road, b.surface], [-b.road, walk], [-b.inner, walk]];
  const hole = [...profile.slice(1, -1), ...floor].map(([u, v]) => new THREE.Vector2(u, deck + v));
  const corners = [...outline, ...hole];
  const face: V3 = [-portal.dx, 0, -portal.dz], gray = new THREE.Color(BRIDGE_SIDE_COLOR), light = new THREE.Color(RING_COLOR);
  // triangulateShape wants the outline counter-clockwise and the hole clockwise.
  if (THREE.ShapeUtils.isClockWise(outline)) outline.reverse();
  if (!THREE.ShapeUtils.isClockWise(hole)) hole.reverse();
  corners.splice(0, corners.length, ...outline, ...hole);
  for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(outline, [hole])) {
    concrete.tri([at(corners[i].x, corners[i].y), at(corners[j].x, corners[j].y), at(corners[k].x, corners[k].y)], [face, face, face], [gray, gray, gray]);
  }

  // The lighter ring around the mouth, from spring line to spring line.
  const center = b.crown - b.radius, arc = profile.slice(1, -1);
  const rim = ([u, v]: [number, number]): [number, number] => [u * (1 + RING_WIDTH / b.radius), v + (v - center) * RING_WIDTH / b.radius];
  for (let i = 0; i + 1 < arc.length; i++) {
    const p = arc[i], q = arc[i + 1], [pu, pv] = rim(p), [qu, qv] = rim(q);
    concrete.quad(
      [at(p[0], deck + p[1], RING_PROUD), at(q[0], deck + q[1], RING_PROUD), at(qu, deck + qv, RING_PROUD), at(pu, deck + pv, RING_PROUD)],
      [face, face, face, face], [light, light, light, light]);
  }
}

/** Concrete along both sides of a ramp, from its surface to the ground beside it, whichever is higher. */
function addRetainingWalls(ramp: RampStation[], field: HeightField, concrete: Batch): void {
  const gray = new THREE.Color(BRIDGE_SIDE_COLOR);
  for (const side of ['left', 'right'] as const) {
    const other = side === 'left' ? 'right' : 'left';
    for (let i = 0; i + 1 < ramp.length; i++) {
      const a = ramp[i][side], b = ramp[i + 1][side], across = ramp[i][other];
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      if (length < 1e-6) continue;
      // The unit vector across the wall, away from the ramp.
      let ox = (b.z - a.z) / length, oz = -(b.x - a.x) / length;
      if (ox * (across.x - a.x) + oz * (across.z - a.z) > 0) { ox = -ox; oz = -oz; }
      const steps = Math.ceil(length / 0.5);
      const at = (k: number) => {
        const t = k / steps, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t, y = a.y + (b.y - a.y) * t;
        // The hint stays off the joints, where the next stretch of a bent ramp may begin.
        const beside = field.heightAt(x, z, { x: x + ox * 0.05, z: z + oz * 0.05 });
        return { x, z, low: Math.min(y, beside), high: Math.max(y, beside), cut: beside > y };
      };
      for (let k = 0; k < steps; k++) {
        const p = at(k), q = at(k + 1);
        if (p.high - p.low < 0.02 && q.high - q.low < 0.02) continue;
        const face: V3 = p.cut || q.cut ? [-ox, 0, -oz] : [ox, 0, oz];
        concrete.quad(
          [[p.x, p.low - 0.1, p.z], [q.x, q.low - 0.1, q.z], [q.x, q.high, q.z], [p.x, p.high, p.z]],
          [face, face, face, face], [gray, gray, gray, gray]);
      }
    }
  }
}

/** Draws the bores: one mesh for the concrete, one for the arches and one for the light strips. */
export function addTunnels(parent: THREE.Object3D, bores: Bore[], kit: TunnelKit, field: HeightField): ChunkTunnels {
  if (!bores.length) return { occluders: [], dispose() {} };
  const concrete = new Batch(), arch = new Batch(), strips = new Batch();
  for (const b of bores) {
    addInterior(b, concrete, arch, strips);
    for (const ramp of b.ramps) addRetainingWalls(ramp, field, concrete);
    const portals = portalsOf(b);
    if (b.portals.start) addHeadwall(b, portals[0], b.points[0].deck, field, concrete);
    if (b.portals.end) addHeadwall(b, portals[portals.length - 1], b.points[b.points.length - 1].deck, field, concrete);
  }
  const concreteMesh = concrete.mesh(kit.concrete), archMesh = arch.mesh(kit.arch);
  concreteMesh.name = 'tunnel concrete';
  archMesh.name = 'tunnel arches';
  concreteMesh.castShadow = concreteMesh.receiveShadow = true;
  archMesh.castShadow = archMesh.receiveShadow = true; // keeps the sun out of the bore, also under a hill, which casts none
  const meshes = [concreteMesh, archMesh];
  if (strips.position.length) {
    const lights = strips.mesh(kit.strips);
    lights.name = 'tunnel lights';
    meshes.push(lights);
  }
  parent.add(...meshes);
  return {
    occluders: [concreteMesh, archMesh],
    dispose() {
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
    },
  };
}
