import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { groundUnder, plinthGeometry, SINK } from './buildingGround.ts';
import type { Point2 } from './geometry.ts';

const square: Point2[] = [[0, 0], [40, 0], [40, 40], [0, 40]];

test('groundUnder on a plane field gives the heights at the ring vertices', () => {
  const plane = { heightAt: (x: number, z: number) => 100 + 0.1 * x + 0.05 * z };
  const { low, top } = groundUnder(square, plane);
  assert.equal(low, 100);
  assert.ok(Math.abs(top - (100 + 4 + 2)) < 1e-9);
});

test('groundUnder finds a single raised post inside the footprint', () => {
  const bump = { heightAt: (x: number, z: number) => (x === 20 && z === 20 ? 7 : 1) };
  const { low, top } = groundUnder(square, bump);
  assert.equal(top, 7);
  assert.equal(low, 1);
});

test('groundUnder ignores posts outside the ring', () => {
  const field = { heightAt: (x: number) => (x > 100 ? 50 : 2) };
  assert.deepEqual(groundUnder(square, field), { low: 2, top: 2 });
});

test('plinthGeometry is null under 0.1 m and otherwise spans low - 0.8 to top', () => {
  const shape = new THREE.Shape(square.map(([x, z]) => new THREE.Vector2(x, z)));
  assert.equal(plinthGeometry(shape, 5, 5.05), null);
  const geometry = plinthGeometry(shape, 5, 9)!;
  geometry.computeBoundingBox();
  assert.ok(Math.abs(geometry.boundingBox!.min.y - (5 - SINK)) < 1e-6);
  assert.ok(Math.abs(geometry.boundingBox!.max.y - 9) < 1e-6);
});
