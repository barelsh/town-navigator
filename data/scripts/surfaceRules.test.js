const test = require('node:test');
const assert = require('node:assert/strict');
const { surfaceKindOf, isTreePoint, WATERWAY_TYPES } = require('./surfaceRules.js');

test('the most specific tag wins', () => {
  assert.equal(surfaceKindOf({ leisure: 'pitch', landuse: 'grass' }), 'pitch');
  assert.equal(surfaceKindOf({ leisure: 'park', amenity: 'parking' }), 'parking');
  assert.equal(surfaceKindOf({ natural: 'water', landuse: 'forest' }), 'water');
  assert.equal(surfaceKindOf({ leisure: 'swimming_pool', natural: 'water' }), 'pool');
});

test('kinds by tag', () => {
  assert.equal(surfaceKindOf({ leisure: 'park' }), 'grass');
  assert.equal(surfaceKindOf({ natural: 'wood' }), 'forest');
  assert.equal(surfaceKindOf({ water: 'pond' }), 'water');
  assert.equal(surfaceKindOf({ landuse: 'retail' }), 'paved');
});

test('areas that are not drawn have no kind', () => {
  assert.equal(surfaceKindOf({ landuse: 'residential' }), undefined);
  assert.equal(surfaceKindOf({ landuse: 'military' }), undefined);
  assert.equal(surfaceKindOf({ leisure: 'nature_reserve' }), undefined);
  assert.equal(surfaceKindOf({}), undefined);
  assert.equal(surfaceKindOf(undefined), undefined);
});

test('trees and waterways', () => {
  assert.ok(isTreePoint({ geometry: { type: 'Point' }, properties: { natural: 'tree' } }));
  assert.ok(!isTreePoint({ geometry: { type: 'Polygon' }, properties: { natural: 'tree' } }));
  assert.ok(WATERWAY_TYPES.has('stream') && !WATERWAY_TYPES.has('dam'));
});
