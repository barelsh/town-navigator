import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { TownFeature } from '@town-navigator/shared';
import { addWater, waterwayWidth, type WaterKit } from './water.ts';
import { SURFACE_Y } from './surfaceStyles.ts';

test('waterwayWidth: widths by type', () => {
  assert.equal(waterwayWidth({ waterway: 'stream' }), 3);
  assert.equal(waterwayWidth({ waterway: 'stream', intermittent: 'yes' }), 3);
  assert.equal(waterwayWidth({ waterway: 'river' }), 8);
  assert.equal(waterwayWidth({ waterway: 'canal' }), 4);
  assert.equal(waterwayWidth({ waterway: 'drain' }), 1.5);
  assert.equal(waterwayWidth({ waterway: 'ditch' }), 1.2);
});

test('waterwayWidth: a width tag overrides, clamped to 0.5 to 30 m', () => {
  assert.equal(waterwayWidth({ waterway: 'stream', width: '6' }), 6);
  assert.equal(waterwayWidth({ waterway: 'stream', width: '200' }), 30);
  assert.equal(waterwayWidth({ waterway: 'stream', width: '0.1' }), 0.5);
  assert.equal(waterwayWidth({ waterway: 'stream', width: 'wide' }), 3);
});

test('waterwayWidth: culverts, negative layers and unknown types are not drawn', () => {
  assert.equal(waterwayWidth({ waterway: 'stream', tunnel: 'culvert' }), null);
  assert.equal(waterwayWidth({ waterway: 'stream', layer: '-1' }), null);
  assert.equal(waterwayWidth({ waterway: 'stream', tunnel: 'no' }), 3);
  assert.equal(waterwayWidth({ waterway: 'dam' }), null);
  assert.equal(waterwayWidth({ waterway: 'toString' }), null);
  assert.equal(waterwayWidth({}), null);
});

const kit: WaterKit = {
  water: new THREE.MeshBasicMaterial(), pool: new THREE.MeshBasicMaterial(),
  bank: new THREE.MeshBasicMaterial(), shore: new THREE.MeshBasicMaterial(), tick() {},
};
const square = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const stream = (properties: Record<string, string>): TownFeature => ({
  type: 'Feature', properties: { waterway: 'stream', ...properties },
  geometry: { type: 'LineString', coordinates: [[0, 0], [50, 0], [100, 20]] },
});

test('a stream draws a bank band and water; a culvert draws nothing', () => {
  const parent = new THREE.Group();
  const { meshes } = addWater(parent, [stream({}), stream({ tunnel: 'culvert', layer: '-1' })], kit);
  assert.equal(meshes.length, 2); // bank, water
  assert.deepEqual(meshes.map(m => m.renderOrder), [...meshes.map(m => m.renderOrder)].sort((a, b) => a - b), 'bank first, water over it');
  for (const mesh of meshes) assert.ok(Math.abs(mesh.position.y - SURFACE_Y) < 1e-9);
  assert.ok(meshes[0].geometry.getAttribute('uv'), 'the bank has world UVs');
});

test('a lake gets water and a shore; a pool gets water in its own mesh and no shore', () => {
  const lake: TownFeature = { type: 'Feature', properties: { '@surface': 'water' }, geometry: { type: 'Polygon', coordinates: [square(0, 0, 40, 30)] } };
  const pool: TownFeature = { type: 'Feature', properties: { '@surface': 'pool' }, geometry: { type: 'Polygon', coordinates: [square(0, 0, 10, 5)] } };
  assert.equal(addWater(new THREE.Group(), [lake], kit).meshes.length, 2); // shore, water
  assert.equal(addWater(new THREE.Group(), [pool], kit).meshes.length, 1);
});

test('at most 4 meshes however many features, and dispose removes them', () => {
  const parent = new THREE.Group();
  const lake: TownFeature = { type: 'Feature', properties: { '@surface': 'water' }, geometry: { type: 'Polygon', coordinates: [square(0, 0, 40, 30)] } };
  const pool: TownFeature = { type: 'Feature', properties: { '@surface': 'pool' }, geometry: { type: 'Polygon', coordinates: [square(60, 0, 70, 5)] } };
  const result = addWater(parent, [lake, pool, stream({}), stream({ waterway: 'ditch' })], kit);
  assert.equal(result.meshes.length, 4);
  result.dispose();
  assert.equal(parent.children.length, 0);
});
