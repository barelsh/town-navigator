import test from 'node:test';
import assert from 'node:assert/strict';
import type { TileHeights } from '@town-navigator/shared';
import { createHeightField, POSTS, RING, STEP } from '../scene/heightField.ts';
import { cutToCells, drapeTriangles } from './drape.ts';

const SIZE = 500;

/** A field whose tile 0_0 has height f(x, north) meters at every post, encoded the way TN-48 writes tiles. */
function fieldOf(f: (x: number, north: number) => number) {
  const base = 0, raw = new Int16Array(POSTS * POSTS);
  for (let j = 0; j < POSTS; j++) for (let i = 0; i < POSTS; i++) raw[j * POSTS + i] = Math.round(f((i - RING) * STEP, (j - RING) * STEP) * 100);
  const heights: TileHeights = { step: STEP, posts: POSTS, base, cm: Buffer.from(raw.buffer).toString('base64') };
  const field = createHeightField(0, SIZE);
  field.add(0, 0, heights);
  field.setEnabled(true);
  return field;
}

const plane = fieldOf((x, n) => 40 + 0.2 * x - 0.1 * n);
const tent = fieldOf((x, n) => 60 - 0.8 * Math.abs(x - n)); // a ridge along the cells' own diagonal x = n

// A right triangle 37 m east-west and 23 m north-south, at an offset that crosses 4 x 3 cells. World z = -north.
const flat = [103, 0, -207, 140, 0, -207, 103, 0, -230];

const triangles = (p: number[]) => Array.from({ length: p.length / 9 }, (_, t) =>
  [0, 1, 2].map(k => [p[t * 9 + k * 3], p[t * 9 + k * 3 + 1], p[t * 9 + k * 3 + 2]]));
/** Half the y component of (b - a) x (c - a): positive when the triangle faces up. */
const areaOf = ([a, b, c]: number[][]) => 0.5 * ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]));
const crossY = areaOf;

test('a draped triangle keeps its area (0.1%) and every vertex is on the field', () => {
  const { position } = drapeTriangles(flat, plane);
  const total = triangles(position).reduce((sum, t) => sum + Math.abs(areaOf(t)), 0);
  assert.ok(Math.abs(total - 0.5 * 37 * 23) / (0.5 * 37 * 23) < 0.001, `area ${total}`);
  for (let i = 0; i < position.length; i += 3) {
    assert.ok(Math.abs(position[i + 1] - plane.heightAt(position[i], position[i + 2])) < 1e-9);
  }
  assert.ok(position.length / 9 > 12, 'cut into many pieces');
});

test('over a ridge along a diagonal nothing sinks into the ground and nothing floats', () => {
  const { position } = drapeTriangles(flat, tent);
  let weighted = 0, total = 0;
  for (const t of triangles(position)) {
    const a = Math.abs(areaOf(t));
    const cx = (t[0][0] + t[1][0] + t[2][0]) / 3, cz = (t[0][2] + t[1][2] + t[2][2]) / 3;
    const cy = (t[0][1] + t[1][1] + t[2][1]) / 3;
    for (const v of t) assert.ok(v[1] >= tent.heightAt(v[0], v[2]) - 1e-6, 'no corner lower than the ground');
    weighted += a * (cy - tent.heightAt(cx, cz));
    total += a;
  }
  assert.ok(Math.abs(weighted / total) < 0.001, `mean offset ${weighted / total}`); // each piece is flat on one ground triangle
});

test('each piece lies in one cell and on one side of its diagonal', () => {
  const pieces: number[][][] = [];
  cutToCells([[103, 207], [140, 207], [103, 230]], piece => pieces.push(piece));
  assert.ok(pieces.length >= 12);
  for (const piece of pieces) {
    const xs = piece.map(p => p[0]), ns = piece.map(p => p[1]);
    const i = Math.floor((Math.min(...xs) + 1e-9) / 10), j = Math.floor((Math.min(...ns) + 1e-9) / 10);
    assert.ok(Math.max(...xs) <= (i + 1) * 10 + 1e-9 && Math.max(...ns) <= (j + 1) * 10 + 1e-9, `${JSON.stringify(piece)} spans cells`);
    const sides = piece.map(p => Math.sign(Math.round(((p[0] - i * 10) - (p[1] - j * 10)) * 1e6) / 1e6)).filter(s => s !== 0);
    assert.ok(sides.every(s => s === sides[0]), 'crosses the diagonal');
  }
});

test('normals face up and the winding is kept', () => {
  for (const field of [plane, tent]) {
    const { position, normal } = drapeTriangles(flat, field);
    for (let i = 1; i < normal.length; i += 3) assert.ok(normal[i] > 0, 'normal y > 0');
    for (const t of triangles(position)) assert.ok(crossY(t) > 0, `faces up: ${crossY(t)} ${JSON.stringify(t)}`);
  }
  assert.ok(crossY(triangles(flat)[0]) > 0);
});

test('normalAt matches the plane and is straight up when off', () => {
  const n = { x: 0, y: 0, z: 0 };
  plane.normalAt(120, -215, n);
  // h = 40 + 0.2 x - 0.1 north, z = -north, so dh/dz = +0.1.
  const length = Math.hypot(0.2, 1, 0.1);
  assert.ok(Math.abs(n.x + 0.2 / length) < 1e-6 && Math.abs(n.y - 1 / length) < 1e-6 && Math.abs(n.z + 0.1 / length) < 1e-6, JSON.stringify(n));
  plane.setEnabled(false);
  plane.normalAt(120, -215, n);
  assert.deepEqual(n, { x: 0, y: 1, z: 0 });
  plane.setEnabled(true);
});
