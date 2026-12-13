import * as THREE from 'three';
import type { RoadFeature, TownFeature } from '@town-navigator/shared';
import type { Point2 } from './geometry.ts';
import type { HeightField } from '../scene/heightField.ts';
import { drapeTriangles } from './drape.ts';
import { BRIDGE_SIDE_COLOR, MIN_DRIVABLE_LAYER, ROAD_RANKS, deckAt, gradeKindOf, gradeOf, onewayOf, roadRank, roadStyle, type RoadStyle } from './roadStyles.ts';
import { createStreetLabels, type LabelKit, type StreetLabels } from './streetLabels.ts';

const ROAD_BASE_Y = 0.05;
const ROAD_RANK_GAP = 0.004; // meters; fixed per (layer, color) so tiles line up
const LINE_WIDTH = 0.25;
const DASH_LENGTH = 2.2;
const DASH_SPACING = 5;
const JOINT_SEGMENTS = 12;
const DECK_STEP = 10;     // meters between the samples of a graded deck
const BRIDGE_SIDE = 0.8;  // meters of side face under a bridge deck

/** Height of the center lines, above every road surface. */
export const ROAD_LINE_Y = ROAD_BASE_Y + ROAD_RANKS * ROAD_RANK_GAP;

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
}

export interface StartPosition {
  x: number;
  z: number;
  heading: number;
  /** The deck height when the road is a bridge or tunnel with Heights on (TN-51); without it, the ground. */
  y?: number;
}

export interface RoadNetwork {
  segments: StreetSegment[];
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

export function addDisc(out: number[], x: number, z: number, radius: number): void {
  const point = (i: number) => {
    const angle = (i / JOINT_SEGMENTS) * Math.PI * 2;
    return [x + Math.cos(angle) * radius, 0, z + Math.sin(angle) * radius];
  };
  for (let i = 0; i < JOINT_SEGMENTS; i++) out.push(x, 0, z, ...point(i + 1), ...point(i));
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

/** Center line dashes along a to b. `yAt` gives the height at a dash end; without it the dashes are flat at y = 0. */
function addDashes(
  out: number[], ax: number, az: number, bx: number, bz: number, length: number, travelled: number,
  yAt?: (x: number, z: number) => number,
): void {
  const ux = (bx - ax) / length, uz = (bz - az) / length;
  const end = travelled + length;
  for (let dash = Math.floor(travelled / DASH_SPACING) * DASH_SPACING; dash < end; dash += DASH_SPACING) {
    const from = Math.max(dash, travelled) - travelled;
    const to = Math.min(dash + DASH_LENGTH, end) - travelled;
    if (to > from) {
      const x0 = ax + ux * from, z0 = az + uz * from, x1 = ax + ux * to, z1 = az + uz * to;
      if (yAt) addSlopedQuad(out, x0, yAt(x0, z0), z0, x1, yAt(x1, z1), z1, LINE_WIDTH / 2);
      else addQuad(out, x0, z0, x1, z1, LINE_WIDTH / 2);
    }
  }
}

/** A disc like addDisc, lifted: each rim point takes the ground height there, and every vertex the normal of the center. */
function addLiftedDisc(out: number[], normals: number[], field: HeightField, x: number, z: number, radius: number, lift: number): void {
  const n = { x: 0, y: 1, z: 0 };
  field.normalAt(x, z, n);
  const rim = (i: number): [number, number, number] => {
    const angle = (i / JOINT_SEGMENTS) * Math.PI * 2;
    const px = x + Math.cos(angle) * radius, pz = z + Math.sin(angle) * radius;
    return [px, field.heightAt(px, pz) + lift, pz];
  };
  const center: [number, number, number] = [x, field.heightAt(x, z) + lift, z];
  for (let i = 0; i < JOINT_SEGMENTS; i++) {
    out.push(...center, ...rim(i + 1), ...rim(i));
    for (let k = 0; k < 3; k++) normals.push(n.x, n.y, n.z);
  }
}

/** One point of a graded deck's profile. */
interface DeckPoint { x: number; z: number; y: number }

/** Resamples a piece's points to at most DECK_STEP apart, with the deck's height (above the datum, the ground clamping it). */
function deckProfile(points: Point2[], height: (d: number, x: number, z: number) => number): DeckPoint[] {
  const out: DeckPoint[] = [];
  let travelled = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i], [bx, bz] = points[i + 1];
    const length = Math.hypot(bx - ax, bz - az);
    if (length === 0) continue;
    const steps = Math.ceil(length / DECK_STEP);
    for (let k = i === 0 || out.length === 0 ? 0 : 1; k <= steps; k++) {
      const t = k / steps, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      out.push({ x, z, y: height(travelled + length * t, x, z) });
    }
    travelled += length;
  }
  return out;
}

/** The deck height under (x, z): the closest stretch of the profile, interpolated. */
function profileY(profile: DeckPoint[], x: number, z: number): number {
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

/** Appends a triangle list's flat face normals. */
function pushFaceNormals(positions: number[], from: number, normals: number[]): void {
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
  for (const { ax, az, bx, bz, drivable, name, ya, yb } of segments) {
    if (!drivable) continue;
    const dx = bx - ax, dz = bz - az;
    const t = THREE.MathUtils.clamp(((target.x - ax) * dx + (target.z - az) * dz) / (dx * dx + dz * dz), 0, 1);
    const x = ax + t * dx, z = az + t * dz;
    const distance = Math.hypot(x - target.x, z - target.z);
    if (distance < closest) {
      closest = distance;
      best = { x, z, heading: Math.atan2(dx, dz), name, distance, ...(ya !== undefined && yb !== undefined ? { y: ya + (yb - ya) * t } : {}) };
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
): RoadNetwork {
  const field = kit.ground?.enabled ? kit.ground : undefined;
  const labels = createStreetLabels(parent, kit.labels);
  const segments: StreetSegment[] = [];
  const buckets = new Map<string, SurfaceBucket>();
  const linePositions: number[] = [];
  const sidePositions: number[] = [];
  const sideNormals: number[] = [];

  function bucketOf({ layer, color }: RoadStyle): SurfaceBucket {
    const key = `${layer}:${color}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { layer, color, positions: [], fixed: [], fixedNormals: [] };
      buckets.set(key, bucket);
    }
    return bucket;
  }

  for (const road of features.filter(isRoad)) {
    const style = roadStyle(road.properties);
    if (!style) continue;

    const points = road.geometry.coordinates.map(([x, y]): Point2 => [x, -y]);
    const bucket = bucketOf(style);
    const surfaceY = ROAD_BASE_Y + roadRank(style) * ROAD_RANK_GAP; // above the ground, per (layer, color)
    const halfWidth = style.width / 2;
    const grade = field ? gradeOf(road.properties) : null;
    const kind = gradeKindOf(road.properties);
    const drivable = style.layer >= MIN_DRIVABLE_LAYER;
    let travelled = 0;
    let roadHeight: ((x: number, z: number) => number) | undefined = field && ((x, z) => field.heightAt(x, z)); // for labels
    let deck: DeckPoint[] | undefined;
    // The straight grade above the datum, clamped by the ground under it: a bridge is never lower than the ground, a tunnel never higher.
    const deckHeight = (d: number, x: number, z: number) => {
      const straight = deckAt(grade!, d) - field!.datum, ground = field!.heightAt(x, z);
      return kind === 'tunnel' ? Math.min(straight, ground) : Math.max(straight, ground);
    };

    if (field && grade && kind) {
      // A graded piece: the deck on its straight grade, sampled every 10 m, never cut to the terrain's cells.
      const laid = deckProfile(points, deckHeight);
      deck = laid;
      roadHeight = (x, z) => profileY(laid, x, z);
      for (let i = 0; i + 1 < laid.length; i++) {
        const a = laid[i], b = laid[i + 1];
        if (a.x === b.x && a.z === b.z) continue;
        const from = bucket.fixed.length;
        addSlopedQuad(bucket.fixed, a.x, a.y + surfaceY, a.z, b.x, b.y + surfaceY, b.z, halfWidth);
        pushFaceNormals(bucket.fixed, from, bucket.fixedNormals);
        if (kind === 'bridge') {
          // Two vertical faces down the outer edges, 0.8 m deep.
          const length = Math.hypot(b.x - a.x, b.z - a.z);
          const sx = (b.z - a.z) / length * halfWidth, sz = -(b.x - a.x) / length * halfWidth;
          for (const side of [1, -1]) {
            const x0 = a.x + side * sx, z0 = a.z + side * sz, x1 = b.x + side * sx, z1 = b.z + side * sz;
            const top0 = a.y + surfaceY, top1 = b.y + surfaceY;
            const first = sidePositions.length;
            sidePositions.push(
              x0, top0, z0, x0, top0 - BRIDGE_SIDE, z0, x1, top1 - BRIDGE_SIDE, z1,
              x0, top0, z0, x1, top1 - BRIDGE_SIDE, z1, x1, top1, z1);
            pushFaceNormals(sidePositions, first, sideNormals);
          }
        }
      }
    } else if (field) {
      for (const [x, z] of points) addLiftedDisc(bucket.fixed, bucket.fixedNormals, field, x, z, halfWidth, surfaceY);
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
      if (!deck) addQuad(bucket.positions, ax, az, bx, bz, halfWidth);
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
      }
      segments.push(segment);
      deckTravelled += length;
      if (style.line) addDashes(linePositions, ax, az, bx, bz, length, travelled, lineHeight);
      travelled += length;
    }

    if (road.properties.name && travelled > 0) labels.add(road.properties.name, points, travelled, style.width, roadHeight);
  }

  const meshes: THREE.Mesh[] = [];
  // Each (layer, color) pair has a fixed height, so overlapping road surfaces don't flicker and tiles line up.
  for (const { layer, color, positions, fixed, fixedNormals } of buckets.values()) {
    const offset = ROAD_BASE_Y + roadRank({ layer, color }) * ROAD_RANK_GAP;
    let surface: THREE.Mesh;
    if (field) {
      const laid = drapeTriangles(positions, field, offset);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([...laid.position, ...fixed], 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute([...laid.normal, ...fixedNormals], 3));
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
