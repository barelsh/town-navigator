const test = require('node:test');
const assert = require('node:assert/strict');
const { playsetAnchor, bestAnchor } = require('./playset.js');

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];

test('a square: the center, half the side, turned along the first edge', () => {
  const [x, y, r, angle] = playsetAnchor([rect(0, 0, 20, 20)]);
  assert.ok(Math.abs(x - 10) < 0.05 && Math.abs(y - 10) < 0.05);
  assert.ok(Math.abs(r - 10) < 0.05);
  assert.equal(angle, 0);
});

test('an L shape: the circle sits in the thick arm', () => {
  const l = [[0, 0], [30, 0], [30, 8], [10, 8], [10, 30], [0, 30], [0, 0]];
  const [x, y, r] = playsetAnchor([l]);
  assert.ok(r >= 4.9 && r <= 5.5, `r ${r}`);
  assert.ok(x < 10 && y < 30);
});

test('a hole is avoided', () => {
  const [x, y, r] = playsetAnchor([rect(0, 0, 40, 20), rect(14, 4, 26, 16)]);
  assert.ok(r < 8);
  assert.ok(!(x > 14 && x < 26 && y > 4 && y < 16));
});

test('a rotated rectangle follows its longest edge', () => {
  const a = Math.PI / 6, c = Math.cos(a), s = Math.sin(a);
  const ring = [[0, 0], [20, 0], [20, 8], [0, 8], [0, 0]].map(([x, y]) => [x * c - y * s, x * s + y * c]);
  const [, , r, angle] = playsetAnchor([ring]);
  assert.ok(Math.abs(r - 4) < 0.05);
  assert.ok(Math.abs(angle - a) < 0.002);
});

test('a strip thinner than 2 m has no anchor', () => {
  assert.equal(playsetAnchor([rect(0, 0, 40, 1.5)]), undefined);
});

test('a MultiPolygon uses the polygon with the largest radius', () => {
  const [x] = bestAnchor({ type: 'MultiPolygon', coordinates: [[rect(0, 0, 6, 6)], [rect(100, 0, 120, 20)]] });
  assert.ok(x > 100);
});
