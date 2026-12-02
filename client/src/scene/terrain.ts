import * as THREE from 'three';
import { GROUND_ORDER } from '../town/surfaceStyles.ts';
import { addGroundPatches, earthDetailTexture, GROUND_TILE } from './groundTextures.ts';
import { CELLS, POSTS, RING, STEP, type HeightField } from './heightField.ts';

/** The terrain draws right after the flat earth plane and before every other ground layer. */
export const TERRAIN_ORDER = GROUND_ORDER + 1;

/** The dry-earth look of the flat plane, but the terrain writes depth so a hill hides what is behind it. */
export function createTerrainMaterial(anisotropy: number): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ map: earthDetailTexture(anisotropy), depthWrite: true });
  addGroundPatches(material, 0.07);
  return material;
}

/**
 * A (CELLS + 1)² vertex mesh for one tile from its decoded posts. Normals use the ring posts at the edges, so
 * lighting doesn't break at a tile border. Each cell is two triangles split south-west to north-east, wound to
 * face up, the same split heightAt interpolates on. Returns undefined when the tile has no posts.
 */
export function buildTerrain(
  field: HeightField, tx: number, ty: number, size: number, material: THREE.Material,
): THREE.Mesh | undefined {
  const h = field.posts(tx, ty);
  if (!h) return undefined;
  const side = CELLS + 1;
  const positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), uvs = new Float32Array(side * side * 2);
  const normal = new THREE.Vector3();
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const x = tx * size + i * STEP, north = ty * size + j * STEP;
      const k = (j + RING) * POSTS + (i + RING); // skip the ring
      const v = j * side + i;
      positions.set([x, h[k], -north], v * 3);
      const dx = (h[k + 1] - h[k - 1]) / (2 * STEP), dn = (h[k + POSTS] - h[k - POSTS]) / (2 * STEP);
      normal.set(-dx, 1, dn).normalize(); // z = -north flips the north slope
      normals.set([normal.x, normal.y, normal.z], v * 3);
      uvs.set([x / GROUND_TILE, north / GROUND_TILE], v * 2);
    }
  }
  const index = new Uint16Array(CELLS * CELLS * 6);
  let at = 0;
  for (let j = 0; j < CELLS; j++) {
    for (let i = 0; i < CELLS; i++) {
      const sw = j * side + i, se = sw + 1, nw = sw + side, ne = nw + 1;
      index.set([sw, se, ne, sw, ne, nw], at);
      at += 6;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true; // it doesn't cast: hills casting long shadows would cost a full shadow pass
  mesh.renderOrder = TERRAIN_ORDER;
  mesh.name = `terrain ${tx},${ty}`;
  return mesh;
}
