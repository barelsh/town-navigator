import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { TileHeights, TownFeature } from '@town-navigator/shared';
import { createHeightField, POSTS, RING, STEP } from '../scene/heightField.ts';
import { buildTerrain } from '../scene/terrain.ts';
import { drapeTriangles } from './drape.ts';
import { addRoads, createRoadKit, deckOf } from './roads.ts';
import { gradeOf } from './roadStyles.ts';
import {
  addTunnels, archHeight, archProfile, arcRadius, ceilingOf, coverAt, coverOf, createTunnelKit, floorOf, planBores, portalsOf, project, SLAB, tunnelDeck,
} from './tunnels.ts';

const close = (actual: number, expected: number, within = 0.006) =>
  assert.ok(Math.abs(actual - expected) <= within, `${actual} is not ${expected}`);
const grade = (value: string) => gradeOf({ '@grade': value })!;
const ROAD = 5.5 + SLAB;
const EAST = '113.58 119.3 69.97 0 1', WEST = '117.19 113.58 47.1 0 1', SHABAZI = '113.05 108.8 35.52 0 1';

/** The tunnels of tile -2_-2, moved by (1000, 1000) into tile 0_0. */
const REAL: { id: string; highway: string; grade: string; coords: number[][] }[] = [
  { id: 'way/750178916', highway: 'path', grade: '122.23 110.38 48.4 0 1', coords: [[-568.23,-893.76],[-574.55,-887.86],[-582.28,-881.15],[-590.18,-874.74],[-598.26,-868.61],[-605.75,-863.27]] },
  { id: 'way/750178921', highway: 'secondary', grade: '117.19 113.58 47.1 0 1', coords: [[-572.68,-898.01],[-593.28,-880.36],[-610.12,-869.63]] },
  { id: 'way/750178925', highway: 'tertiary', grade: '113.05 108.8 35.52 0 1', coords: [[-560.59,-847.73],[-567.41,-846.21],[-574.49,-844.47],[-581.42,-842.7],[-588.15,-840.89],[-595,-838.96]] },
  { id: 'way/750178926', highway: 'secondary', grade: '113.58 119.3 69.97 0 1', coords: [[-633.18,-880.62],[-632.08,-881.03],[-607.22,-894.46],[-583.04,-912.11],[-575.62,-919.69]] },
  { id: 'way/750178927', highway: 'path', grade: '110.8 123.07 68.12 0 1', coords: [[-636.19,-886.58],[-614.35,-897.67],[-598.17,-908.46],[-581.52,-923.28],[-580.19,-924.62]] },
];
const tunnels = (list = REAL): TownFeature[] => list.map(({ id, highway, grade: g, coords }) => ({
  type: 'Feature', id, properties: { highway, tunnel: 'yes', layer: '-1', '@grade': g },
  geometry: { type: 'LineString', coordinates: coords.map(([x, y]) => [x + 1000, y + 1000]) },
}));

function fieldOf(f: (x: number, north: number) => number) {
  const raw = new Int16Array(POSTS * POSTS);
  for (let j = 0; j < POSTS; j++) for (let i = 0; i < POSTS; i++) raw[j * POSTS + i] = Math.round(f((i - RING) * STEP, (j - RING) * STEP) * 100);
  const heights: TileHeights = { step: STEP, posts: POSTS, base: 0, cm: Buffer.from(raw.buffer).toString('base64') };
  const field = createHeightField(0, 500);
  field.add(0, 0, heights);
  field.setEnabled(true);
  return field;
}
/** One level secondary road tunnel from (200, 203) to (260, 203) north, on flat ground at 100 m. */
const straight = (extra: Record<string, string> = {}): TownFeature => ({
  type: 'Feature', id: 'way/1', properties: { highway: 'secondary', tunnel: 'yes', '@grade': '100 100 60 0 1', ...extra },
  geometry: { type: 'LineString', coordinates: [[200, 203], [260, 203]] },
});
function straightSetup(features = [straight()]) {
  const field = fieldOf(() => 100), plan = planBores(features, field);
  field.setCovers(0, 0, plan.bores.map(coverOf));
  return { field, plan, bore: plan.bores[0] };
}

test('tunnelDeck: the portals cap the dip, and it never rises over the straight grade', () => {
  close(tunnelDeck(grade(EAST), 34.4, 121.39, ROAD), 115.74);
  const west = tunnelDeck(grade(WEST), 24.7, 117.02, ROAD);
  close(west, 114.72, 0.011);
  close(west + ROAD, 121.02, 0.011);
  close(tunnelDeck(grade(SHABAZI), 19, 111.31, ROAD), 110.78);
});

test('tunnelDeck meets the ground at both portals', () => {
  for (const value of [EAST, WEST, SHABAZI, '109.13 120.24 69.97 0 1', '124.45 110.59 47.1 0 1', '63.51 63.37 50.19 0 1', '128.5 127.84 24.43 0 1']) {
    const g = grade(value);
    for (const cover of [ROAD, 3 + SLAB]) {
      close(tunnelDeck(g, 0, g.h0, cover), g.h0, 1e-9);
      close(tunnelDeck(g, g.L, g.h1, cover), g.h1, 1e-9);
    }
  }
});

test('archHeight and archProfile of a 9 m road bore', () => {
  const bore = { inner: 7, spring: 3, crown: 5.5, radius: arcRadius(7, 3, 5.5) };
  close(bore.radius, 11.05);
  close(archHeight(bore, 0), 5.5);
  close(archHeight(bore, 4.5), 4.54);
  close(archHeight(bore, -4.5), 4.54);
  close(archHeight(bore, 7), 3);
  close(archHeight(bore, -7), 3);
  const profile = archProfile(bore);
  assert.equal(profile.length, 19);
  assert.equal(profile[0][1], -0.2);
  assert.equal(profile[18][1], -0.2);
  close(Math.max(...profile.map(p => p[1])), 5.5, 1e-9);
  profile.forEach(([u, v], i) => {
    close(u, -profile[18 - i][0], 1e-9);
    close(v, profile[18 - i][1], 1e-9);
  });
});

test('planBores: three road bores on tile -2_-2, and the paths beside them are hidden', () => {
  const plan = planBores(tunnels(), fieldOf(() => 115));
  assert.deepEqual(plan.bores.map(b => b.id).sort(), ['way/750178921', 'way/750178925', 'way/750178926']);
  assert.deepEqual([...plan.hidden].map(f => f.id).sort(), ['way/750178916', 'way/750178927']);
  for (const b of plan.bores) assert.deepEqual(b.portals, { start: true, end: true });
  const field = fieldOf(() => 115);
  field.setEnabled(false);
  assert.equal(planBores(tunnels(), field).bores.length, 0, 'none with Heights off');
});

test('planBores: a portal only at a chain end, against or along the chain; no grade, no bore', () => {
  const field = fieldOf(() => 100);
  const [cut] = planBores([straight({ '@grade': '100 100 90 0 1' })], field).bores;
  assert.deepEqual(cut.portals, { start: true, end: false });
  const [back] = planBores([straight({ '@grade': '100 100 90 90 -1' })], field).bores;
  assert.deepEqual(back.portals, { start: false, end: true });
  assert.ok(back.points[0].s < back.points[1].s && back.points[0].x === 260, 'points run with the chain');
  assert.equal(planBores([straight({ '@grade': 'x' })], field).bores.length, 0);
});

test('the cover: roof over the box, a 1 : 1.5 skirt, nothing outside a portal', () => {
  const { bore, field } = straightSetup();
  const cover = coverOf(bore), roof = (x: number) => project(bore, x, -203).deck + 5.5 + SLAB;
  assert.equal(cover.at(199, -203), -Infinity, '1 m outside the start portal');
  close(cover.at(201, -203), roof(201), 1e-9);
  assert.equal(cover.at(261, -203), -Infinity);
  close(coverAt(bore, 100, bore.outer + 3), 100 + 6.3 - 2, 1e-9);
  assert.equal(coverAt(bore, 100, bore.outer + 9.01), -Infinity);
  // On the portal line the hint picks the side; without one it is the open side.
  assert.equal(cover.at(200, -203, { x: 199, z: -203 }), -Infinity);
  close(cover.at(200, -203, { x: 201, z: -203 }), 106.3, 1e-9);
  assert.equal(field.heightAt(200, -203), 100);
  assert.equal(field.groundAt(230, -203), 100);
  close(field.heightAt(230, -203), roof(230), 1e-6);
  field.remove(0, 0);
  assert.equal(field.coversIn(0, -500, 500, 0).length, 0, 'the covers go with the tile');
});

/** Triangles of an indexed or plain mesh. */
function trianglesOf(mesh: THREE.Mesh): THREE.Vector3[][] {
  const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.getIndex();
  const at = (i: number) => new THREE.Vector3().fromBufferAttribute(p, index ? index.getX(i) : i);
  return Array.from({ length: (index ? index.count : p.count) / 3 }, (_, t) => [at(t * 3), at(t * 3 + 1), at(t * 3 + 2)]);
}

test('terrain: covers the whole tile once, faces up, and leaves the bore empty', () => {
  const { bore, field } = straightSetup();
  const mesh = buildTerrain(field, 0, 0, 500, new THREE.MeshBasicMaterial())!;
  let area = 0;
  for (const t of trianglesOf(mesh)) {
    const [a, b, c] = t, up = ((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z)) / 2;
    assert.ok(up > -1e-4, 'faces up');
    area += up;
    // Sample the triangle: inside the walls, all of it is above the arch.
    for (const [u, v] of [[1 / 3, 1 / 3], [0.8, 0.1], [0.1, 0.8], [0.1, 0.1]]) {
      const x = a.x + (b.x - a.x) * u + (c.x - a.x) * v, y = a.y + (b.y - a.y) * u + (c.y - a.y) * v, z = a.z + (b.z - a.z) * u + (c.z - a.z) * v;
      if (x < 200.01 || x > 259.99) continue;
      const p = project(bore, x, z);
      if (p.r < bore.inner) assert.ok(y > p.deck + archHeight(bore, p.u) + 0.2, `ground in the bore at ${x},${z}`);
    }
  }
  close(area, 250000, 0.5);
});

test('a park across the portal lies on the mesh and has no sheet hanging over the mouth', () => {
  const { field } = straightSetup();
  const { position } = drapeTriangles([180, 0, -190, 230, 0, -190, 230, 0, -220, 180, 0, -190, 230, 0, -220, 180, 0, -220], field);
  let area = 0;
  for (let k = 0; k < position.length; k += 9) {
    const xs = [position[k], position[k + 3], position[k + 6]];
    const zs = [position[k + 2], position[k + 5], position[k + 8]];
    area += Math.abs((xs[1] - xs[0]) * (zs[2] - zs[0]) - (xs[2] - xs[0]) * (zs[1] - zs[0])) / 2;
    assert.ok(Math.max(...xs) <= 200 + 1e-6 || Math.min(...xs) >= 200 - 1e-6, 'crosses the portal');
    if (Math.max(...xs) <= 200) for (const y of [position[k + 1], position[k + 4], position[k + 7]]) assert.ok(Math.abs(y - 100) < 1e-6);
  }
  close(area, 1500, 1);
});

test('the approach road stops at the portal, and the tunnel road takes the dipped deck', () => {
  const approach: TownFeature = { type: 'Feature', id: 'way/2', properties: { highway: 'secondary' }, geometry: { type: 'LineString', coordinates: [[150, 200], [200, 203]] } };
  const features = [straight(), approach], { field, plan, bore } = straightSetup(features);
  const parent = new THREE.Group();
  const { segments } = addRoads(parent, features, { roads: createRoadKit(), labels: {} as never, ground: field }, plan);
  parent.traverse(o => {
    if (o instanceof THREE.Mesh) for (const v of trianglesOf(o).flat()) assert.ok(v.y < 100.5, `road on the roof at ${v.x},${v.z}: ${v.y}`);
  });
  const tunnel = segments.find(s => s.ys)!;
  close(tunnel.ya!, 100);
  close(tunnel.yb!, 100);
  for (const t of [0.1, 0.5, 0.77]) close(deckOf(tunnel, t), project(bore, 200 + 60 * t, -203).deck, 0.02);
  close(deckOf(tunnel, 0.5), 97, 0.02);
  assert.equal(tunnel.inBore, true);
  close(floorOf(bore, 230, -203 + 6.9)!, 97, 0.02);
  assert.equal(floorOf(bore, 230, -203 + 7.1), undefined, 'the floor ends at the wall');
  assert.equal(floorOf(bore, 199.9, -203), undefined, 'and at the portal');
});

test('addTunnels: arches face down, the mouth is open, the budget holds, and dispose empties the parent', () => {
  const { field, plan, bore } = straightSetup();
  const parent = new THREE.Group(), tunnel = addTunnels(parent, plan.bores, createTunnelKit(), field);
  assert.equal(parent.children.length, 3);
  parent.updateMatrixWorld(true);
  const ray = (from: [number, number, number], to: [number, number, number]) =>
    new THREE.Raycaster(new THREE.Vector3(...from), new THREE.Vector3(...to).normalize()).intersectObjects(tunnel.occluders, false);
  assert.equal(ray([190, 101.5, -203], [1, -0.02, 0]).filter(h => h.point.x < 201).length, 0, 'the mouth is open');
  assert.ok(ray([190, 104, -210.2], [1, 0, 0])[0].point.x < 200.1, 'the headwall stands beside it');
  close(ray([230, 98, -203], [0, 1, 0])[0].point.y, project(bore, 230, -203).deck + 5.5, 0.05);
  close(Math.abs(ray([230, 98, -203], [0, 0, 1])[0].point.z + 203), 7, 0.01);
  let triangles = 0;
  parent.traverse(o => { if (o instanceof THREE.Mesh) triangles += trianglesOf(o).length; });
  assert.ok(triangles < 1800, `${triangles} triangles`);
  tunnel.dispose();
  assert.equal(parent.children.length, 0);
});

test('ceilingOf: the arch over the camera inside and up to 20 m outside, only for a car in the bore', () => {
  const { bore } = straightSetup();
  close(ceilingOf([bore], 200, -203, 100)!, 105.5);
  close(ceilingOf([bore], 230, -203 + 2.25, 97)!, 97 + archHeight(bore, 2.25), 0.03);
  close(ceilingOf([bore], 190, -203, 100)!, 110.5); // rises 0.5 m per meter in front of the portal
  assert.equal(ceilingOf([bore], 179, -203, 100), undefined);
  assert.equal(ceilingOf([bore], 230, -211, 97), undefined, 'beside the bore');
  assert.equal(ceilingOf([bore], 230, -203, 103.4), undefined, 'on the road over it');
  close(ceilingOf([bore], 230, -203, 91)!, 102.5, 0.03); // the car has dropped away in front of the portal
  assert.equal(portalsOf(bore).length, 2);
});

/** A hill whose foot reaches past the portals, sloping across the road too, with two one-way tunnels 16 m apart whose portals are 14 m out of line. */
function twins() {
  const hill = (x: number, n: number) => 100 + 0.05 * (n - 200) + 25 * Math.max(0, 1 - ((x - 235) / 45) ** 2);
  const field = fieldOf(hill);
  const line = (id: string, coords: number[][], extra = {}): TownFeature => ({
    type: 'Feature', id, properties: { highway: 'secondary', ...extra }, geometry: { type: 'LineString', coordinates: coords },
  });
  const pair = (id: number, n: number, x0: number, x1: number) => {
    const h = (x: number) => field.groundAt(x, -n);
    return [
      line(`way/${id}`, [[x0, n], [x1, n]], { tunnel: 'yes', '@grade': `${h(x0)} ${h(x1)} ${x1 - x0} 0 1` }),
      line(`way/${id + 1}`, [[x0 - 60, n], [x0, n]]),
      line(`way/${id + 2}`, [[x1, n], [x1 + 60, n]]),
    ];
  };
  const features = [...pair(10, 200, 195, 275), ...pair(20, 216, 209, 261)];
  const plan = planBores(features, field);
  field.setCovers(0, 0, plan.bores.map(coverOf));
  return { field, features, plan };
}

test('ramps: one even grade through both ramps and the tunnel, level across at the portal', () => {
  const { field, plan } = twins();
  for (const b of plan.bores) {
    assert.equal(b.ramps.length, 2);
    const n = -b.points[0].z, x0 = b.points[0].x, x1 = b.points[b.points.length - 1].x;
    const slope = (b.grade.h1 - b.grade.h0) / b.grade.L;
    const floor = (x: number, off = 0) => (x < x0 || x > x1 ? field.heightAt(x, -(n + off)) : project(b, x, -n).deck);
    for (let x = x0 - 24; x < x1 + 24; x++) close(floor(x + 1) - floor(x), slope, x > x0 - 10 && x < x1 + 9 ? 0.005 : 0.05); // the outer 15 m settle into the ground
    for (const x of [x0 - 0.2, x1 + 0.2]) for (const off of [-7, -4, 4, 7]) close(floor(x, off), floor(x), 0.01);
  }
});

test('ramps: the earth of the tunnel beside it stays off the road', () => {
  const { field, features, plan } = twins();
  const parent = new THREE.Group();
  addRoads(parent, features, { roads: createRoadKit(), labels: {} as never, ground: field }, plan);
  const [south] = plan.bores.filter(b => b.id === 'way/10'), [north] = plan.bores.filter(b => b.id === 'way/20');
  assert.ok(coverOf(south).at(202, -211.5) > field.heightAt(202, -211.5) + 1, 'the neighbour would bury the road edge');
  parent.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    for (const v of trianglesOf(o).flat()) {
      if (v.x < 186 || v.x > 208.9 || v.z > -211.4) continue; // the north road along the south bore
      assert.ok(Math.abs(v.y - field.heightAt(v.x, -216)) < 0.8, `the road leaves its ramp at ${v.x},${v.z}: ${v.y}`);
    }
  });
  assert.ok(north.ramps[0].every(s => Math.abs(s.left.z - s.right.z) > 10));
});

test('ramps: the terrain still covers the tile once and lies on the field', () => {
  const { field } = twins();
  let area = 0;
  for (const [a, b, c] of trianglesOf(buildTerrain(field, 0, 0, 500, new THREE.MeshBasicMaterial())!)) {
    const up = ((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z)) / 2;
    assert.ok(up > -1e-3);
    area += up;
    const x = (a.x + b.x + c.x) / 3, z = (a.z + b.z + c.z) / 3;
    if (up > 0.05) close((a.y + b.y + c.y) / 3, field.heightAt(x, z), 0.02);
  }
  close(area, 250000, 1);
});
