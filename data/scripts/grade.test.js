const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGradeChains, gradeString, gradeKind, parseGrade } = require('./grade.js');

const ground = (x) => 50 + x * 0.1; // a ramp: 0.1 m per meter east
const way = (id, coords, nodes, kind = 'bridge', layer = 1) => ({ id, kind, layer, coords, nodes });
const A = way('A', [[0, 0], [100, 0]], [1, 2]);
const B = way('B', [[100, 0], [300, 0]], [2, 3]);

test('gradeKind: bridges and tunnels of highways, "no" excluded', () => {
  assert.equal(gradeKind({ highway: 'secondary', bridge: 'yes' }), 'bridge');
  assert.equal(gradeKind({ highway: 'footway', tunnel: 'yes' }), 'tunnel');
  assert.equal(gradeKind({ highway: 'secondary', bridge: 'no' }), null);
  assert.equal(gradeKind({ bridge: 'yes' }), null);
});

test('a straight chain of two ways gets one grade, ground to ground', () => {
  const { grades, stats } = buildGradeChains([A, B], ground);
  assert.deepEqual(grades.get('A'), { h0: 50, h1: 80, L: 300, s0: 0, dir: 1 });
  assert.deepEqual(grades.get('B'), { h0: 50, h1: 80, L: 300, s0: 100, dir: 1 });
  assert.deepEqual(stats, { chains: 1, bridges: 2, tunnels: 0, fallbacks: 0 });
});

test('a way that runs against the chain gets dir -1 and its offset from the far end', () => {
  const reversed = way('B', [[300, 0], [100, 0]], [3, 2]);
  const { grades } = buildGradeChains([A, reversed], ground);
  assert.deepEqual(grades.get('B'), { h0: 50, h1: 80, L: 300, s0: 300, dir: -1 });
  // The same chain walked from the other end: the first way is the one that is reversed.
  const { grades: other } = buildGradeChains([reversed, A], ground);
  assert.equal(other.get('A').h0 + other.get('A').h1, 130);
  for (const id of ['A', 'B']) assert.equal(other.get(id).L, 300);
});

test('a piece of a split way carries the chain grade and its own offset', () => {
  const { grades } = buildGradeChains([A, way('B', [[300, 0], [100, 0]], [3, 2])], ground);
  const g = grades.get('B');
  // The piece starts 50 m along B's coordinates, that is 250 m along the chain (B's first coordinate is at 300).
  assert.equal(gradeString(g, 50), '50 80 300 250 -1');
  assert.deepEqual(parseGrade(gradeString(g, 50)), { h0: 50, h1: 80, L: 300, s0: 250, dir: -1 });
  const deckAt = (p, d) => p.h0 + (p.h1 - p.h0) * Math.min(Math.max((p.s0 + p.dir * d) / p.L, 0), 1);
  // 50 m into the piece (100 m from B's first coordinate, at x = 200) the deck is 50 + 0.1 * 200.
  assert.ok(Math.abs(deckAt(parseGrade(gradeString(g, 50)), 50) - 70) < 1e-9);
});

test('a chain does not join a bridge with a tunnel, or layers of different sign', () => {
  const tunnel = way('T', [[100, 0], [200, 0]], [2, 9], 'tunnel', -1);
  const { grades, stats } = buildGradeChains([A, tunnel], ground);
  assert.equal(grades.get('A').L, 100);
  assert.equal(grades.get('T').L, 100);
  assert.equal(stats.chains, 2);
  assert.equal(stats.fallbacks, 0);
});

test('a branching chain falls back to each way between its own two ends', () => {
  const C = way('C', [[100, 0], [100, 80]], [2, 4]);
  const { grades, stats } = buildGradeChains([A, B, C], ground);
  assert.equal(stats.fallbacks, 1);
  assert.equal(stats.chains, 3);
  assert.deepEqual(grades.get('A'), { h0: 50, h1: 60, L: 100, s0: 0, dir: 1 });
  assert.deepEqual(grades.get('B'), { h0: 60, h1: 80, L: 200, s0: 0, dir: 1 });
  assert.equal(grades.get('C').L, 80);
});

test('without node ids, shared coordinates join the ways', () => {
  const noIds = (w) => ({ ...w, nodes: undefined });
  const { grades } = buildGradeChains([noIds(A), noIds(B)], ground);
  assert.equal(grades.get('B').L, 300);
});

test('parseGrade rejects malformed values', () => {
  assert.equal(parseGrade(undefined), null);
  assert.equal(parseGrade('1 2 3'), null);
  assert.equal(parseGrade('1 2 0 0 1'), null);
});
