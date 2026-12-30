const test = require('node:test');
const assert = require('node:assert/strict');
const { findPassages, stampPassages } = require('./passages.js');
const { gradeKind } = require('./grade.js');

const square = (id, x0 = 0, holes = []) => ({
  type: 'Feature', id, properties: { building: 'yes' },
  geometry: { type: 'Polygon', coordinates: [[[x0, 0], [x0 + 20, 0], [x0 + 20, 20], [x0, 20], [x0, 0]], ...holes] },
});
const way = (id, coords, properties = { highway: 'service', tunnel: 'yes' }) =>
  ({ type: 'Feature', id, properties, geometry: { type: 'LineString', coordinates: coords } });
const through = () => way('w', [[10, -3], [10, 23]]);

test('a tunnel mostly under one building is a passage, stamped on both', () => {
  const features = [square('b'), through()];
  const { passages, skipped } = stampPassages(features);
  assert.deepEqual([...passages], [['w', 'b']]);
  assert.deepEqual(skipped, []);
  assert.equal(features[1].properties['@passage'], 'b');
  assert.equal(features[0].properties['@passage'], '2.5 4 10 -3 10 23');
  assert.equal(gradeKind(features[1].properties), null);
});

test('a path gets a narrower, lower opening', () => {
  const features = [square('b'), way('w', [[10, 0], [10, 20]], { highway: 'footway', tunnel: 'yes' })];
  stampPassages(features);
  assert.equal(features[0].properties['@passage'], '1.5 2.5 10 0 10 20');
});

test('a tunnel with less than 60% under a building stays a tunnel', () => {
  const features = [square('b'), way('w', [[10, -30], [10, 23]])];
  assert.equal(findPassages(features).size, 0);
  assert.equal(findPassages([square('b'), way('w', [[10, -3], [10, 23]], { highway: 'service' })]).size, 0);
});

test('a courtyard, or a way that ends inside, is not cut and is reported', () => {
  const hole = [[5, 5], [15, 5], [15, 15], [5, 15], [5, 5]];
  for (const features of [[square('b', 0, [hole]), through()], [square('b'), way('w', [[10, -3], [10, 15]])]]) {
    const skipped = [];
    assert.equal(findPassages(features, skipped).size, 0);
    assert.deepEqual(skipped, ['w']);
  }
});
