const test = require('node:test');
const assert = require('node:assert/strict');
const { clipRing, clipPolygon, clipLine, ringArea } = require('./clip.js');

const square = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('a square crossing one border gives two pieces whose areas add up', () => {
  const ring = square(400, 100, 600, 300);
  const left = clipRing(ring, [0, 0, 500, 500]);
  const right = clipRing(ring, [500, 0, 1000, 500]);
  near(ringArea(left), 100 * 200);
  near(ringArea(right), 100 * 200);
  near(ringArea(left) + ringArea(right), ringArea(ring));
});

test('a ring with a hole keeps the clipped hole', () => {
  const polygon = [square(0, 0, 100, 100), square(40, 40, 60, 60)];
  const clipped = clipPolygon(polygon, [0, 0, 50, 100]);
  assert.equal(clipped.length, 2);
  near(ringArea(clipped[0]) - ringArea(clipped[1]), 50 * 100 - 10 * 20);
  assert.equal(clipPolygon(polygon, [0, 0, 30, 100]).length, 1); // hole outside the rectangle
});

test('a concave U across a border keeps its total area', () => {
  const u = [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30], [0, 0]];
  const a = clipRing(u, [0, 0, 15, 100]);
  const b = clipRing(u, [15, 0, 100, 100]);
  near(ringArea(a) + ringArea(b), ringArea(u));
});

test('a ring fully outside is null', () => {
  assert.equal(clipRing(square(10, 10, 20, 20), [100, 100, 200, 200]), null);
  assert.equal(clipPolygon([square(10, 10, 20, 20)], [100, 100, 200, 200]), null);
});

test('a ring on the border line has no area and is dropped', () => {
  const touching = square(-10, 0, 0, 10); // shares only the x = 0 edge with the rectangle
  const clipped = clipRing(touching, [0, 0, 100, 100]);
  assert.ok(clipped === null || ringArea(clipped) < 1e-9);
  assert.equal(clipPolygon([touching], [0, 0, 100, 100]), null);
});

test('a ring inside is returned unchanged', () => {
  const ring = square(10, 10, 20, 20);
  assert.deepEqual(clipRing(ring, [0, 0, 100, 100]), ring);
});

test('lines are cut at the rectangle and keep the parts inside', () => {
  const pieces = clipLine([[-10, 5], [20, 5], [20, 50], [5, 50], [5, 8]], [0, 0, 15, 15]);
  assert.deepEqual(pieces, [[[0, 5], [15, 5]], [[5, 15], [5, 8]]]);
  assert.deepEqual(clipLine([[20, 20], [30, 30]], [0, 0, 15, 15]), []);
});
