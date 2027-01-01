const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGradeChains, gradeAt, gradeString, gradeKind, parseGrade } = require('./grade.js');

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
  assert.deepEqual(stats, { chains: 1, bridges: 2, tunnels: 0, networks: 0, fallbacks: 0 });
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

test('a branching tunnel falls back to each way between its own two ends', () => {
  const tunnel = (id, coords, nodes) => way(id, coords, nodes, 'tunnel', -1);
  const { grades, stats } = buildGradeChains([tunnel('A', A.coords, A.nodes), tunnel('B', B.coords, B.nodes), tunnel('C', [[100, 0], [100, 80]], [2, 4])], ground);
  assert.equal(stats.fallbacks, 1);
  assert.equal(stats.chains, 3);
  assert.deepEqual(grades.get('A'), { h0: 50, h1: 60, L: 100, s0: 0, dir: 1 });
  assert.deepEqual(grades.get('B'), { h0: 60, h1: 80, L: 200, s0: 0, dir: 1 });
  assert.equal(grades.get('C').L, 80);
});

// An interchange over a valley 20 m deep: a main bridge in two pieces, a ramp that joins it where they meet, and one that
// joins it along the way. All four joints stand over the valley.
const valley = (x, y) => (x > 10 && x < 290 && y > -90 && y < 90 ? 30 : 50);
const road = (id, highway, coords, nodes) => ({ ...way(id, coords, nodes), highway, half: highway === 'trunk_link' ? 2.75 : 4.5 });
const interchange = [
  road('main1', 'secondary', [[0, 0], [100, 0], [150, 0]], [1, 5, 2]),
  road('main2', 'secondary', [[150, 0], [300, 0]], [2, 3]),
  road('ramp1', 'trunk_link', [[140, -100], [150, 0]], [6, 2]),
  road('ramp2', 'trunk_link', [[100, 0], [100, 100]], [5, 7]),
];

test('bridges that join over a valley meet at one height, on the main road\'s line and not on the valley\'s floor', () => {
  const { grades, stats } = buildGradeChains(interchange, valley);
  assert.deepEqual([stats.networks, stats.fallbacks, stats.chains], [1, 0, 4]);
  const at = (id, s) => gradeAt(grades.get(id), s);
  // Every end on the ground is at 50, so everything in between is too.
  for (const [id, s] of [['main1', 0], ['main1', 75], ['main1', 150], ['main2', 0], ['main2', 150], ['ramp1', 0], ['ramp1', 60], ['ramp2', 0], ['ramp2', 100]]) {
    assert.ok(Math.abs(at(id, s) - 50) < 1e-6, `${id} at ${s}: ${at(id, s)}`);
  }
  // The ramps start 6 m lower: they climb to the main road, which hardly gives.
  const low = buildGradeChains(interchange, (x, y) => (Math.abs(y) === 100 ? 44 : valley(x, y))).grades;
  const deck = (id, s) => gradeAt(low.get(id), s);
  assert.ok(Math.abs(deck('main1', 150) - deck('main2', 0)) < 1e-9 && Math.abs(deck('main1', 150) - deck('ramp1', low.get('ramp1').L)) < 1e-9, 'one height at the joint');
  assert.ok(Math.abs(deck('main1', 100) - deck('ramp2', 0)) < 1e-9, 'and where a ramp joins along the way');
  assert.ok(deck('main1', 150) > 49.8 && deck('main1', 100) > 49.8, `the main road keeps its line: ${deck('main1', 150)}`);
  assert.equal(deck('ramp1', 0), 44);
});

test('where a ramp runs into a bridge at a sharp angle, their decks are level as soon as they overlap', () => {
  const main = road('main', 'secondary', [[0, 0], [150, 0], [300, 0]], [1, 2, 3]);
  const ramp = road('ramp', 'trunk_link', [[50, 40], [120, 4], [150, 0]], [4, 9, 2]);
  const { grades } = buildGradeChains([main, ramp], (x, y) => (x === 0 ? 50 : x === 300 ? 80 : y === 40 ? 45 : 30));
  const r = grades.get('ramp'), m = grades.get('main');
  for (let back = 0; back <= 30; back += 5) { // the ramp's last 30 m lie within 7.25 m of the main road's middle
    const x = 150 - back * 0.9912;
    assert.ok(Math.abs(gradeAt(r, r.L - back) - gradeAt(m, x)) < 0.02, `${back} m before the joint: ${gradeAt(r, r.L - back)} beside ${gradeAt(m, x)}`);
  }
  assert.equal(m.joints.length, r.joints.length);
});

test('a grade with joints survives being written to a tile', () => {
  const { grades } = buildGradeChains(interchange, valley);
  const text = gradeString(grades.get('main1'), 40);
  assert.equal(text, '50 50 150 40 1 100 50 150 50');
  assert.deepEqual(parseGrade(text).joints, [[100, 50], [150, 50]]);
  assert.equal(parseGrade(`${text} 7`), null);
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
