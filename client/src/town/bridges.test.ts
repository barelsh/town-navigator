import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { Earthwork, TownFeature } from '@town-navigator/shared';
import { createHeightField, POSTS, type HeightField } from '../scene/heightField.ts';
import { buildTerrain } from '../scene/terrain.ts';
import { addBridgeConcrete, deckFloor, deckUnder, planPiers, underDeck } from './bridgeParts.ts';
import { fenceOverlap } from './collision.ts';
import { drawFences, planFences } from './fences.ts';
import { addRoads, createRoadKit, deckOf } from './roads.ts';
import { deckAt, gradeOf, isBridgeEnd, liftAt, liftOf } from './roadStyles.ts';
import { Batch } from './tunnels.ts';

const close = (a: number, b: number, eps = 0.02, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b}`);

/** A flat field at 20 m over tile 0,0, with a datum of 0. */
function flatField(height: (x: number, n: number) => number = () => 20): HeightField {
  const raw = new Int16Array(POSTS * POSTS);
  for (let j = 0; j < POSTS; j++) for (let i = 0; i < POSTS; i++) raw[j * POSTS + i] = Math.round(height((i - 1) * 10, (j - 1) * 10) * 100);
  const field = createHeightField(0, 500);
  field.setEnabled(true);
  field.add(0, 0, { step: 10, posts: POSTS, base: 0, cm: Buffer.from(raw.buffer).toString('base64') });
  return field;
}

const line = (id: string, coordinates: number[][], properties: Record<string, string>): TownFeature =>
  ({ type: 'Feature', id, properties, geometry: { type: 'LineString', coordinates } });

/** A 34 m bridge east-west at n = 203, from x = 200, lifted 2.9 m over a road cut 2.9 m at x = 217. */
const features = [
  line('bridge', [[200, 203], [234, 203]], { highway: 'tertiary', bridge: 'yes', '@grade': '20 20 34 0 1', '@lift': '0 2.9 34 2.9' }),
  line('west', [[100, 203], [200, 203]], { highway: 'tertiary' }),
  line('east', [[234, 203], [330, 203]], { highway: 'tertiary' }),
  line('under', [[217, 100], [217, 300]], { highway: 'residential' }),
];
const ramp = 2.9 / 0.06;
const works: Earthwork[] = [
  { id: 'fill:west', mode: 'fill', core: 5, reach: 11.6, path: [[200 - ramp, 203], [200, 203]], h: [20, 20], dz: [0, 2.9], fade: [true, false], ends: [[200, 203, -1, 0, 11.6]] },
  { id: 'fill:east', mode: 'fill', core: 5, reach: 11.6, path: [[234, 203], [234 + ramp, 203]], h: [20, 20], dz: [2.9, 0], fade: [false, true], ends: [[234, 203, 1, 0, 11.6]] },
  { id: 'cut:under', mode: 'cut', core: 4.25, reach: 10.85, path: [[217, 197 - ramp], [217, 197], [217, 209], [217, 209 + ramp]], h: [20, 20, 20, 20], dz: [0, 2.9, 2.9, 0] },
];
const scene = (list = works) => {
  const field = flatField();
  field.setEarthworks(0, 0, list);
  const parent = new THREE.Group();
  const roads = addRoads(parent, features, { roads: createRoadKit(), labels: {} as never, ground: field });
  return { field, parent, roads };
};
const trianglesOf = (mesh: THREE.Mesh): THREE.Vector3[][] => {
  const p = mesh.geometry.attributes.position, index = mesh.geometry.index;
  const v = (i: number) => new THREE.Vector3().fromBufferAttribute(p, index ? index.getX(i) : i);
  return Array.from({ length: (index?.count ?? p.count) / 3 }, (_, i) => [v(3 * i), v(3 * i + 1), v(3 * i + 2)]);
};

test('liftOf and liftAt: straight between the stamped points, null when malformed', () => {
  const lift = liftOf({ '@lift': '0 1 10 2 30 0' })!;
  close(liftAt(lift, 5), 1.5); close(liftAt(lift, 20), 1); close(liftAt(lift, 99), 0);
  for (const bad of [undefined, '', '0 1', '0 1 2', 'a b c d']) assert.equal(liftOf({ '@lift': bad } as never), null);
});

test('gradeOf and deckAt: straight between the ends and the joints with other bridges, where the bridge does not end', () => {
  const straight = gradeOf({ '@grade': '50 80 300 0 1' } as never)!;
  close(deckAt(straight, 150), 65);
  assert.deepEqual([isBridgeEnd(straight, 0), isBridgeEnd(straight, 150), isBridgeEnd(straight, 300)], [true, false, true]);
  // Joints 100 m along it and at its far end.
  const joined = gradeOf({ '@grade': '50 80 300 0 1 100 70 300 80' } as never)!;
  close(deckAt(joined, 50), 60); close(deckAt(joined, 100), 70); close(deckAt(joined, 200), 75); close(deckAt(joined, 999), 80);
  assert.deepEqual([isBridgeEnd(joined, 0), isBridgeEnd(joined, 300)], [true, false]);
  const second = gradeOf({ '@grade': '50 80 300 250 -1 100 70 300 80' } as never)!; // a tile's piece, against the chain
  close(deckAt(second, 50), 75); close(deckAt(second, 200), 60);
  assert.equal(gradeOf({ '@grade': '50 80 300 0 1 100' } as never), null);
});

test('heightAt: fills raise, cuts lower, slopes run out at 1:1.5, and each side of a bridge end reads its own ground', () => {
  const { field } = scene();
  close(field.heightAt(217, -203), 17.1);
  close(field.heightAt(217 + 4.2, -240), field.heightAt(217, -240), 0.03);
  close(field.heightAt(199, -203), 20 + 2.9 - 0.06);
  close(field.heightAt(190, -203 - 5 - 3), 20 + 2.9 - 0.6 - 2, 0.1);
  close(field.heightAt(190, -225), 20);
  close(field.heightAt(200, -203, { x: 199.9, z: -203 }), 22.9);
  close(field.heightAt(200, -203, { x: 200.1, z: -203 }), 20);
  close(field.groundAt(217, -203), 20);
  close(field.heightAt(200, -203), 22.9, 0.02, 'a road on the line is on the embankment');
});

test('heightAt: a cutting never undermines the road behind a short bridge', () => {
  const wide: Earthwork = { ...works[2], id: 'cut:wide', path: [[202, 100], [202, 300]], h: [20, 20], dz: [3.8, 3.8], core: 1.75, reach: 9.7 };
  const hold: Earthwork = { ...works[0], id: 'fill:hold', dz: [0, 0], path: [[180, 203], [200, 203]], reach: 7.25, ends: [[200, 203, -1, 0, 7.25]] };
  const { field } = scene([wide]);
  assert.ok(field.heightAt(199, -203) < 18, 'without the hold it does');
  const held = scene([wide, hold]).field;
  for (const n of [199.5, 203, 206.5]) close(held.heightAt(199, -n), 20, 0.02, 'the road');
  assert.ok(held.heightAt(199, -210) < 18, 'beside the road the slope goes on');
  close(held.heightAt(202, -203), 16.2);
  close(field.heightAt(186, -203), 20);
});

test('earthworks shared by two tiles count once, and go when the last tile that lists them does', () => {
  const field = flatField();
  field.setEarthworks(0, 0, works);
  field.setEarthworks(0, -1, works);
  assert.equal(field.coversIn(0, -500, 500, 0).length, 3);
  field.setEarthworks(0, 0, []);
  close(field.heightAt(217, -203), 17.1);
  field.remove(0, -1);
  close(field.heightAt(217, -203), 20);
  assert.equal(field.coversIn(0, -500, 500, 0).length, 0);
});

test('terrain: covers the tile once, faces up and lies on the field', () => {
  const { field } = scene();
  let area = 0;
  for (const [a, b, c] of trianglesOf(buildTerrain(field, 0, 0, 500, new THREE.MeshBasicMaterial())!)) {
    const up = ((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z)) / 2;
    assert.ok(up > -1e-3);
    area += up;
    if (up > 0.05) close((a.y + b.y + c.y) / 3, field.heightAt((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3));
  }
  close(area, 250000, 1);
});

test('deck: lifted, 0.8 m thick, level with the road behind it, and the approaches stop at its ends', () => {
  const { field, parent, roads } = scene();
  assert.equal(roads.decks.length, 1);
  assert.deepEqual(roads.decks[0].ends, [true, true]);
  const bridge = roads.segments.find(s => s.ya !== undefined)!;
  close(deckOf(bridge, 0.5) - field.heightAt(217, -203), 5.8);
  close(bridge.ya!, field.heightAt(200, -203));
  const sides = parent.children.find(o => o instanceof THREE.Mesh && trianglesOf(o).some(t => t.every(v => v.y > 21.9 && v.y < 22.5 && v.x > 199 && v.x < 235))) as THREE.Mesh;
  const under = trianglesOf(sides).filter(t => t.every(v => Math.abs(v.y - t[0].y) < 1e-4));
  assert.ok(under.length > 0);
  for (const [a, b, c] of under) assert.ok(new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).y < 0, 'the underside faces down');
  parent.traverse(o => {
    if (o instanceof THREE.Mesh) for (const t of trianglesOf(o)) assert.ok(!t.some(v => v.x < 199.9 && v.y > 22) || t.every(v => v.x < 200.01 && v.y > 19.9), 'no road hangs off the abutment');
  });
});

test('piers: at most 25 m apart, clear of the road below, only where there is room', () => {
  const { field, roads } = scene();
  const below = roads.segments.filter(s => s.ya === undefined);
  const [pier, ...more] = planPiers(roads.decks[0], below, field);
  assert.equal(more.length, 0);
  assert.ok(Math.abs(pier.x - 217) >= 3.25 + 1 + 1.5, `at ${pier.x}`);
  close(pier.top, 22.9 + roads.decks[0].surface - 0.8);
  close(pier.halfWidth, 4 * 0.6);
  const flat = { ...roads.decks[0], points: roads.decks[0].points.map(p => ({ ...p, y: 20.5 })) };
  assert.equal(planPiers(flat, [], flatField()).length, 0);
});

test('fences: parapets along the deck, guardrails on the embankment, gaps where a road joins', () => {
  const { field, roads } = scene();
  const fences = planFences(roads.segments, roads.decks, field);
  const parapets = fences.filter(f => f.kind === 'parapet'), rails = fences.filter(f => f.kind === 'guardrail');
  const length = (list: typeof fences) => list.reduce((sum, f) => sum + Math.hypot(f.bx - f.ax, f.bz - f.az), 0);
  close(length(parapets), 68, 0.1);
  for (const f of parapets) close(Math.abs(-f.az - 203), 3.85);
  assert.ok(rails.length > 0 && rails.every(f => (f.ax < 200.01 || f.ax > 233.9) && Math.abs(f.az + 203) < 4), 'none on the road below');
  const side = line('side', [[190, 203], [190, 260]], { highway: 'service' });
  const more = addRoads(new THREE.Group(), [...features, side], { roads: createRoadKit(), labels: {} as never, ground: field });
  const open = planFences(more.segments, more.decks, field).filter(f => f.kind === 'guardrail' && -f.az > 204 && f.az < 0);
  assert.ok(open.every(f => Math.max(f.ax, f.bx) < 188.1 || Math.min(f.ax, f.bx) > 191.9), 'the side road stays open');
  assert.equal(planFences(roads.segments.filter(s => s.ya === undefined), [], flatField()).length, 0, 'level ground has none');
});

test('fences: a bridge keeps a short parapet between two ramps, where a road on the ground would leave it out', () => {
  const deck = { points: [{ x: 0, z: 0, y: 10 }, { x: 60, z: 0, y: 10 }], halfWidth: 4.5, surface: 0, ends: [true, true] as [boolean, boolean] };
  const ramp = (x: number) => ({ ax: x, az: 0, bx: x, bz: 40, halfWidth: 2, name: undefined, drivable: true, oneway: 0 as const, ya: 10, yb: 10 });
  const fences = planFences([ramp(20), ramp(30)], [deck], { heightAt: () => 0 }).filter(f => f.az > 4 && f.bz > 4); // the ramps' side
  const covered = (x: number) => fences.some(f => Math.min(f.ax, f.bx) <= x && Math.max(f.ax, f.bx) >= x);
  assert.deepEqual([10, 20, 25, 30, 40].map(covered), [true, false, true, false, true]);
});

test('fenceOverlap: stops a car on the deck, not one on the road below', () => {
  const { field, roads } = scene();
  const fences = planFences(roads.segments, roads.decks, field), circles: [number, number][] = [[-1, 1], [1, 1]];
  assert.equal(fenceOverlap(fences, 217, -203, Math.PI / 2, circles, 23), 0);
  assert.ok(fenceOverlap(fences, 217, -206.5, Math.PI / 2, circles, 23) > 1);
  assert.equal(fenceOverlap(fences, 217, -206.5, Math.PI / 2, circles, 17.1), 0);
});

test('underDeck: caps the camera under the deck, more loosely outside it, and not for a car on the bridge or beside its end', () => {
  const { roads } = scene(), underside = 22.9 + roads.decks[0].surface - 0.8;
  close(underDeck(roads.decks, 217, -203, 17.1)!, underside);
  close(underDeck(roads.decks, 217, -203 - 4 - 10, 17.1)!, underside + 5);
  assert.equal(underDeck(roads.decks, 217, -203, 22.9), undefined);
  assert.equal(underDeck(roads.decks, 217, -240, 17.1), undefined);
  assert.equal(underDeck(roads.decks, 202, -210, 20), undefined);
});

test('concrete, steel and beams face out and hold no broken numbers', () => {
  const { field, roads } = scene();
  const concrete = new Batch(), steel = new Batch(), beam = new Batch();
  addBridgeConcrete(concrete, roads.decks, roads.segments, features, field, [0, -500, 500, 0]);
  const abutment = concrete.position.filter((_, i) => i % 3 === 0).filter(x => Math.abs(x - 200) < 0.01).length;
  assert.ok(abutment > 0, 'an abutment stands at the west end');
  drawFences(planFences(roads.segments, roads.decks, field), concrete, steel, beam);
  for (const batch of [concrete, steel, beam]) {
    assert.ok(batch.position.length > 0 && batch.position.length === batch.normal.length);
    assert.ok([...batch.position, ...batch.normal].every(Number.isFinite));
  }
});

test('deckFloor: smooth around a bend, and only on the deck', () => {
  const points = [{ x: 0, y: 10, z: 0 }, { x: 50, y: 15, z: 0 }, { x: 97, y: 20, z: -17 }];
  const deck = { points, halfWidth: 4, surface: 0.1, ends: [true, false] as [boolean, boolean] };
  let before = deckFloor(deck, 45, 2)!.y;
  for (let x = 45.1; x < 55; x += 0.1) {
    const y = deckFloor(deck, x, 2 - Math.max(0, x - 50) * 0.36)!.y;
    assert.ok(Math.abs(y - before) < 0.05, `a step of ${y - before} at ${x}`);
    before = y;
  }
  assert.equal(deckFloor(deck, 25, 4.1), undefined);
  assert.equal(deckFloor(deck, -0.1, 0), undefined);
  close(deckFloor(deck, 98, -17.3)!.y, 20);
});

test('approach: on a hillside it turns level across right behind the bridge, whether the ground is above or below it', () => {
  const field = flatField((_, n) => 20 + (n - 200) * 0.1);
  field.setEarthworks(0, 0, [{ ...works[0], h: [20.3, 20.3], dz: [0, 0], reach: 7.25, path: [[185, 203], [200, 203]], ends: [[200, 203, -1, 0, 7.25]] }]);
  for (const n of [199.2, 203, 206.8]) close(field.heightAt(199.9, -n), 20.3, 0.02);
  for (const n of [199.2, 206.8]) close(field.heightAt(187, -n), field.groundAt(187, -n), 0.02);
  close(field.heightAt(200, -206.8, { x: 200.1, z: -206.8 }), field.groundAt(200, -206.8));
});

test('deckUnder: at a fork the car stays on the ramp it follows, and stacked decks go by height', () => {
  const ramp = (end: { x: number; y: number; z: number }) => ({ points: [{ x: 0, y: 10, z: 0 }, end], halfWidth: 2.75, surface: 0.1, ends: [false, false] as [boolean, boolean] });
  const up = ramp({ x: 24, y: 14, z: 1 }), down = ramp({ x: 22, y: 8.4, z: 6 });
  for (const [deck, dz, dy] of [[up, 1 / 24, 4 / 24], [down, 6 / 22, -1.6 / 22]] as const) {
    let y = 10;
    for (let x = 0.1; x < 21; x += 0.1) {
      const next = deckUnder([down, up], x, x * dz, y)!;
      assert.ok(Math.abs(next - y) < 0.1, `a hop of ${next - y} at ${x}`);
      y = next;
    }
    close(y, 10 + 20.9 * dy, 0.1, deck === up ? 'up' : 'down');
  }
  const low = { ...up, points: [{ x: 0, y: 5, z: 0 }, { x: 24, y: 5, z: 0 }] };
  close(deckUnder([up, low], 1, 2, 5)!, 5);
});
