import * as THREE from 'three';
import type { Polygon, MultiPolygon, Position } from 'geojson';
import type { TownFeature } from '@town-navigator/shared';
import { hitsBuilding, type Obstacle } from './collision.ts';
import { hashId } from './facadeKit.ts';
import { distanceToSegment, pointAlong, pointInRing, ringPoints, type Point2 } from './geometry.ts';
import type { StreetSegment } from './roads.ts';
import type { HeightField } from '../scene/heightField.ts';
import type { TreeKit } from './treeModels.ts';
import {
  BUILDING_CLEARANCE, MAX_TREES_PER_TILE, NO_TREES, pickModel, planOf, ROAD_CLEARANCE, STREAM_CLEARANCE,
  TREE_BLOCK, TREE_CELL, TREE_ROW_SPACING, TREE_SIZES, type TreeModel,
} from './treeRules.ts';
import { waterwayWidth } from './water.ts';

export interface TreeInstance { x: number; z: number; model: TreeModel; scale: number; yaw: number; shade: number; keep: number }

/** mulberry32: small, fast and good enough for placing trees. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Box = [minX: number, minZ: number, maxX: number, maxZ: number];

/** A hash grid of items by bounding box, so a point test looks at a few items instead of all. */
class Bucket<T> {
  private cells = new Map<number, T[]>();
  private readonly size = 20;
  private key(cx: number, cz: number) { return (cx + 32768) * 65536 + (cz + 32768); }
  add(item: T, [minX, minZ, maxX, maxZ]: Box): void {
    for (let cx = Math.floor(minX / this.size); cx <= Math.floor(maxX / this.size); cx++) {
      for (let cz = Math.floor(minZ / this.size); cz <= Math.floor(maxZ / this.size); cz++) {
        const key = this.key(cx, cz);
        const list = this.cells.get(key);
        if (list) list.push(item); else this.cells.set(key, [item]);
      }
    }
  }
  at(x: number, z: number): T[] {
    return this.cells.get(this.key(Math.floor(x / this.size), Math.floor(z / this.size))) ?? [];
  }
}

const worldRing = (ring: Position[]): Point2[] => ringPoints(ring).map((p): Point2 => [p.x, -p.y]);
const boxOf = (ring: Point2[]): Box => {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minZ, maxX, maxZ];
};

/** Polygons of an area as world rings: the outer ring and its holes. */
function worldPolygons(geometry: Polygon | MultiPolygon): { outer: Point2[]; holes: Point2[][] }[] {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons.map(([outer, ...holes]) => ({ outer: worldRing(outer), holes: holes.map(worldRing) }));
}

interface StreamSegment { ax: number; az: number; bx: number; bz: number; halfWidth: number }

/** Segments of the drawn waterways (not culverts), for keeping trees out of the water. */
function streamSegments(features: TownFeature[]): StreamSegment[] {
  const out: StreamSegment[] = [];
  for (const f of features) {
    const g = f.geometry;
    if ((g.type !== 'LineString' && g.type !== 'MultiLineString') || !f.properties.waterway) continue;
    const width = waterwayWidth(f.properties);
    if (width === null) continue;
    for (const line of g.type === 'LineString' ? [g.coordinates] : g.coordinates) {
      for (let i = 0; i < line.length - 1; i++) {
        out.push({ ax: line[i][0], az: -line[i][1], bx: line[i + 1][0], bz: -line[i + 1][1], halfWidth: width / 2 });
      }
    }
  }
  return out;
}

/** Mapped trees: natural=tree points exactly where mapped, tree_row lines every few meters. They always survive the cap. */
function mappedTrees(features: TownFeature[]): TreeInstance[] {
  const trees: TreeInstance[] = [];
  const [lo, hi] = TREE_SIZES.broadleaf;
  const add = (x: number, z: number, id: string, n: number) => {
    const r = random(hashId(`${id}:${n}`));
    trees.push({ x, z, model: 'broadleaf', scale: lo + r() * (hi - lo), yaw: r() * Math.PI * 2, shade: 0.85 + r() * 0.3, keep: 0 });
  };
  for (const f of features) {
    const id = String(f.properties['@id'] ?? f.id ?? '');
    const g = f.geometry;
    if (f.properties.natural === 'tree' && g.type === 'Point') add(g.coordinates[0], -g.coordinates[1], id, 0);
    if (f.properties.natural === 'tree_row' && (g.type === 'LineString' || g.type === 'MultiLineString')) {
      for (const line of g.type === 'LineString' ? [g.coordinates] : g.coordinates) {
        const points = line.map(([x, y]): Point2 => [x, -y]);
        let length = 0;
        for (let i = 0; i < points.length - 1; i++) length += Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
        for (let d = 0, n = 0; d <= length; d += TREE_ROW_SPACING, n++) {
          const [x, z] = pointAlong(points, d);
          add(x, z, id, n);
        }
      }
    }
  }
  return trees;
}

/**
 * Plants a chunk's trees, deterministically: candidates sit on a jittered grid anchored at the world
 * origin, and each cell's random numbers come from the feature's id and the cell, so the same tree grows
 * in the same spot whatever tile, piece or mode builds it. No tree stands where `onRock` says there is a
 * rock face. Pure: no scene needed.
 */
export function plantTrees(
  features: TownFeature[], segments: StreetSegment[], obstacles: Obstacle[], maxTrees = MAX_TREES_PER_TILE,
  onRock: (x: number, z: number) => boolean = () => false,
): TreeInstance[] {
  const roads = new Bucket<StreetSegment>();
  for (const s of segments) {
    const m = s.halfWidth + ROAD_CLEARANCE;
    roads.add(s, [Math.min(s.ax, s.bx) - m, Math.min(s.az, s.bz) - m, Math.max(s.ax, s.bx) + m, Math.max(s.az, s.bz) + m]);
  }
  const buildings = new Bucket<Obstacle>();
  for (const o of obstacles) {
    buildings.add(o, [o.minX - BUILDING_CLEARANCE, o.minZ - BUILDING_CLEARANCE, o.maxX + BUILDING_CLEARANCE, o.maxZ + BUILDING_CLEARANCE]);
  }
  const streams = new Bucket<StreamSegment>();
  for (const s of streamSegments(features)) {
    const m = s.halfWidth + STREAM_CLEARANCE;
    streams.add(s, [Math.min(s.ax, s.bx) - m, Math.min(s.az, s.bz) - m, Math.max(s.ax, s.bx) + m, Math.max(s.az, s.bz) + m]);
  }
  const bare = new Bucket<Point2[]>();
  for (const f of features) {
    const g = f.geometry;
    if (!NO_TREES.has(f.properties['@surface'] as never) || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
    for (const { outer } of worldPolygons(g)) bare.add(outer, boxOf(outer));
  }
  const blocked = (x: number, z: number) =>
    roads.at(x, z).some(s => distanceToSegment(x, z, s.ax, s.az, s.bx, s.bz) < s.halfWidth + ROAD_CLEARANCE)
    || hitsBuilding(buildings.at(x, z), x, z, BUILDING_CLEARANCE)
    || streams.at(x, z).some(s => distanceToSegment(x, z, s.ax, s.az, s.bx, s.bz) < s.halfWidth + STREAM_CLEARANCE)
    || bare.at(x, z).some(ring => pointInRing(x, z, ring));

  const trees: TreeInstance[] = [];
  for (const f of features) {
    const g = f.geometry;
    const plan = planOf(f.properties);
    if (!plan || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
    const id = String(f.properties['@id'] ?? f.id ?? ''); // the feature's id, not the piece's, so cut pieces plant the same trees
    const cell = plan.grid ?? Math.sqrt(plan.every!);
    const jitter = plan.grid ? 0.08 : 1;
    for (const { outer, holes } of worldPolygons(g)) {
      const [minX, minZ, maxX, maxZ] = boxOf(outer);
      for (let cx = Math.floor(minX / cell); cx * cell <= maxX; cx++) {
        for (let cz = Math.floor(minZ / cell); cz * cell <= maxZ; cz++) {
          const r = random(hashId(`${id}:${cx}:${cz}`));
          // Draw every random number before testing, so a rejected cell never shifts another's.
          const x = (cx + 0.5 + (r() - 0.5) * jitter) * cell;
          const z = (cz + 0.5 + (r() - 0.5) * jitter) * cell;
          const model = pickModel(plan.mix, r());
          const [lo, hi] = TREE_SIZES[model];
          const tree: TreeInstance = { x, z, model, scale: lo + r() * (hi - lo), yaw: r() * Math.PI * 2, shade: 0.85 + r() * 0.3, keep: r() };
          if (x >= minX && x <= maxX && z >= minZ && z <= maxZ && pointInRing(x, z, outer)
            && !holes.some(hole => pointInRing(x, z, hole)) && !blocked(x, z) && !onRock(x, z)) trees.push(tree);
        }
      }
    }
  }
  trees.push(...mappedTrees(features).filter(t => !onRock(t.x, t.z)));
  // The cap is per tile-sized cell. A tile chunk is one cell, so it holds at most maxTrees; the whole town is many.
  const cells = new Map<string, TreeInstance[]>();
  for (const t of trees) {
    const cell = `${Math.floor(t.x / TREE_CELL)},${Math.floor(t.z / TREE_CELL)}`;
    const list = cells.get(cell);
    if (list) list.push(t); else cells.set(cell, [t]);
  }
  return [...cells.values()].flatMap(list => {
    if (list.length <= maxTrees) return list;
    list.sort((a, b) => a.keep - b.keep);
    return list.slice(0, maxTrees);
  });
}

export interface ChunkTrees {
  count: number;
  meshes: THREE.InstancedMesh[];
  /** Removes the meshes and frees their instance buffers. The kit's geometries stay shared. */
  dispose(): void;
}

const UP = new THREE.Vector3(0, 1, 0);
/** Trees stand this far into the ground, so a trunk on a slope has no gap under it. */
const TRUNK_SINK = 0.15;

/** One InstancedMesh per model and 125 m block: a tile chunk has at most 96, but only the blocks in view or in the shadow box are drawn. */
export function addTrees(parent: THREE.Object3D, trees: TreeInstance[], kit: TreeKit, field?: Pick<HeightField, 'heightAt'>): ChunkTrees {
  const byModel = new Map<string, TreeInstance[]>();
  for (const t of trees) {
    const group = `${t.model}:${Math.floor(t.x / TREE_BLOCK)}:${Math.floor(t.z / TREE_BLOCK)}`;
    const list = byModel.get(group);
    if (list) list.push(t); else byModel.set(group, [t]);
  }
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), size = new THREE.Vector3(), at = new THREE.Vector3();
  const shade = new THREE.Color();
  const meshes: THREE.InstancedMesh[] = [];
  for (const list of byModel.values()) {
    const mesh = new THREE.InstancedMesh(kit.geometry(list[0].model), kit.material, list.length);
    list.forEach((t, i) => {
      turn.setFromAxisAngle(UP, t.yaw);
      mesh.setMatrixAt(i, matrix.compose(at.set(t.x, field ? field.heightAt(t.x, t.z) - TRUNK_SINK : 0, t.z), turn, size.setScalar(t.scale)));
      mesh.setColorAt(i, shade.setScalar(t.shade));
    });
    mesh.computeBoundingSphere(); // per-block frustum and shadow culling
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    meshes.push(mesh);
  }
  return {
    count: trees.length,
    meshes,
    dispose() {
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.dispose(); // the instance buffers only; the kit's geometries are shared
      }
      meshes.length = 0;
    },
  };
}
