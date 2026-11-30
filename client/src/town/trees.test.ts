import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { TownFeature } from '@town-navigator/shared';
import type { Obstacle } from './collision.ts';
import type { StreetSegment } from './roads.ts';
import { createTreeKit, TREE_MODEL_NAMES, triangleCount } from './treeModels.ts';
import { MAX_TREES_PER_TILE, TREE_BLOCK } from './treeRules.ts';
import { addTrees, plantTrees } from './trees.ts';

const square = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const area = (id: string, kind: string, ring: number[][], extra: Record<string, string> = {}): TownFeature => ({
  type: 'Feature', properties: { '@id': id, '@surface': kind, ...extra }, geometry: { type: 'Polygon', coordinates: [ring] },
});
const forest = (ring: number[][], id = 'way/1') => area(id, 'forest', ring);
const key = (t: { x: number; z: number; model: string }) => `${t.x.toFixed(4)},${t.z.toFixed(4)},${t.model}`;
const keys = (trees: ReturnType<typeof plantTrees>) => trees.map(key).sort();
const road = (ax: number, az: number, bx: number, bz: number, halfWidth: number): StreetSegment =>
  ({ ax, az, bx, bz, halfWidth, name: undefined, drivable: true, oneway: 0 });
const building = (x0: number, z0: number, x1: number, z1: number): Obstacle =>
  ({ ring: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], minX: x0, maxX: x1, minZ: z0, maxZ: z1 });

test('the six models have 20 to 38 triangles each', () => {
  const kit = createTreeKit();
  for (const model of TREE_MODEL_NAMES) {
    const tris = triangleCount(kit.geometry(model));
    assert.ok(tris >= 20 && tris <= 38, `${model}: ${tris}`);
  }
  assert.equal(TREE_MODEL_NAMES.length, 6);
});

test('the same input gives the same trees', () => {
  const features = [forest(square(0, 0, 120, 90))];
  const a = plantTrees(features, [], []);
  assert.ok(a.length > 100);
  assert.deepEqual(plantTrees(features, [], []), a);
});

test('a polygon cut in two at a tile border plants the union of the trees the whole polygon plants', () => {
  const whole = plantTrees([forest(square(300, -100, 700, 100))], [], []);
  const left = plantTrees([{ ...forest(square(300, -100, 500, 100)), properties: { '@id': 'way/1', '@surface': 'forest', part: '0' } }], [], []);
  const right = plantTrees([{ ...forest(square(500, -100, 700, 100)), properties: { '@id': 'way/1', '@surface': 'forest', part: '1' } }], [], []);
  assert.ok(left.length > 0 && right.length > 0);
  assert.deepEqual([...keys(left), ...keys(right)].sort(), keys(whole));
});

test('trees keep clear of roads, buildings, streams, pitches and water', () => {
  const features: TownFeature[] = [
    forest(square(0, 0, 200, 200)),
    area('way/2', 'pitch', square(120, 20, 180, 80)),
    area('way/3', 'water', square(20, 120, 80, 180)),
    { type: 'Feature', properties: { '@id': 'way/4', waterway: 'stream' }, geometry: { type: 'LineString', coordinates: [[0, 100], [200, 100]] } },
  ];
  const trees = plantTrees(features, [road(100, 0, 100, -200, 4)], [building(30, -70, 70, -30)], Infinity);
  assert.ok(trees.length > 300);
  for (const t of trees) {
    assert.ok(!(Math.abs(t.x - 100) < 4 + 2 && t.z <= 0), `road ${key(t)}`);
    assert.ok(!(t.x > 30 - 1.5 && t.x < 70 + 1.5 && t.z > -70 - 1.5 && t.z < -30 + 1.5), `building ${key(t)}`);
    assert.ok(!(t.x > 120 && t.x < 180 && -t.z > 20 && -t.z < 80), `pitch ${key(t)}`);
    assert.ok(!(t.x > 20 && t.x < 80 && -t.z > 120 && -t.z < 180), `water ${key(t)}`);
    assert.ok(Math.abs(-t.z - 100) >= 1.5 + 0.5, `stream ${key(t)}`);
  }
});

test('holes stay bare', () => {
  const f: TownFeature = { type: 'Feature', properties: { '@id': 'way/9', '@surface': 'forest' },
    geometry: { type: 'Polygon', coordinates: [square(0, 0, 100, 100), square(30, 30, 70, 70)] } };
  for (const t of plantTrees([f], [], [])) assert.ok(!(t.x > 30 && t.x < 70 && -t.z > 30 && -t.z < 70));
});

test('over the cap, the trees with the lowest keep-numbers stay', () => {
  const big = [forest(square(0, 0, 460, 460))]; // about 5,300 candidates
  const all = plantTrees(big, [], [], Infinity);
  assert.ok(all.length >= 5000, `${all.length}`);
  const capped = plantTrees(big, [], []);
  assert.equal(capped.length, MAX_TREES_PER_TILE);
  const expected = [...all].sort((a, b) => a.keep - b.keep).slice(0, MAX_TREES_PER_TILE);
  assert.deepEqual(keys(capped), keys(expected));
});

test('an orchard plants olives on a 6 m grid, within 0.25 m', () => {
  const trees = plantTrees([area('way/5', 'orchard', square(0, 0, 60, 60))], [], []);
  assert.ok(trees.length >= 90);
  for (const t of trees) {
    assert.equal(t.model, 'olive');
    for (const v of [t.x, t.z]) assert.ok(Math.abs(v - (Math.round(v / 6 - 0.5) + 0.5) * 6) <= 0.25 + 1e-9, key(t));
  }
});

test('where trees grow: parks and gardens yes, plain lawns and dog parks no', () => {
  assert.ok(plantTrees([area('way/6', 'grass', square(0, 0, 100, 100), { leisure: 'park' })], [], []).length > 30);
  assert.equal(plantTrees([area('way/7', 'grass', square(0, 0, 100, 100), { landuse: 'grass' })], [], []).length, 0);
  assert.equal(plantTrees([area('way/8', 'grass', square(0, 0, 100, 100), { leisure: 'dog_park' })], [], []).length, 0);
  assert.equal(plantTrees([area('way/10', 'farmland', square(0, 0, 100, 100))], [], []).length, 0);
});

test('mapped trees stand exactly where mapped as broadleaves and survive the cap; tree rows every 8 m', () => {
  const features: TownFeature[] = [
    forest(square(0, 0, 460, 460)),
    { type: 'Feature', id: 'node/1', properties: { '@id': 'node/1', natural: 'tree' }, geometry: { type: 'Point', coordinates: [12.5, 40.25] } },
    { type: 'Feature', properties: { '@id': 'way/11', natural: 'tree_row' }, geometry: { type: 'LineString', coordinates: [[1000, 0], [1032, 0]] } },
  ];
  const trees = plantTrees(features, [], []);
  assert.equal(trees.length, MAX_TREES_PER_TILE + 5, 'the cap is per tile-sized cell: 2,000 in the forest cell, 5 in the row cell');
  const mapped = trees.filter(t => t.keep === 0);
  assert.equal(mapped.length, 1 + 5);
  assert.ok(mapped.every(t => t.model === 'broadleaf'));
  assert.ok(mapped.some(t => t.x === 12.5 && t.z === -40.25));
  assert.deepEqual(mapped.filter(t => t.x >= 1000).map(t => t.x).sort((a, b) => a - b), [1000, 1008, 1016, 1024, 1032]);
});

test('the cap is per 500 m cell, so the whole town plants what its tiles plant', () => {
  const left = forest(square(0, 0, 460, 460), 'way/20'), right = forest(square(500, 0, 960, 460), 'way/21');
  const together = plantTrees([left, right], [], []);
  assert.equal(together.length, 2 * MAX_TREES_PER_TILE);
  assert.deepEqual(keys(together), [...keys(plantTrees([left], [], [])), ...keys(plantTrees([right], [], []))].sort());
});

test('addTrees makes one instanced mesh per model and block used; dispose frees the instance buffers only', () => {
  const kit = createTreeKit();
  const parent = new THREE.Group();
  const trees = plantTrees([forest(square(0, 0, 200, 200))], [], []);
  const planted = addTrees(parent, trees, kit);
  assert.equal(planted.count, trees.length);
  assert.ok(planted.meshes.length >= 2 && planted.meshes.length <= 6 * 4, 'at most 6 models in each of the 4 blocks');
  assert.equal(planted.meshes.reduce((n, m) => n + m.count, 0), trees.length);
  assert.equal(parent.children.length, planted.meshes.length);
  const geometry = kit.geometry('pine');
  planted.dispose();
  assert.equal(parent.children.length, 0);
  assert.ok(geometry.getAttribute('position').count > 0, 'kit geometry survives');
});

test('trees are grouped in 125 m blocks, and every instance sits inside its mesh\'s block', () => {
  const trees = plantTrees([forest(square(0, 0, 460, 460))], [], []);
  const { meshes } = addTrees(new THREE.Group(), trees, createTreeKit());
  assert.ok(meshes.length > 6, 'more than one mesh per model');
  const m = new THREE.Matrix4(), at = new THREE.Vector3();
  for (const mesh of meshes) {
    const cells = new Set<string>();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      at.setFromMatrixPosition(m);
      cells.add(`${Math.floor(at.x / TREE_BLOCK)},${Math.floor(at.z / TREE_BLOCK)}`);
    }
    assert.equal(cells.size, 1);
  }
  assert.equal(meshes.reduce((n, mesh) => n + mesh.count, 0), trees.length);
});

test('a camera looking at one corner of a tile draws only the blocks it touches', () => {
  const trees = plantTrees([forest(square(0, 0, 460, 460))], [], []);
  const { meshes } = addTrees(new THREE.Group(), trees, createTreeKit());
  const camera = new THREE.PerspectiveCamera(20, 1, 0.5, 120); // a narrow view: the artifact's 60 deg x 1.6 camera sees about 91 deg and so the whole forest
  camera.position.set(20, 5, -20); camera.lookAt(120, 5, -120); camera.updateMatrixWorld();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const drawn = meshes.filter(mesh => frustum.intersectsObject(mesh)); // uses the mesh's bounding sphere
  assert.ok(drawn.length > 0 && drawn.length < meshes.length * 0.6, `${drawn.length} of ${meshes.length}`);
});
