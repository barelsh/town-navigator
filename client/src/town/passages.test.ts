import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { carveFootprint, passageCeiling, passageFrom, passageOf } from './passages.ts';
import { buildingHeight } from './buildingStyles.ts';
import { buildingInfo } from './buildingInfo.ts';
import { houseFloors } from './houseModel.ts';
import { gradeKindOf } from './roadStyles.ts';

type P = [number, number];

// way/750071544 and the service way through it, and way/516638283 with its footway.
const ROAD_RING: P[] = [[1920.65, -1600.38], [1910.78, -1607.15], [1914.05, -1611.92], [1903.73, -1619], [1915.56, -1636.26], [1925.69, -1629.32], [1928.92, -1634.01], [1938.98, -1627.11]];
const ROAD_LINE: P[] = [[1916.35, -1599.56], [1930.31, -1617.57], [1935.57, -1633.97]];
const PATH_RING: P[] = [[-2160.83, 786.75], [-2151.14, 786.92], [-2138.88, 787.13], [-2139.11, 800.25], [-2151.56, 800.04], [-2198.93, 799.24], [-2198.71, 786.12], [-2176.55, 786.48], [-2176.42, 778.5], [-2160.7, 778.76]];
const PATH_LINE: P[] = [[-2151.56, 800.04], [-2151.14, 786.92]];

const area = (ring: P[]) => Math.abs(ring.reduce((sum, [x, y], i) => {
  const [u, v] = ring[(i + 1) % ring.length];
  return sum + x * v - u * y;
}, 0)) / 2;
const close = (actual: number, expected: number, within = 0.1) =>
  assert.ok(Math.abs(actual - expected) <= within, `${actual} is not ${expected}`);

test('carveFootprint: both buildings, with the ring and the way in either direction', () => {
  for (const [ring, line, half, pieces] of [
    [ROAD_RING, ROAD_LINE, 2.5, [21.7, 476.2]],
    [PATH_RING, PATH_LINE, 1.5, [142.5, 729.3]],
  ] as const) {
    for (const r of [[...ring], [...ring].reverse()]) {
      for (const l of [[...line], [...line].reverse()]) {
        const carved = carveFootprint(r, l, half);
        assert.ok(carved);
        const areas = carved.pieces.map(area).sort((a, b) => a - b);
        close(areas[0], pieces[0]);
        close(areas[1], pieces[1]);
      }
    }
  }
});

test('carveFootprint: null for a way that ends inside', () => {
  assert.equal(carveFootprint(ROAD_RING, [[1916.35, -1599.56], [1925, -1612]], 2.5), null);
});

const TAG = `2.5 4 ${ROAD_LINE.flat().join(' ')}`;
const building = {
  type: 'Feature' as const, id: 'way/750071544', properties: { building: 'yes', '@passage': TAG },
  geometry: { type: 'Polygon' as const, coordinates: [[...ROAD_RING, ROAD_RING[0]]] },
};

test('passageOf reads the building tag, not the way tag', () => {
  assert.deepEqual(passageOf({ '@passage': TAG }), { half: 2.5, clear: 4, line: ROAD_LINE });
  assert.equal(passageOf({ '@passage': 'way/750071544' }), null);
  assert.equal(passageOf({}), null);
});

test('a building with a passage is a taller plain block, and says why', () => {
  assert.equal(buildingHeight(building.properties), 7);
  assert.equal(buildingHeight({ '@passage': `1.5 2.5 ${PATH_LINE.flat().join(' ')}` }), 3);
  assert.equal(houseFloors(building), null);
  const info = buildingInfo(building);
  assert.equal(info.heightSource, 'assumed, with room for the passage');
  assert.deepEqual(info.tags, [['building', 'yes']]);
});

test('a passage way is not a tunnel', () => {
  assert.equal(gradeKindOf({ tunnel: 'yes', '@passage': 'way/750071544' }), null);
  assert.equal(gradeKindOf({ tunnel: 'yes' }), 'tunnel');
});

test('passageCeiling: never above the ceiling edge of a slanted opening', () => {
  const spec = passageOf(building.properties)!;
  const passage = passageFrom(carveFootprint(ROAD_RING, spec.line, spec.half)!, spec, () => 10, new THREE.Color());
  assert.ok(passage.lips[0] + passage.lips[1] > 0.1);
  for (const corner of passage.mouths.flat()) {
    const ceiling = passageCeiling([passage], corner.x, corner.z, 10);
    if (ceiling !== undefined) close(ceiling, 14, 1e-6);
  }
});

test('passageCeiling: inside, rising in front of the openings, and not beside the building', () => {
  const spec = passageOf(building.properties)!;
  const passage = passageFrom(carveFootprint(ROAD_RING, spec.line, spec.half)!, spec, () => 10, new THREE.Color());
  close(passage.underside, 14.01, 1e-9);
  const [first, second] = passage.stations;
  close(passageCeiling([passage], second.x, second.z, 10)!, 14, 1e-9);
  // 10 m out of the first opening, straight on.
  const length = Math.hypot(second.x - first.x, second.z - first.z);
  const ux = (first.x - second.x) / length, uz = (first.z - second.z) / length;
  close(passageCeiling([passage], first.x + ux * 10, first.z + uz * 10, 10)!, 19 - passage.lips[0] / 2, 1e-6);
  assert.equal(passageCeiling([passage], first.x + ux * 22, first.z + uz * 22, 10), undefined);
  assert.equal(passageCeiling([passage], second.x + second.nx * 4, second.z + second.nz * 4, 10), undefined);
  assert.equal(passageCeiling([passage], second.x, second.z, 16), undefined);
});
