import test from 'node:test';
import assert from 'node:assert/strict';
import type { TileHeights } from '@town-navigator/shared';
import { createHeightField, decodeHeights, POSTS, RING, STEP } from './heightField.ts';

const SIZE = 500, DATUM = 20;

/** A tile whose post (i, j) in meters above sea level is f(i, j), stored the way TN-48 stores it. */
function tileOf(f: (i: number, j: number) => number): TileHeights {
  const base = 50, raw = new Int16Array(POSTS * POSTS);
  for (let j = 0; j < POSTS; j++) for (let i = 0; i < POSTS; i++) raw[j * POSTS + i] = Math.round((f(i, j) - base) * 100);
  return { step: STEP, posts: POSTS, base, cm: Buffer.from(raw.buffer).toString('base64') };
}
const wavy = (i: number, j: number) => 60 + 7 * Math.sin(i * 0.4) + 5 * Math.cos(j * 0.3) + i * 0.2;

test('heightAt returns the post value at every post', () => {
  const field = createHeightField(DATUM, SIZE);
  field.setEnabled(true);
  field.add(0, 0, tileOf(wavy));
  for (const [i, j] of [[1, 1], [10, 7], [30, 44], [50, 50], [25, 1]]) {
    const x = (i - RING) * STEP, north = (j - RING) * STEP;
    const expected = Math.round((wavy(i, j) - 50) * 100) / 100 + 50 - DATUM;
    assert.ok(Math.abs(field.heightAt(x, -north) - expected) < 1e-3, `post ${i},${j}`);
  }
});

test('inside a cell it matches the triangle the mesh draws', () => {
  const field = createHeightField(DATUM, SIZE);
  field.setEnabled(true);
  field.add(0, 0, tileOf(wavy));
  const h = decodeHeights(tileOf(wavy), DATUM);
  const p = (i: number, j: number) => h[j * POSTS + i];
  // Cell (i, j) = (6, 9): posts from x = 50, north = 80. Corners sw, se, ne, nw.
  const i = 6, j = 9, x0 = (i - RING) * STEP, n0 = (j - RING) * STEP;
  const sw = p(i, j), se = p(i + 1, j), ne = p(i + 1, j + 1), nw = p(i, j + 1);
  // The center lies on the sw-ne diagonal, so it is the mean of those two corners.
  assert.ok(Math.abs(field.heightAt(x0 + 5, -(n0 + 5)) - (sw + ne) / 2) < 1e-4);
  // A point in the south-east triangle (sw, se, ne): the plane through those three corners.
  const u = 0.7, v = 0.2;
  assert.ok(Math.abs(field.heightAt(x0 + u * STEP, -(n0 + v * STEP)) - (sw + u * (se - sw) + v * (ne - se))) < 1e-4);
  // And one in the north-west triangle (sw, ne, nw).
  const u2 = 0.2, v2 = 0.7;
  assert.ok(Math.abs(field.heightAt(x0 + u2 * STEP, -(n0 + v2 * STEP)) - (sw + v2 * (nw - sw) + u2 * (ne - nw))) < 1e-4);
});

test('the value at a tile edge is the same from both tiles', () => {
  // Two tiles of one surface: tile 1 starts where tile 0 ends, so its posts shifted by 50 cells.
  const surface = (x: number, n: number) => 70 + 12 * Math.sin(x / 90) + 9 * Math.cos(n / 60);
  const tile = (tx: number) => tileOf((i, j) => surface(tx * SIZE + (i - RING) * STEP, (j - RING) * STEP));
  const field = createHeightField(DATUM, SIZE);
  field.setEnabled(true);
  field.add(0, 0, tile(0));
  field.add(1, 0, tile(1));
  for (const n of [0, 13, 250, 499]) {
    const west = field.heightAt(SIZE - 1e-9, -n), east = field.heightAt(SIZE, -n);
    assert.ok(Math.abs(west - east) < 1e-4, `north ${n}: ${west} vs ${east}`);
  }
  const alone = createHeightField(DATUM, SIZE);
  alone.setEnabled(true);
  alone.add(0, 0, tile(0));
  assert.ok(Math.abs(alone.heightAt(SIZE - 1e-9, -100) - field.heightAt(SIZE, -100)) < 1e-4);
});

test('heightAt is 0 when off, where no tile is loaded, and after a tile is removed', () => {
  const field = createHeightField(DATUM, SIZE);
  field.add(0, 0, tileOf(wavy));
  assert.equal(field.heightAt(100, -100), 0);       // off
  field.setEnabled(true);
  assert.notEqual(field.heightAt(100, -100), 0);
  assert.equal(field.heightAt(2000, -100), 0);      // no tile there
  field.remove(0, 0);
  assert.equal(field.heightAt(100, -100), 0);
});

test('a post is decoded as (base * 100 + cm) / 100 minus the datum', () => {
  const heights = decodeHeights(tileOf(() => 72.34), 22.5);
  assert.ok(Math.abs(heights[0] - (72.34 - 22.5)) < 1e-4);
});

test('a point just past a loaded tile reads that tile\'s ring until the next tile arrives, then agrees with it', () => {
  const surface = (x: number, n: number) => 70 + 12 * Math.sin(x / 90) + 9 * Math.cos(n / 60);
  const tile = (tx: number) => tileOf((i, j) => surface(tx * SIZE + (i - RING) * STEP, (j - RING) * STEP));
  const alone = createHeightField(DATUM, SIZE);
  alone.setEnabled(true);
  alone.add(0, 0, tile(0));
  const both = createHeightField(DATUM, SIZE);
  both.setEnabled(true);
  both.add(0, 0, tile(0));
  both.add(1, 0, tile(1));
  for (const [x, n] of [[500.5, 100], [505, 333], [509.9, 20], [-0.5, 100], [-9.5, 250], [250, -4], [507, -5]]) {
    const near = alone.heightAt(x, -n);
    assert.ok(near !== 0, `${x},${n} is read from the ring`);
    if (x >= 500 && n >= 0 && n < 500) assert.ok(Math.abs(near - both.heightAt(x, -n)) < 1e-4, `${x},${n} agrees once the neighbour is loaded`);
  }
  assert.equal(alone.heightAt(520, -100), 0, 'past the ring: nothing to read');
  const out = { x: 0, y: 0, z: 0 };
  alone.normalAt(505, -100, out);
  assert.ok(out.y > 0 && Math.abs(Math.hypot(out.x, out.y, out.z) - 1) < 1e-6);
});
