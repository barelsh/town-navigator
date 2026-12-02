import * as THREE from 'three';
import type { MultiPolygon, Polygon } from 'geojson';
import type { SurfaceKind, TownFeature } from '@town-navigator/shared';
import { addGroundPatches, DETAIL_GRAY, GROUND_TILE, surfaceDetailTexture } from '../scene/groundTextures.ts';
import { ringPoints } from './geometry.ts';
import type { HeightField } from '../scene/heightField.ts';
import { drapeTriangles } from './drape.ts';
import { offsetGroundLayer, SURFACE_STYLES, SURFACE_Y, surfaceOrder } from './surfaceStyles.ts';

type Family = 'natural' | 'paved';

/** Materials that every chunk's surfaces reuse. */
export interface SurfaceKit {
  material(family: Family): THREE.Material;
}

export interface SurfaceMeshes {
  meshes: THREE.Mesh[];
  /** Removes the meshes and frees their geometries. Kit materials stay. */
  dispose(): void;
}

/** The detail textures are grayscale around DETAIL_GRAY, so each color is divided by it and still reads true. */
const DETAIL_AVERAGE = new THREE.Color().setRGB(DETAIL_GRAY / 255, DETAIL_GRAY / 255, DETAIL_GRAY / 255, THREE.SRGBColorSpace).r;

export function createSurfaceKit(anisotropy: number): SurfaceKit {
  const make = (family: Family) => {
    const material = new THREE.MeshLambertMaterial({
      map: surfaceDetailTexture(family, anisotropy),
      vertexColors: true,
      depthWrite: false, // ground layers are ordered by renderOrder, never by depth
    });
    if (family === 'natural') addGroundPatches(material, 0.08);
    return offsetGroundLayer(material);
  };
  const materials = { natural: make('natural'), paved: make('paved') };
  return { material: family => materials[family] };
}

/**
 * Triangulates a polygon's rings (holes included) and calls emit(x, north) for each triangle
 * vertex, three per triangle, wound to face up in world space (z = -north).
 */
export function eachTriangleVertex(geometry: Polygon | MultiPolygon, emit: (x: number, north: number) => void): void {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const [outer, ...holes] of polygons) {
    const contour = ringPoints(outer), holePoints = holes.map(ringPoints);
    const points = [contour, ...holePoints].flat(); // read before triangulating, which trims repeated end points
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, holePoints)) {
      // World z is -north, which mirrors the winding. Keep every triangle facing up.
      const mirrored = (points[b].y - points[a].y) * (points[c].x - points[a].x) - (points[b].x - points[a].x) * (points[c].y - points[a].y);
      for (const i of mirrored < 0 ? [a, b, c] : [a, c, b]) emit(points[i].x, points[i].y);
    }
  }
}

/** Appends a polygon's triangles as flat world positions (y = 0, z = -north) to out. */
export function pushPolygons(geometry: Polygon | MultiPolygon, out: number[]): void {
  eachTriangleVertex(geometry, (x, north) => out.push(x, 0, -north));
}

interface Bucket { rank: number; family: Family; position: number[]; normal: number[]; color: number[]; uv: number[] }

/**
 * Builds a chunk's surface areas: one mesh per (rank, family) the features use, with vertex colors and UVs in
 * world meters. Flat at SURFACE_Y, or, with Heights on (`field.enabled`), cut along the terrain's cells and laid on it.
 * Unknown kinds, and water (TN-43), are skipped.
 */
export function addSurfaces(parent: THREE.Object3D, features: TownFeature[], kit: SurfaceKit, field?: HeightField): SurfaceMeshes {
  const draped = field?.enabled === true;
  const buckets = new Map<string, Bucket>();
  const color = new THREE.Color();
  for (const feature of features) {
    const kind = feature.properties['@surface'] as SurfaceKind | undefined;
    const style = kind && Object.hasOwn(SURFACE_STYLES, kind) ? SURFACE_STYLES[kind] : undefined;
    if (!style || style.family === 'water') continue;
    const g = feature.geometry;
    const polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    if (!polygons.length) continue;
    const key = `${style.rank}:${style.family}`;
    const bucket = buckets.get(key) ?? { rank: style.rank, family: style.family, position: [], normal: [], color: [], uv: [] };
    buckets.set(key, bucket);
    color.setHex(style.color).multiplyScalar(1 / DETAIL_AVERAGE);
    const multi: MultiPolygon = { type: 'MultiPolygon', coordinates: polygons };
    if (draped) {
      const flat: number[] = [];
      pushPolygons(multi, flat);
      const { position, normal } = drapeTriangles(flat, field);
      for (let i = 0; i < position.length; i += 3) {
        bucket.position.push(position[i], position[i + 1], position[i + 2]);
        bucket.normal.push(normal[i], normal[i + 1], normal[i + 2]);
        bucket.color.push(color.r, color.g, color.b);
        bucket.uv.push(position[i] / GROUND_TILE, -position[i + 2] / GROUND_TILE);
      }
      continue;
    }
    eachTriangleVertex(multi, (x, north) => {
      bucket.position.push(x, SURFACE_Y, -north);
      bucket.normal.push(0, 1, 0);
      bucket.color.push(color.r, color.g, color.b);
      bucket.uv.push(x / GROUND_TILE, north / GROUND_TILE);
    });
  }

  const meshes: THREE.Mesh[] = [];
  for (const bucket of buckets.values()) {
    if (!bucket.position.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(bucket.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.normal, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(bucket.color, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.uv, 2));
    const mesh = new THREE.Mesh(geometry, kit.material(bucket.family));
    mesh.renderOrder = surfaceOrder(bucket.rank, bucket.family);
    mesh.receiveShadow = true;
    parent.add(mesh);
    meshes.push(mesh);
  }
  return {
    meshes,
    dispose() {
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
      meshes.length = 0;
    },
  };
}
