import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { distanceToSegment } from '../town/geometry.ts';
import type { StreetSegment } from '../town/roads.ts';
import { CELLS, STEP } from './heightField.ts';
import { buildRock, createRockMaterial, decodeRock, rockAt } from './rock.ts';

const SIZE = CELLS * STEP;
/** Rises 10 m per 10 m to the north, so downhill is south (+z). */
const slope = { heightAt: (_x: number, z: number) => -z };
const material = createRockMaterial();

function maskOf(cells: [i: number, j: number][]): Uint8Array {
  const mask = new Uint8Array(CELLS * CELLS);
  for (const [i, j] of cells) mask[j * CELLS + i] = 1;
  return mask;
}

function encode(mask: Uint8Array): string {
  const bytes = new Uint8Array(Math.ceil(mask.length / 8));
  mask.forEach((bit, i) => { if (bit) bytes[i >> 3] |= 1 << (i & 7); });
  return btoa(String.fromCharCode(...bytes));
}

const verticesOf = (mesh: THREE.Mesh) => {
  const p = mesh.geometry.getAttribute('position');
  return Array.from({ length: p.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(p, i));
};

test('decodeRock reads the bits row by row from the south-west', () => {
  const mask = maskOf([[0, 0], [9, 0], [3, 2], [CELLS - 1, CELLS - 1]]);
  assert.deepEqual(decodeRock(encode(mask)), mask);
});

test('rockAt finds the marked cells of its own tile, in world coordinates', () => {
  const on = rockAt(maskOf([[1, 2]]), -1, 1, SIZE);
  assert.equal(on(-SIZE + 15, -(SIZE + 25)), true);
  assert.equal(on(-SIZE + 25, -(SIZE + 25)), false);
  assert.equal(on(15, -(SIZE + 25)), false); // the next tile's
});

test('a tile with no marked cells has no rock', () => {
  assert.equal(buildRock(slope, 0, 0, SIZE, maskOf([]), [], material), undefined);
});

test('the border of the rock stays on the earth and the inside is pushed downhill', () => {
  const mesh = buildRock(slope, 0, 0, SIZE, maskOf([[5, 5], [6, 5]]), [], material)!;
  assert.equal(mesh.geometry.getAttribute('position').count, 2 * 32 * 3);
  // The outline of the two cells: x 50..70, north 50..60. Its vertices are 5 cm above the slope, unmoved.
  const vertices = verticesOf(mesh);
  const still = vertices.filter(v => Math.abs(v.y - 0.05 + v.z) < 1e-3);
  for (const [x, north] of [[50, 50], [70, 60], [55, 50], [65, 60]]) {
    assert.ok(still.some(v => Math.abs(v.x - x) < 1e-3 && Math.abs(v.z + north) < 1e-3), `${x}, ${north} is pinned`);
  }
  // The rest jut out to the south, above the ground there, including those on the edge the two cells share.
  const pushed = vertices.filter(v => !still.includes(v));
  assert.ok(pushed.length > 0);
  for (const v of pushed) assert.ok(v.y > slope.heightAt(v.x, v.z) + 0.3);
  assert.ok(pushed.some(v => Math.abs(v.x - 60) < 1e-3));
});

test('every triangle faces up', () => {
  const mesh = buildRock(slope, 0, 0, SIZE, maskOf([[5, 5]]), [], material)!;
  const normals = mesh.geometry.getAttribute('normal');
  for (let i = 0; i < normals.count; i++) assert.ok(normals.getY(i) > 0);
});

test('rock does not bridge a step in the earth', () => {
  // A portal: 8 m down at x = 56, inside the cell from 50 to 60.
  const step = { heightAt: (x: number, _z: number) => (x < 56 ? 8 : 0) };
  const mesh = buildRock(step, 0, 0, SIZE, maskOf([[5, 5]]), [], material)!;
  assert.equal(mesh.geometry.getAttribute('position').count, 24 * 3); // one column of quads is left out
});

test('rock is cut away along a road', () => {
  const road: StreetSegment = { ax: 0, az: -55, bx: 200, bz: -55, halfWidth: 3, name: undefined, drivable: true, oneway: 0 };
  const cells: [number, number][] = [[5, 4], [5, 5], [5, 6]];
  const whole = buildRock(slope, 0, 0, SIZE, maskOf(cells), [], material)!;
  const cut = buildRock(slope, 0, 0, SIZE, maskOf(cells), [road], material)!;
  const vertices = verticesOf(cut);
  assert.ok(vertices.length < whole.geometry.getAttribute('position').count);
  for (const v of vertices) assert.ok(distanceToSegment(v.x, v.z, road.ax, road.az, road.bx, road.bz) >= road.halfWidth - 1e-3);
});
