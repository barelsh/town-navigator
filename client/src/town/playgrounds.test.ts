import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { TownFeature } from '@town-navigator/shared';
import { addPlaysets, MIN_PLAYSET_SCALE, placePlaysets } from './playgrounds.ts';
import { createPlaysetKit, PLAYSET_RADIUS, ROOF_PEAK } from './playsetModel.ts';
import { triangleCount } from './treeModels.ts';

const square = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const playground = (ring: number[][], playset?: string, extra: Record<string, string> = {}): TownFeature => ({
  type: 'Feature',
  properties: { '@id': 'way/1', '@surface': 'playground', ...(playset ? { '@playset': playset } : {}), ...extra },
  geometry: { type: 'Polygon', coordinates: [ring] },
});

test('the playset has 1,160 solid and 46 net triangles', () => {
  const kit = createPlaysetKit();
  assert.equal(triangleCount(kit.solid), 1160);
  assert.equal(triangleCount(kit.nets), 46);
  assert.ok(triangleCount(kit.solid) + triangleCount(kit.nets) <= 1206);
});

test('the playset fits inside its radius, and the sails clear the tower roof', () => {
  const kit = createPlaysetKit();
  for (const geometry of [kit.solid, kit.nets]) {
    const p = geometry.getAttribute('position');
    let farthest = 0;
    for (let i = 0; i < p.count; i++) farthest = Math.max(farthest, Math.hypot(p.getX(i), p.getZ(i)));
    assert.ok(farthest <= PLAYSET_RADIUS + 0.01, `farthest vertex ${farthest.toFixed(2)} m`);
  }
  const position = kit.solid.getAttribute('position'), color = kit.solid.getAttribute('color');
  const sail = new THREE.Color(0xb9b68c);
  let lowest = Infinity, found = 0;
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(color.getX(i) - sail.r) > 1e-4 || Math.abs(color.getY(i) - sail.g) > 1e-4 || Math.abs(color.getZ(i) - sail.b) > 1e-4) continue;
    lowest = Math.min(lowest, position.getY(i));
    found++;
  }
  assert.equal(found, 24, 'two sails of four triangles');
  assert.ok(lowest >= ROOF_PEAK + 0.4, `lowest sail vertex ${lowest} vs roof ${ROOF_PEAK}`);
});

test('one placement per playground with the stored angle and a scale clamped to [0.4, 1]', () => {
  const ring = square(0, 0, 40, 40);
  const [big, small, mid] = placePlaysets([
    playground(ring, '20,20,19.6,1.5'), playground(ring, '20,20,2.8,-2.4'), playground(ring, '20,20,5.84,0.25'),
  ]);
  assert.deepEqual([big.x, big.z, big.yaw, big.scale], [20, -20, 1.5, 1]);
  assert.equal(small.scale, MIN_PLAYSET_SCALE);
  assert.equal(small.yaw, -2.4);
  assert.ok(Math.abs(mid.scale - 5.84 / PLAYSET_RADIUS) < 1e-9);
  assert.equal(placePlaysets([playground(ring, '20,20,8,0'), playground(ring, '20,20,8,0')]).length, 2);
});

test('a tile piece that does not contain the anchor builds nothing', () => {
  const anchor = '506.53,-222.25,3.72,2.256';
  assert.equal(placePlaysets([playground(square(400, -300, 500, -200), anchor, { part: '0' })]).length, 0);
  assert.equal(placePlaysets([playground(square(500, -300, 600, -200), anchor, { part: '1' })]).length, 1);
});

test('an anchor inside a hole of the piece is not built', () => {
  const f = playground(square(0, 0, 40, 40), '20,20,5,0');
  (f.geometry as GeoJSON.Polygon).coordinates.push(square(15, 15, 25, 25));
  assert.equal(placePlaysets([f]).length, 0);
});

test('nothing without @playset, a bad anchor or another surface', () => {
  const ring = square(0, 0, 40, 40);
  assert.equal(placePlaysets([playground(ring)]).length, 0);
  assert.equal(placePlaysets([playground(ring, 'a,b,c,d')]).length, 0);
  assert.equal(placePlaysets([{ ...playground(ring, '20,20,8,0'), properties: { '@surface': 'grass', '@playset': '20,20,8,0' } }]).length, 0);
});

test('addPlaysets makes two instanced meshes, and dispose removes both', () => {
  const kit = createPlaysetKit();
  const parent = new THREE.Group();
  const placements = placePlaysets([playground(square(0, 0, 40, 40), '20,20,8,0.5'), playground(square(100, 0, 140, 40), '120,20,8,0.5')]);
  const playsets = addPlaysets(parent, placements, kit);
  assert.equal(playsets.count, 2);
  assert.equal(parent.children.length, 2);
  assert.ok(playsets.meshes.every(m => m instanceof THREE.InstancedMesh && m.count === 2));
  assert.equal(playsets.meshes[0].geometry, kit.solid); // shared, not copied
  playsets.dispose();
  assert.equal(parent.children.length, 0);
  assert.equal(addPlaysets(parent, [], kit).count, 0);
});
