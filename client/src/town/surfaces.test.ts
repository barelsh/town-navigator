import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { TownFeature } from '@town-navigator/shared';
import { addSurfaces, type SurfaceKit } from './surfaces.ts';
import { GROUND_ORDER, SURFACE_STYLES, SURFACE_Y, surfaceOrder } from './surfaceStyles.ts';

const kit: SurfaceKit = { material: () => new THREE.MeshBasicMaterial() };
const square = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const area = (kind: string, coordinates: number[][][]): TownFeature => ({
  type: 'Feature', properties: { '@surface': kind }, geometry: { type: 'Polygon', coordinates },
});

test('surfaces of one rank and family merge into one mesh, each rank gets its own', () => {
  const parent = new THREE.Group();
  const result = addSurfaces(parent, [
    area('grass', [square(0, 0, 10, 10)]),
    area('grass', [square(20, 0, 30, 10)]),
    area('pitch', [square(2, 2, 6, 6)]),
    area('parking', [square(40, 0, 50, 10)]),
  ], kit);
  assert.equal(result.meshes.length, 3);
  assert.equal(parent.children.length, 3);
  const grass = result.meshes.find(m => m.renderOrder === surfaceOrder(SURFACE_STYLES.grass.rank, 'natural'))!;
  assert.equal(grass.geometry.getAttribute('position').count, 12); // two squares, two triangles each
});

test('higher ranks draw later, paved after natural of the same rank, all after the earth', () => {
  assert.ok(surfaceOrder(SURFACE_STYLES.pitch.rank, 'natural') > surfaceOrder(SURFACE_STYLES.grass.rank, 'natural'));
  assert.ok(surfaceOrder(SURFACE_STYLES.parking.rank, 'paved') > surfaceOrder(SURFACE_STYLES.pitch.rank, 'paved'));
  assert.ok(surfaceOrder(1, 'paved') > surfaceOrder(1, 'natural'));
  assert.ok(surfaceOrder(0, 'natural') > GROUND_ORDER);
  assert.ok(surfaceOrder(7, 'water') < 0, 'every ground layer draws before the scene (render order 0)');
});

test('triangles are flat at SURFACE_Y and face up, with holes cut out', () => {
  const parent = new THREE.Group();
  const { meshes } = addSurfaces(parent, [area('grass', [square(0, 0, 10, 10), square(4, 4, 6, 6)])], kit);
  const position = meshes[0].geometry.getAttribute('position');
  let total = 0;
  for (let i = 0; i < position.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, i + k));
    assert.ok(Math.abs(a.y - SURFACE_Y) < 1e-6); // float32
    const normal = b.clone().sub(a).cross(c.clone().sub(a));
    assert.ok(normal.y > 0, 'faces up');
    total += normal.length() / 2;
  }
  assert.ok(Math.abs(total - (100 - 4)) < 1e-6);
});

test('unknown kinds, water and features without a surface are skipped', () => {
  const parent = new THREE.Group();
  const { meshes } = addSurfaces(parent, [
    area('lava', [square(0, 0, 10, 10)]),
    area('water', [square(0, 0, 10, 10)]),
    area('toString', [square(0, 0, 10, 10)]),
    { type: 'Feature', properties: { building: 'yes' }, geometry: { type: 'Polygon', coordinates: [square(0, 0, 5, 5)] } },
  ], kit);
  assert.equal(meshes.length, 0);
});

test('dispose removes the meshes', () => {
  const parent = new THREE.Group();
  const result = addSurfaces(parent, [area('grass', [square(0, 0, 10, 10)])], kit);
  result.dispose();
  assert.equal(parent.children.length, 0);
  result.dispose();
});
