import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { TreeModel } from './treeRules.ts';

const TRUNK = 0x6b4f35;

/** A non-indexed copy with a vertex color on every vertex, and no uvs. */
function paint(geometry: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.deleteAttribute('uv');
  const color = new THREE.Color(hex);
  const count = g.getAttribute('position').count;
  g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: count }, () => [color.r, color.g, color.b]).flat(), 3));
  return g;
}

/** Concatenates painted geometries and computes flat normals. */
function merge(...parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  merged.deleteAttribute('normal');
  merged.computeVertexNormals(); // non-indexed, so every face is flat
  return merged;
}

const trunk = (height: number, bottom = 0.18, top = 0.12) =>
  paint(new THREE.CylinderGeometry(top, bottom, height, 5, 1, true).translate(0, height / 2, 0), TRUNK);

/** Six palm fronds: tilted planes around the top of the trunk. */
function fronds(top: number, hex: number): THREE.BufferGeometry[] {
  return Array.from({ length: 6 }, (_, i) => paint(
    new THREE.PlaneGeometry(0.9, 2.4).translate(0, 1.2, 0).rotateX(1.15).rotateY((i / 6) * Math.PI * 2).translate(0, top, 0), hex));
}

const MODELS: Record<TreeModel, () => THREE.BufferGeometry> = {
  broadleaf: () => merge(trunk(3), paint(new THREE.IcosahedronGeometry(2.4, 0).scale(1, 0.85, 1).translate(0, 4.6, 0), 0x5f8f3e)),
  pine: () => merge(
    trunk(3, 0.2, 0.14),
    paint(new THREE.ConeGeometry(2.4, 4.2, 7, 1, true).translate(0, 4.4, 0), 0x3f6b38),
    paint(new THREE.ConeGeometry(1.7, 3.4, 7, 1, true).translate(0, 6.6, 0), 0x46763e)),
  cypress: () => merge(trunk(1.6, 0.16, 0.12), paint(new THREE.ConeGeometry(1.1, 7.5, 6, 2, true).translate(0, 5, 0), 0x35592f)),
  palm: () => merge(trunk(7, 0.24, 0.18), ...fronds(7, 0x6f9a3a)),
  olive: () => merge(trunk(1.6, 0.22, 0.16), paint(new THREE.IcosahedronGeometry(1.8, 0).scale(1.25, 0.7, 1.25).translate(0, 2.4, 0), 0x7f8f62)),
  bush: () => merge(paint(new THREE.IcosahedronGeometry(1.1, 0).scale(1.2, 0.7, 1.2).translate(0, 0.55, 0), 0x6b7a3e)),
};

export const TREE_MODEL_NAMES = Object.keys(MODELS) as TreeModel[];

export const triangleCount = (geometry: THREE.BufferGeometry) => geometry.getAttribute('position').count / 3;

/** Built once: the six model geometries and the one material every tree shares. Chunks never dispose them. */
export interface TreeKit {
  geometry(model: TreeModel): THREE.BufferGeometry;
  material: THREE.Material;
}

export function createTreeKit(): TreeKit {
  const geometries = Object.fromEntries(TREE_MODEL_NAMES.map(m => [m, MODELS[m]()])) as Record<TreeModel, THREE.BufferGeometry>;
  return {
    geometry: model => geometries[model],
    material: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  };
}
