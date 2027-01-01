import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TileHeights } from '@town-navigator/shared';
import { createHeightField, POSTS, RING, STEP } from '../scene/heightField.ts';
import { drapeTriangles } from './drape.ts';
import { labelFlipped, labelTriangles, labelUvs, type LabelSpot } from './streetLabels.ts';

const EAST = Math.PI / 2, NORTH = Math.PI; // forward is (sin h, cos h) in x, z; z is south

test('a street label reads upright across the car, and holds still on the street the car drives along', () => {
  // Text running east (dir 1, 0) for a car going north: its right is east, so it is upright; going south it is turned.
  assert.equal(labelFlipped(1, 0, NORTH, true), false);
  assert.equal(labelFlipped(1, 0, 0, false), true);
  // Driving along the text, small heading changes leave it as it was, either way.
  for (const was of [true, false]) for (const wiggle of [-0.3, -0.01, 0, 0.01, 0.3]) assert.equal(labelFlipped(1, 0, EAST + wiggle, was), was);
});

/** A valley running north-south along x = 250: the ground climbs 30% away from it on both sides. */
const valley = (() => {
  const raw = new Int16Array(POSTS * POSTS);
  for (let j = 0; j < POSTS; j++) for (let i = 0; i < POSTS; i++) raw[j * POSTS + i] = Math.round(30 * Math.abs((i - RING) * STEP - 250));
  const heights: TileHeights = { step: STEP, posts: POSTS, base: 0, cm: Buffer.from(raw.buffer).toString('base64') };
  const field = createHeightField(0, 500);
  field.add(0, 0, heights);
  field.setEnabled(true);
  return field;
})();
const spot: LabelSpot = { x: 252, z: -203, dirX: 1, dirZ: 0, length: 26, height: 4 }; // across the valley's bottom

test('a street label lies on a road that bends under it, whole', () => {
  const laid = labelTriangles(spot, flat => drapeTriangles(flat, valley).position);
  let area = 0;
  for (let k = 0; k < laid.length; k += 9) {
    // On the ground at every corner and in the middle of every piece, so no part is under the road.
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = laid.slice(k, k + 9);
    for (const [x, y, z] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz], [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3]]) {
      assert.ok(Math.abs(y - valley.heightAt(x, z)) < 1e-3, `${y - valley.heightAt(x, z)} m off the road at ${x}, ${z}`);
    }
    area += ((bz - az) * (cx - ax) - (bx - ax) * (cz - az)) / 2;
  }
  assert.ok(Math.abs(area - spot.length * spot.height) < 0.1, `facing up, ${area} m²`);
});

test('a flipped label turns the text around on the same spot', () => {
  const laid = labelTriangles(spot);
  const upright = labelUvs(spot, laid, false), turned = labelUvs(spot, laid, true);
  assert.deepEqual(upright.map(v => Math.round(v * 1e6) / 1e6), [0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]); // u along the text, v up it
  turned.forEach((v, i) => assert.ok(Math.abs(v - (1 - upright[i])) < 1e-9));
});
