import * as THREE from 'three';
import type { Position } from 'geojson';
import type { TownFeature } from '@town-navigator/shared';
import type { HeightField } from '../scene/heightField.ts';
import { pointInRing, type Point2 } from './geometry.ts';
import { PLAYSET_RADIUS, type PlaysetKit } from './playsetModel.ts';

export interface PlaysetPlacement { x: number; z: number; yaw: number; scale: number }

/** The smallest a playset is shrunk to, so a tiny playground still gets a recognisable one. */
export const MIN_PLAYSET_SCALE = 0.4;

/**
 * One placement per playground whose `@playset` anchor lies in this feature's polygon. A piece of a
 * playground cut at a tile border carries the anchor too, but only the piece that contains it builds the playset.
 * Pure: no scene needed.
 */
export function placePlaysets(features: TownFeature[]): PlaysetPlacement[] {
  const out: PlaysetPlacement[] = [];
  for (const f of features) {
    const g = f.geometry, value = f.properties['@playset'];
    if (f.properties['@surface'] !== 'playground' || !value || (g.type !== 'Polygon' && g.type !== 'MultiPolygon')) continue;
    const [x, north, radius, angle] = value.split(',').map(Number);
    if (![x, north, radius, angle].every(Number.isFinite)) continue;
    const polygons = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const ring = (r: Position[]) => r.map(([px, py]): Point2 => [px, py]); // north-up, same as the anchor
    const holds = polygons.some(([outer, ...holes]) =>
      pointInRing(x, north, ring(outer)) && !holes.some(h => pointInRing(x, north, ring(h))));
    if (!holds) continue;
    // Rotating local +x by yaw about +Y gives world (cos a, 0, -sin a): the north-up edge angle, as is.
    out.push({ x, z: -north, yaw: angle, scale: Math.min(1, Math.max(MIN_PLAYSET_SCALE, radius / PLAYSET_RADIUS)) });
  }
  return out;
}

export interface ChunkPlaysets {
  count: number;
  meshes: THREE.InstancedMesh[];
  /** Removes the meshes and frees their instance buffers. The kit's geometries stay shared. */
  dispose(): void;
}

const UP = new THREE.Vector3(0, 1, 0);

/** The lowest ground under the playset's circle: its center and two rings of eight points. */
function lowestUnder(pl: PlaysetPlacement, field: Pick<HeightField, 'heightAt'>): number {
  const r = PLAYSET_RADIUS * pl.scale;
  let low = field.heightAt(pl.x, pl.z);
  for (const f of [0.5, 1]) for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    low = Math.min(low, field.heightAt(pl.x + Math.cos(a) * r * f, pl.z + Math.sin(a) * r * f));
  }
  return low;
}

/** Two InstancedMeshes (solid parts and nets) holding every playset of a chunk. */
export function addPlaysets(
  parent: THREE.Object3D, placements: PlaysetPlacement[], kit: PlaysetKit, field?: Pick<HeightField, 'heightAt'>,
): ChunkPlaysets {
  if (!placements.length) return { count: 0, meshes: [], dispose() {} };
  const meshes = [
    new THREE.InstancedMesh(kit.solid, kit.material, placements.length),
    new THREE.InstancedMesh(kit.nets, kit.netMaterial, placements.length),
  ];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  placements.forEach((pl, i) => {
    m.compose(p.set(pl.x, field ? lowestUnder(pl, field) - 0.15 : 0, pl.z), q.setFromAxisAngle(UP, pl.yaw), s.setScalar(pl.scale));
    for (const mesh of meshes) mesh.setMatrixAt(i, m);
  });
  for (const mesh of meshes) {
    mesh.computeBoundingSphere(); // frustum and shadow culling
    mesh.receiveShadow = true;
    parent.add(mesh);
  }
  meshes[0].castShadow = true; // nets cast none: an alpha-tested shadow would need its own depth material
  return {
    count: placements.length,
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
