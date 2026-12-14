import * as THREE from 'three';
import type { TownProperties } from '@town-navigator/shared';
import { LEVEL_HEIGHT } from './buildingStyles.ts';
import type { Point2 } from './geometry.ts';

/** A wall's local frame: start point, unit direction along it, outward normal and length. */
export interface Wall { ax: number; az: number; ux: number; uz: number; nx: number; nz: number; length: number; }

export interface FacadeStats {
  boxes: number;
  calls: number;
}

export interface PartDefinition {
  color?: number;
  map?: THREE.Texture;
  shadow?: boolean;
  opacity?: number;
  lift?: number;
  /** A thin part drawn as one panel on the box's outer face: 2 triangles instead of 12. */
  flat?: boolean;
}

/** The building:levels tag when valid, else the floors the height allows. */
export function floorCount(properties: TownProperties, height: number): number {
  const levels = parseInt(properties['building:levels'] ?? '', 10);
  return levels > 0 ? levels : Math.max(1, Math.round(height / LEVEL_HEIGHT));
}

// FNV-1a, so a building's variant depends only on its id, not on the order buildings load in.
export function hashId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export function signedArea(ring: Point2[]): number {
  return ring.reduce((sum, [ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    return sum + ax * bz - bx * az;
  }, 0) / 2;
}

/** Rings can be wound either way. Wall normals expect a negative signed area. */
export function windOutward(ring: Point2[]): Point2[] {
  return signedArea(ring) > 0 ? [...ring].reverse() : ring;
}

// Expects a ring with negative signed area, so that (-uz, ux) points out of the building.
export function wallsOf(ring: Point2[]): Wall[] {
  return ring.map(([ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    const length = Math.hypot(bx - ax, bz - az);
    const ux = (bx - ax) / length, uz = (bz - az) / length;
    return { ax, az, ux, uz, nx: -uz, nz: ux, length };
  });
}

/** Materials and the unit shapes for one set of part definitions. Built once and shared by every chunk. */
export interface PartMaterials<P extends string> {
  box: THREE.BoxGeometry;
  panel: THREE.PlaneGeometry;
  materials: Record<P, THREE.MeshLambertMaterial>;
  definitions: Record<P, PartDefinition>;
}

export function createPartMaterials<P extends string>(definitions: Record<P, PartDefinition>): PartMaterials<P> {
  const materials = {} as Record<P, THREE.MeshLambertMaterial>;
  for (const name of Object.keys(definitions) as P[]) {
    const def = definitions[name];
    const material = new THREE.MeshLambertMaterial(def.map ? { map: def.map } : { color: def.color });
    if (def.opacity) Object.assign(material, { transparent: true, opacity: def.opacity, depthWrite: false });
    // A see-through panel is also looked at from behind; one pass, so it stays one draw call.
    if (def.opacity && def.flat) Object.assign(material, { side: THREE.DoubleSide, forceSinglePass: true });
    if (def.lift) {
      material.emissiveIntensity = def.lift;
      if (def.map) {
        material.emissive.set(0xffffff);
        material.emissiveMap = def.map;
      } else {
        material.emissive.set(def.color!);
      }
    }
    materials[name] = material;
  }
  return { box: new THREE.BoxGeometry(1, 1, 1), panel: new THREE.PlaneGeometry(1, 1), materials, definitions };
}

/** Collects unit boxes or panels per part type for one chunk, then turns each type into one instanced mesh. */
export function createPartStore<P extends string>(kit: PartMaterials<P>) {
  const names = Object.keys(kit.definitions) as P[];
  const parts = Object.fromEntries(names.map(name => [name, [] as THREE.Matrix4[]])) as Record<P, THREE.Matrix4[]>;
  const matrix = new THREE.Matrix4(), u = new THREE.Vector3(), n = new THREE.Vector3(), size = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);
  let base = 0; // added to every part's y: where the current building's model starts

  return {
    /** Lifts every part placed from now on by `y`, for a building seated on sloping ground. */
    setBase(y: number): void { base = y; },

    /** A part sized and placed in the wall's frame: `along` the wall, at height `y`, `out` from its face. */
    place(part: P, w: Wall, along: number, y: number, out: number, sizeU: number, sizeV: number, sizeW: number): void {
      u.set(w.ux, 0, w.uz);
      n.set(w.nx, 0, w.nz);
      let face = out;
      if (!kit.definitions[part].flat) {
        matrix.makeBasis(u, UP, n).scale(size.set(sizeU, sizeV, sizeW));
      } else if (sizeU >= sizeW) {
        matrix.makeBasis(u, UP, n).scale(size.set(sizeU, sizeV, 1));
        face += sizeW / 2;
      } else {
        // Thin along the wall, like a balcony's side railing: the panel stands out from the wall.
        matrix.makeBasis(n, UP, u.negate()).scale(size.set(sizeW, sizeV, 1));
        u.negate();
      }
      matrix.setPosition(w.ax + w.ux * along + w.nx * face, y + base, w.az + w.uz * along + w.nz * face);
      parts[part].push(matrix.clone());
    },

    /** Adds one instanced mesh per part type to the parent. The meshes are returned so the chunk can dispose them. */
    finish(parent: THREE.Object3D): { stats: FacadeStats; meshes: THREE.InstancedMesh[] } {
      const meshes: THREE.InstancedMesh[] = [];
      let boxes = 0;
      for (const name of names) {
        const def = kit.definitions[name], list = parts[name];
        if (!list.length) continue;

        const mesh = new THREE.InstancedMesh(def.flat ? kit.panel : kit.box, kit.materials[name], list.length);
        list.forEach((m, i) => mesh.setMatrixAt(i, m));
        mesh.instanceMatrix.needsUpdate = true;
        mesh.frustumCulled = false; // each mesh spans the chunk
        mesh.castShadow = Boolean(def.shadow);
        mesh.receiveShadow = !def.opacity;
        parent.add(mesh);
        meshes.push(mesh);
        boxes += list.length;
      }
      return { stats: { boxes, calls: meshes.length }, meshes };
    },
  };
}

/** What one chunk's facade builder offers: add parts for a building, then finish into instanced meshes. */
export interface FacadeBuilder {
  /** Adds parts for one building. `footprint` is its outer ring in world [x, z], without the repeated last point. */
  add(id: string, footprint: Point2[], height: number, floors: number, baseY?: number): void;
  /** Adds one instanced mesh per part type to the parent. */
  finish(parent: THREE.Object3D): { stats: FacadeStats; meshes: THREE.InstancedMesh[] };
}
