import * as THREE from 'three';
import { GROUND_ORDER } from '../town/surfaceStyles.ts';
import { addGroundPatches, earthDetailTexture, GROUND_TILE } from './groundTextures.ts';
import { cutToCover, splitAtSeams, type P } from '../town/drape.ts';
import { CELLS, POSTS, postNormal, RING, STEP, type HeightField } from './heightField.ts';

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
 * Cells under a tunnel's earth cover are cut to 2.5 m triangles with the same split, and along the portals, and lifted
 * onto the cover, or into the ramp in front of a portal. Along a bridge's embankments and cuttings they are 1.25 m.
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
      postNormal(h, k, normal);
      normals.set([normal.x, normal.y, normal.z], v * 3);
      uvs.set([x / GROUND_TILE, north / GROUND_TILE], v * 2);
    }
  }
  const index: number[] = [];
  const extra = createPieces(field, side * side);
  for (let j = 0; j < CELLS; j++) {
    for (let i = 0; i < CELLS; i++) {
      const sw = j * side + i, se = sw + 1, nw = sw + side, ne = nw + 1;
      const x = tx * size + i * STEP, north = ty * size + j * STEP;
      const covers = field.coversIn(x, -north - STEP, x + STEP, -north);
      if (!covers.length) {
        index.push(sw, se, ne, sw, ne, nw);
        continue;
      }
      cutToCover([[x, north], [x + STEP, north], [x + STEP, north + STEP], [x, north + STEP]], (triangle, near) => {
        splitAtSeams(triangle, near, (piece, center) => extra.add(piece, center));
      }, field);
    }
  }
  const join = (base: Float32Array, more: number[]) => {
    const all = new Float32Array(base.length + more.length);
    all.set(base);
    all.set(more, base.length);
    return all;
  };
  const mesh = new THREE.Mesh(
    geometryOf(join(positions, extra.positions), join(normals, extra.normals), join(uvs, extra.uvs), [...index, ...extra.index]), material);
  mesh.receiveShadow = true; // it doesn't cast: hills casting long shadows would cost a full shadow pass
  mesh.renderOrder = TERRAIN_ORDER;
  mesh.name = `terrain ${tx},${ty}`;
  return mesh;
}

function geometryOf(positions: Float32Array, normals: Float32Array, uvs: Float32Array, index: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(positions.length / 3 > 65535 ? new Uint32Array(index) : new Uint16Array(index), 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}

/** Collects convex pieces of ground, each corner on the field as seen from the piece's center. `first` is the first vertex's index. */
function createPieces(field: HeightField, first: number) {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], index: number[] = [];
  const normal = new THREE.Vector3();
  return {
    positions, normals, uvs, index,
    add(piece: P[], center: { x: number; z: number }) {
      const start = first + positions.length / 3;
      for (const [x, north] of piece) {
        positions.push(x, field.heightAt(x, -north, center), -north);
        field.normalAt(x, -north, normal, center);
        normals.push(normal.x, normal.y, normal.z);
        uvs.push(x / GROUND_TILE, north / GROUND_TILE);
      }
      for (let c = 1; c + 1 < piece.length; c++) index.push(start, start + c, start + c + 1);
    },
  };
}
