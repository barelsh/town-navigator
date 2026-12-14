import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createPartMaterials, createPartStore, wallsOf, windOutward } from './facadeKit.ts';
import type { Point2 } from './geometry.ts';

const wall = wallsOf(windOutward([[0, 0], [10, 0], [10, 10], [0, 10]] as Point2[]))[0];
const outward = new THREE.Vector3(wall.nx, 0, wall.nz);

function placed(flat: boolean, sizeU: number, sizeW: number) {
  const kit = createPartMaterials({ part: { color: 0xffffff, opacity: 0.2, flat } });
  const store = createPartStore(kit);
  store.place('part', wall, 5, 2, 0.02, sizeU, 1, sizeW);
  const [mesh] = store.finish(new THREE.Group()).meshes;
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(0, matrix);
  const position = new THREE.Vector3().setFromMatrixPosition(matrix);
  const facing = new THREE.Vector3(0, 0, 1).transformDirection(matrix);
  return { mesh, matrix, position, facing, fromWall: (position.x - wall.ax) * wall.nx + (position.z - wall.az) * wall.nz };
}

test('a flat part is a 2-triangle panel on the box front face, facing out', () => {
  const { mesh, matrix, facing, fromWall } = placed(true, 2, 0.04);
  assert.equal(mesh.geometry.index!.count / 3, 2);
  assert.ok(Math.abs(fromWall - 0.04) < 1e-6);
  assert.ok(facing.distanceTo(outward) < 1e-6);
  assert.ok(matrix.determinant() > 0);
});

test('a flat part thin along the wall stands out from the wall', () => {
  const { matrix, facing, fromWall } = placed(true, 0.03, 1.4);
  assert.ok(Math.abs(fromWall - 0.02) < 1e-6);
  assert.ok(Math.abs(facing.dot(outward)) < 1e-6);
  assert.ok(matrix.determinant() > 0);
});

test('other parts stay boxes centred at their offset', () => {
  const { mesh, fromWall } = placed(false, 2, 0.04);
  assert.equal(mesh.geometry.index!.count / 3, 12);
  assert.ok(Math.abs(fromWall - 0.02) < 1e-6);
});
