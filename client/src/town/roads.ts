import * as THREE from 'three';
import type { RoadFeature, TownFeature } from '@town-navigator/shared';
import type { Point2 } from './geometry.ts';
import type { HeightField, Portal } from '../scene/heightField.ts';
import { clip, cutToCells, drapePolygons, drapeTriangles, type P } from './drape.ts';
import { BRIDGE_SIDE_COLOR, CONCRETE, MIN_DRIVABLE_LAYER, ROAD_LINE_Y, ROAD_RANK_GAP, deckAt, gradeKindOf, gradeOf, isBridgeEnd, liftAt, liftOf, onewayOf, roadStyle, roadSurfaceY, type RoadStyle } from './roadStyles.ts';
import { archOf, COVER_STEP, framesOf, SLAB, tunnelDeck, type BorePlan } from './tunnels.ts';
import { createStreetLabels, type LabelKit, type Lay, type StreetLabels } from './streetLabels.ts';

const LINE_WIDTH = 0.25;
const DASH_LENGTH = 2.2;
const DASH_SPACING = 5;
const JOINT_SEGMENTS = 12;
const PASSAGE_FLOOR_SIDE = 0.5; // meters of concrete beside a road that runs through a building, up to its wall
const DECK_STEP = 10;     // meters between the samples of a graded deck
export const BRIDGE_SIDE = 0.8;  // meters: the thickness of a bridge deck

export { ROAD_LINE_Y };

export interface StreetSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfWidth: number;
  name: string | undefined;
  drivable: boolean;
  /** 1: traffic runs a to b only, -1: b to a only, 0: both ways. */
  oneway: 0 | 1 | -1;
  /** World height of the deck at a and b, on bridge and tunnel segments with Heights on (TN-51). */
  ya?: number;
  yb?: number;
  /** World heights of that deck at evenly spaced points from a to b, both included: a tunnel's deck dips between its ends (TN-54). */
  ys?: number[];
  /** The segment runs in a bore, which gives the drivable height from wall to wall. */
  inBore?: true;
}

/** The deck's height a fraction t of the way from a to b, for a segment with `ya` and `yb`. */
export function deckOf({ ya, yb, ys }: StreetSegment, t: number): number {
  if (!ys || ys.length < 2) return ya! + (yb! - ya!) * t;
  const at = t * (ys.length - 1), i = Math.min(Math.floor(at), ys.length - 2);
  return ys[i] + (ys[i + 1] - ys[i]) * (at - i);
}

export interface StartPosition {
  x: number;
  z: number;
  heading: number;
  /** The deck height when the road is a bridge or tunnel with Heights on (TN-51); without it, the ground. */
  y?: number;
}

/** A bridge piece's deck with Heights on: what its rails, piers and abutments stand on (TN-55). */
export interface BridgeDeck {
  points: DeckPoint[];
  halfWidth: number;
  /** The road surface above the points. The deck is BRIDGE_SIDE thick under it. */
  surface: number;
  /** Whether the first and last point are ends of the whole bridge. */
  ends: [boolean, boolean];
}

export interface RoadNetwork {
  segments: StreetSegment[];
  decks: BridgeDeck[];
  labels: StreetLabels;
  /** Removes the roads from the scene and frees their geometries. Kit materials stay. */
  dispose(): void;
}

/** Built once: one surface material per color and the center line material, shared by every chunk. */
export interface RoadKit {
  surface(color: number): THREE.MeshLambertMaterial;
  line: THREE.MeshBasicMaterial;
  /** The side face under a bridge deck. */
  side: THREE.MeshLambertMaterial;
}

export function createRoadKit(): RoadKit {
  const surfaces = new Map<number, THREE.MeshLambertMaterial>();
  return {
    surface(color) {
      let material = surfaces.get(color);
      if (!material) {
        material = new THREE.MeshLambertMaterial({ color });
        surfaces.set(color, material);
      }
      return material;
    },
    line: new THREE.MeshBasicMaterial({ color: 0xf5f1d0 }),
    side: new THREE.MeshLambertMaterial({ color: BRIDGE_SIDE_COLOR, side: THREE.DoubleSide }),
  };
}

interface SurfaceBucket {
  layer: number;
  color: number;
  /** Flat triangles (y = 0, z = -north). Draped, they are cut to the terrain's cells and lifted. */
  positions: number[];
  /** Draped only: round joints where the ground dips, as east, north outlines, cut and lifted like the triangles. */
  discs: P[][];
  /** Draped only: triangles already at their world height (joints, graded decks) and their normals. */
  fixed: number[];
  fixedNormals: number[];
}

export function addQuad(out: number[], ax: number, az: number, bx: number, bz: number, halfWidth: number): void {
  const length = Math.hypot(bx - ax, bz - az);
  const sx = (bz - az) / length * halfWidth;
  const sz = -(bx - ax) / length * halfWidth;
  out.push(
    ax + sx, 0, az + sz, ax - sx, 0, az - sz, bx - sx, 0, bz - sz,
    ax + sx, 0, az + sz, bx - sx, 0, bz - sz, bx + sx, 0, bz + sz
  );
}

/** The quad of addQuad as an east, north outline. */
function outline(ax: number, az: number, bx: number, bz: number, halfWidth: number): P[] {
  const length = Math.hypot(bx - ax, bz - az), sx = (bz - az) / length * halfWidth, sz = -(bx - ax) / length * halfWidth;
  return [[ax + sx, -az - sz], [ax - sx, -az + sz], [bx - sx, -bz + sz], [bx + sx, -bz - sz]];
}

export function addDisc(out: number[], x: number, z: number, radius: number): void {
  const point = (i: number) => {
    const angle = (i / JOINT_SEGMENTS) * Math.PI * 2;
    return [x + Math.cos(angle) * radius, 0, z + Math.sin(angle) * radius];
  };
  for (let i = 0; i < JOINT_SEGMENTS; i++) out.push(x, 0, z, ...point(i + 1), ...point(i));
}

const GATE_TOLERANCE = 0.5; // meters between a road's end and the portal it runs into

/** The part of flat triangles that lies in front of a tunnel's portal, or behind a bridge's end. Keeps the winding. */
function keepOutside(flat: number[], gate: Portal): number[] {
  const sign = gate.abutment ? 1 : -1;
  const out: number[] = [];
  for (let k = 0; k + 8 < flat.length; k += 9) {
    const tri: P[] = [[flat[k], -flat[k + 2]], [flat[k + 3], -flat[k + 5]], [flat[k + 6], -flat[k + 8]]];
    const kept = clip(tri, ([x, n]) => sign * ((x - gate.x) * gate.dx + (-n - gate.z) * gate.dz));
    for (let c = 1; c + 1 < kept.length; c++) for (const [x, n] of [kept[0], kept[c], kept[c + 1]]) out.push(x, 0, -n);
  }
  return out;
}

/** A quad from a to b like addQuad, with a height at each end. */
function addSlopedQuad(out: number[], ax: number, ay: number, az: number, bx: number, by: number, bz: number, halfWidth: number): void {
  const length = Math.hypot(bx - ax, bz - az);
  const sx = (bz - az) / length * halfWidth;
  const sz = -(bx - ax) / length * halfWidth;
  out.push(
    ax + sx, ay, az + sz, ax - sx, ay, az - sz, bx - sx, by, bz - sz,
    ax + sx, ay, az + sz, bx - sx, by, bz - sz, bx + sx, by, bz + sz
  );
}

const BEND = 0.002; // meters a straight dash or a round joint may be off the ground in its middle: half of what the street labels lie above the road

/**
 * Center line dashes along a to b. `yAt` gives the height at a dash end; without it the dashes are flat at y = 0.
 * On the ground (`bent` given) a dash that the road bends or tilts under goes to `bent` instead, as an east, north outline,
 * to be cut to the ground: a straight, level one would sink in or stick out.
 */
function addDashes(
  out: number[], ax: number, az: number, bx: number, bz: number, length: number, travelled: number,
  yAt?: (x: number, z: number) => number, bent?: P[][],
): void {
  const ux = (bx - ax) / length, uz = (bz - az) / length;
  const end = travelled + length;
  for (let dash = Math.floor(travelled / DASH_SPACING) * DASH_SPACING; dash < end; dash += DASH_SPACING) {
    const from = Math.max(dash, travelled) - travelled;
    const to = Math.min(dash + DASH_LENGTH, end) - travelled;
    if (to > from) {
      const x0 = ax + ux * from, z0 = az + uz * from, x1 = ax + ux * to, z1 = az + uz * to;
      if (!yAt) { addQuad(out, x0, z0, x1, z1, LINE_WIDTH / 2); continue; }
      const y0 = yAt(x0, z0), y1 = yAt(x1, z1);
      const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, middle = yAt(mx, mz);
      const uneven = () => Math.abs(middle - (y0 + y1) / 2) > BEND
        || Math.abs(yAt(mx - uz * LINE_WIDTH / 2, mz + ux * LINE_WIDTH / 2) - middle) > BEND;
      if (bent && uneven()) bent.push(outline(x0, z0, x1, z1, LINE_WIDTH / 2));
      else addSlopedQuad(out, x0, y0, z0, x1, y1, z1, LINE_WIDTH / 2);
    }
  }
}

/**
 * A disc like addDisc, on the ground: each rim point takes the height there, and every vertex the normal of the center.
 * Where the ground dips under it, its straight spokes would stick out over the road and its label: it goes to `discs`.
 */
function addLiftedDisc({ fixed, fixedNormals, discs }: SurfaceBucket, field: HeightField, x: number, z: number, radius: number, lift: number): void {
  const y = field.heightAt(x, z);
  const rim = Array.from({ length: JOINT_SEGMENTS }, (_, i): [number, number, number] => {
    const angle = (i / JOINT_SEGMENTS) * Math.PI * 2;
    const px = x + Math.cos(angle) * radius, pz = z + Math.sin(angle) * radius;
    return [px, field.heightAt(px, pz), pz];
  });
  const half = JOINT_SEGMENTS / 2; // in a dip the center is lower than midway between opposite rim points
  if (rim.slice(0, half).some((p, i) => (p[1] + rim[i + half][1]) / 2 - y > BEND)) {
    discs.push(rim.map(([px, , pz]): P => [px, -pz]).reverse()); // reversed: facing up
    return;
  }
  const n = field.normalAt(x, z, { x: 0, y: 1, z: 0 });
  for (const p of rim) p[1] += lift;
  for (let i = 0; i < JOINT_SEGMENTS; i++) {
    fixed.push(x, y + lift, z, ...rim[(i + 1) % JOINT_SEGMENTS], ...rim[i]);
    for (let k = 0; k < 3; k++) fixedNormals.push(n.x, n.y, n.z);
  }
}

/** One point of a graded deck's profile. */
export interface DeckPoint { x: number; z: number; y: number }

/** Resamples a piece's points to at most `step` apart, with the deck's height (above the datum, the ground clamping it). */
export function deckProfile(points: Point2[], height: (d: number, x: number, z: number) => number, step = DECK_STEP): DeckPoint[] {
  const out: DeckPoint[] = [];
  let travelled = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i], [bx, bz] = points[i + 1];
    const length = Math.hypot(bx - ax, bz - az);
    if (length === 0) continue;
    const steps = Math.ceil(length / step);
    for (let k = i === 0 || out.length === 0 ? 0 : 1; k <= steps; k++) {
      const t = k / steps, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      out.push({ x, z, y: height(travelled + length * t, x, z) });
    }
    travelled += length;
  }
  return out;
}

/** The deck height under (x, z): the closest stretch of the profile, interpolated. */
export function profileY(profile: DeckPoint[], x: number, z: number): number {
  let best = profile[0]?.y ?? 0, closest = Infinity;
  for (let i = 0; i + 1 < profile.length; i++) {
    const a = profile[i], b = profile[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz;
    const t = len2 === 0 ? 0 : THREE.MathUtils.clamp(((x - a.x) * dx + (z - a.z) * dz) / len2, 0, 1);
    const distance = Math.hypot(x - (a.x + t * dx), z - (a.z + t * dz));
    if (distance < closest) { closest = distance; best = a.y + (b.y - a.y) * t; }
  }
  return best;
}

const LABEL_DECK_STEP = 1.25; // meters: small enough pieces to follow a deck's profile

/** Lays flat triangles on a graded deck, in small pieces. */
function layOnDeck(flat: number[], profile: DeckPoint[]): number[] {
  const out: number[] = [];
  for (let k = 0; k + 8 < flat.length; k += 9) {
    cutToCells([[flat[k], -flat[k + 2]], [flat[k + 3], -flat[k + 5]], [flat[k + 6], -flat[k + 8]]], piece => {
      for (let c = 1; c + 1 < piece.length; c++) for (const [x, n] of [piece[0], piece[c], piece[c + 1]]) out.push(x, profileY(profile, x, -n), -n);
    }, LABEL_DECK_STEP);
  }
  return out;
}

/** Appends a triangle list's flat face normals. */
export function pushFaceNormals(positions: number[], from: number, normals: number[]): void {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = from; i + 8 < positions.length; i += 9) {
    a.set(positions[i], positions[i + 1], positions[i + 2]);
    b.set(positions[i + 3], positions[i + 4], positions[i + 5]);
    c.set(positions[i + 6], positions[i + 7], positions[i + 8]);
    const n = b.sub(a).cross(c.sub(a)).normalize();
    for (let k = 0; k < 3; k++) normals.push(n.x, n.y, n.z);
  }
}

export function flatMesh(positions: number[], material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, material);
}

export interface StartMatch extends StartPosition {
  name: string | undefined;
  distance: number;
}

/** The point on a drivable road closest to the target, heading along the road. */
export function findStart(segments: StreetSegment[], target: { x: number; z: number }): StartMatch {
  let best: StartMatch = { x: target.x, z: target.z, heading: 0, name: undefined, distance: 0 }; // no drivable road
  let closest = Infinity;
  for (const segment of segments) {
    const { ax, az, bx, bz, drivable, name, ya, yb } = segment;
    if (!drivable) continue;
    const dx = bx - ax, dz = bz - az;
    const t = THREE.MathUtils.clamp(((target.x - ax) * dx + (target.z - az) * dz) / (dx * dx + dz * dz), 0, 1);
    const x = ax + t * dx, z = az + t * dz;
    const distance = Math.hypot(x - target.x, z - target.z);
    if (distance < closest) {
      closest = distance;
      best = { x, z, heading: Math.atan2(dx, dz), name, distance, ...(ya !== undefined && yb !== undefined ? { y: deckOf(segment, t) } : {}) };
    }
  }
  return best;
}

const isRoad = (feature: TownFeature): feature is RoadFeature =>
  Boolean(feature.properties.highway) && feature.geometry.type === 'LineString';

/**
 * Draws the roads among the features, merged into one mesh per layer and color, into the parent.
 * Flat at ROAD_BASE_Y plus a fixed rank gap, or, with Heights on (`kit.ground.enabled`), laid on the terrain: each road
 * quad is cut to the terrain's cells, joints and center lines are lifted per vertex, and bridges and tunnels run on the
 * straight grade the tiler stamped (`@grade`) with a side face under a bridge deck.
 */
export function addRoads(
  parent: THREE.Object3D,
  features: TownFeature[],
  kit: { roads: RoadKit; labels: LabelKit; ground?: HeightField },
  tunnels: Pick<BorePlan, 'hidden' | 'boreOf'> = { hidden: new Set(), boreOf: new Map() },
): RoadNetwork {
  const field = kit.ground?.enabled ? kit.ground : undefined;
  const labels = createStreetLabels(parent, kit.labels);
  const segments: StreetSegment[] = [];
  const decks: BridgeDeck[] = [];
  const buckets = new Map<string, SurfaceBucket>();
  const linePositions: number[] = [];
  const flatLines: number[] = []; // dashes near a tunnel's cover, still flat: cut to the ground like a road
  const bentLines: P[][] = []; // and those on uneven ground
  const sidePositions: number[] = [];
  const sideNormals: number[] = [];

  function bucketOf({ layer, color }: RoadStyle): SurfaceBucket {
    const key = `${layer}:${color}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { layer, color, positions: [], discs: [], fixed: [], fixedNormals: [] };
      buckets.set(key, bucket);
    }
    return bucket;
  }

  for (const road of features.filter(isRoad)) {
    const style = roadStyle(road.properties);
    if (!style || tunnels.hidden.has(road)) continue;

    const points = road.geometry.coordinates.map(([x, y]): Point2 => [x, -y]);
    const bucket = bucketOf(style);
    const surfaceY = roadSurfaceY(style); // above the ground, per (layer, color)
    const halfWidth = style.width / 2;
    const bore = tunnels.boreOf.get(road);
    const grade = field ? bore?.grade ?? gradeOf(road.properties) : null; // a bore's grade also takes in its ramps
    const kind = gradeKindOf(road.properties);
    const lift = grade && kind === 'bridge' ? liftOf(road.properties) : null; // over what it crosses (TN-55)
    const drivable = style.layer >= MIN_DRIVABLE_LAYER;
    let travelled = 0;
    let lay: Lay | undefined = field && (flat => drapeTriangles(flat, field).position); // for labels
    let deck: DeckPoint[] | undefined;
    // The straight grade above the datum, clamped by the bare ground under it: a bridge is never lower than the ground.
    // A tunnel dips under it to make room for its bore.
    const deckHeight = (d: number, x: number, z: number) => {
      const ground = field!.groundAt(x, z);
      if (kind === 'tunnel') return tunnelDeck(grade!, grade!.s0 + grade!.dir * d, ground + field!.datum, archOf(style.layer).crown + SLAB) - field!.datum;
      return Math.max(deckAt(grade!, d) - field!.datum, ground) + (lift ? liftAt(lift, d) : 0);
    };
    const deckStep = kind === 'tunnel' || lift ? COVER_STEP : DECK_STEP; // a bore's points, so road and walkways bend together

    // The portals this road runs up to: it stops there, instead of climbing onto the earth over the tunnel, or, at the end of
    // a bridge, hanging down over the edge of the embankment.
    const ends = [points[0], points[points.length - 1]];
    const gates = !field || (grade && kind) ? [] : ends.flatMap(([x, z]) => field.coversIn(x, z, x, z)
      .flatMap(c => c.portals.filter(p => Math.hypot(p.x - x, p.z - z) <= GATE_TOLERANCE)));

    if (field && grade && kind) {
      // A graded piece: the deck on its straight grade, sampled every 10 m (2.5 m in a tunnel), never cut to the terrain's cells.
      const laid = deckProfile(points, deckHeight, deckStep);
      deck = laid;
      lay = flat => layOnDeck(flat, laid);
      const edges = laid.length > 1 ? framesOf(laid) : null; // mitred like the bore's walkways and the bridge's rails, so bends leave no gap
      for (let i = 0; i + 1 < laid.length; i++) {
        const a = laid[i], b = laid[i + 1];
        if (a.x === b.x && a.z === b.z) continue;
        const from = bucket.fixed.length;
        if (edges) {
          const corner = (f: (typeof edges)[number], u: number) => [f.at.x + f.nx * u, f.at.y + surfaceY, f.at.z + f.nz * u];
          const [f, g] = [edges[i], edges[i + 1]], far = [corner(f, halfWidth), corner(g, -halfWidth)];
          bucket.fixed.push(...far[0], ...corner(f, -halfWidth), ...far[1], ...far[0], ...far[1], ...corner(g, halfWidth));
        } else addSlopedQuad(bucket.fixed, a.x, a.y + surfaceY, a.z, b.x, b.y + surfaceY, b.z, halfWidth);
        pushFaceNormals(bucket.fixed, from, bucket.fixedNormals);
        if (kind === 'bridge') {
          // Two vertical faces down the outer edges, 0.8 m deep, and the underside between them.
          const [f, g] = [edges![i], edges![i + 1]], top0 = a.y + surfaceY, top1 = b.y + surfaceY;
          const at = (e: typeof f, side: number) => [e.at.x + e.nx * halfWidth * side, e.at.z + e.nz * halfWidth * side];
          const [[lx0, lz0], [rx0, rz0], [lx1, lz1], [rx1, rz1]] = [at(f, 1), at(f, -1), at(g, 1), at(g, -1)];
          const under0 = top0 - BRIDGE_SIDE, under1 = top1 - BRIDGE_SIDE, underside = sidePositions.length;
          sidePositions.push(
            lx0, under0, lz0, rx1, under1, rz1, rx0, under0, rz0,
            lx0, under0, lz0, lx1, under1, lz1, rx1, under1, rz1);
          pushFaceNormals(sidePositions, underside, sideNormals);
          for (const side of [1, -1]) {
            const [x0, z0] = at(f, side), [x1, z1] = at(g, side);
            const first = sidePositions.length;
            sidePositions.push(
              x0, top0, z0, x0, top0 - BRIDGE_SIDE, z0, x1, top1 - BRIDGE_SIDE, z1,
              x0, top0, z0, x1, top1 - BRIDGE_SIDE, z1, x1, top1, z1);
            pushFaceNormals(sidePositions, first, sideNormals);
          }
        }
      }
      if (kind === 'bridge' && laid.length > 1) {
        const total = points.slice(1).reduce((sum, [x, z], i) => sum + Math.hypot(x - points[i][0], z - points[i][1]), 0);
        decks.push({ points: laid, halfWidth, surface: surfaceY, ends: [isBridgeEnd(grade, 0), isBridgeEnd(grade, total)] });
      }
    } else if (field) {
      for (const [x, z] of points) {
        if (!field.coversIn(x - halfWidth, z - halfWidth, x + halfWidth, z + halfWidth).length) {
          addLiftedDisc(bucket, field, x, z, halfWidth, surfaceY);
          continue;
        }
        // A cover bends and steps under the disc: cut it to the ground like the road itself.
        const disc: number[] = [];
        addDisc(disc, x, z, halfWidth);
        const gate = gates.find(g => Math.hypot(x - g.x, z - g.z) <= halfWidth + GATE_TOLERANCE);
        bucket.positions.push(...(gate ? keepOutside(disc, gate) : disc));
      }
    } else {
      points.forEach(([x, z]) => addDisc(bucket.positions, x, z, halfWidth));
    }

    // Center lines ride the deck on a graded piece, the ground otherwise; flat without Heights.
    const profile = deck;
    const lineHeight = profile ? (x: number, z: number) => profileY(profile, x, z) + ROAD_LINE_Y
      : field ? (x: number, z: number) => field.heightAt(x, z) + ROAD_LINE_Y : undefined;
    let deckTravelled = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const [ax, az] = points[i], [bx, bz] = points[i + 1];
      const length = Math.hypot(bx - ax, bz - az);
      if (length === 0) continue;
      if (road.properties['@passage']) { // through a building (TN-60): a concrete floor under it, from wall to wall
        addQuad(bucketOf({ ...style, layer: 0, color: CONCRETE }).positions, ax, az, bx, bz, halfWidth + PASSAGE_FLOOR_SIDE);
      }
      if (!deck) {
        const quad: number[] = [];
        addQuad(quad, ax, az, bx, bz, halfWidth);
        const gate = gates.find(g => {
          const near = Math.min(Math.hypot(ax - g.x, az - g.z), Math.hypot(bx - g.x, bz - g.z));
          const sign = g.abutment ? -1 : 1;
          const inward = sign * [(ax - g.x) * g.dx + (az - g.z) * g.dz, (bx - g.x) * g.dx + (bz - g.z) * g.dz]
            .reduce((p, q) => (sign * p > sign * q ? p : q));
          return near <= halfWidth + GATE_TOLERANCE && inward <= halfWidth; // else it leaves the portal over the hill
        });
        bucket.positions.push(...(gate ? keepOutside(quad, gate) : quad));
      }
      const segment: StreetSegment = {
        ax, az, bx, bz,
        halfWidth,
        name: road.properties.name,
        drivable,
        oneway: onewayOf(road.properties),
      };
      if (deck) { // the deck height at the segment's ends, for surfaceAt
        segment.ya = deckHeight(deckTravelled, ax, az);
        segment.yb = deckHeight(deckTravelled + length, bx, bz);
        const pieces = Math.ceil(length / deckStep);
        segment.ys = Array.from({ length: pieces + 1 }, (_, k) => {
          const t = k / pieces;
          return deckHeight(deckTravelled + length * t, ax + (bx - ax) * t, az + (bz - az) * t);
        });
        if (bore) segment.inBore = true;
      }
      segments.push(segment);
      deckTravelled += length;
      const covered = !deck && field && field.coversIn(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz)).length > 0;
      if (style.line && covered) addDashes(flatLines, ax, az, bx, bz, length, travelled);
      else if (style.line) addDashes(linePositions, ax, az, bx, bz, length, travelled, lineHeight, deck ? undefined : bentLines);
      travelled += length;
    }

    if (road.properties.name && travelled > 0) labels.add(road.properties.name, points, travelled, style.width, lay);
  }

  const meshes: THREE.Mesh[] = [];
  // Each (layer, color) pair has a fixed height, so overlapping road surfaces don't flicker and tiles line up.
  for (const { layer, color, positions, discs, fixed, fixedNormals } of buckets.values()) {
    const offset = roadSurfaceY({ layer, color });
    let surface: THREE.Mesh;
    if (field) {
      const laid = drapeTriangles(positions, field, offset), joints = drapePolygons(discs, field, offset);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([...laid.position, ...joints.position, ...fixed], 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute([...laid.normal, ...joints.normal, ...fixedNormals], 3));
      surface = new THREE.Mesh(geometry, kit.roads.surface(color)); // heights are in the positions
    } else {
      surface = flatMesh(positions, kit.roads.surface(color));
      surface.position.y = offset;
    }
    surface.receiveShadow = true;
    parent.add(surface);
    meshes.push(surface);
  }

  if (sidePositions.length) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(sidePositions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(sideNormals, 3));
    const sides = new THREE.Mesh(geometry, kit.roads.side);
    sides.castShadow = true;
    sides.receiveShadow = true;
    parent.add(sides);
    meshes.push(sides);
  }

  if (field && flatLines.length) for (const v of drapeTriangles(flatLines, field, ROAD_LINE_Y).position) linePositions.push(v);
  if (field && bentLines.length) for (const v of drapePolygons(bentLines, field, ROAD_LINE_Y, false).position) linePositions.push(v);
  if (linePositions.length) {
    const centerLines = flatMesh(linePositions, kit.roads.line);
    if (!field) centerLines.position.y = ROAD_LINE_Y; // draped lines carry their heights
    parent.add(centerLines);
    meshes.push(centerLines);
  }
  labels.setHeight(ROAD_LINE_Y + ROAD_RANK_GAP); // above the road; draped labels add the ground under each corner
  labels.finish();

  return {
    segments,
    decks,
    labels,
    dispose() {
      labels.dispose();
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
      meshes.length = 0;
    },
  };
}
