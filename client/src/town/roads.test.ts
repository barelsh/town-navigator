import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { TileHeights, TownFeature } from '@town-navigator/shared';
import { createHeightField, POSTS, RING, STEP } from '../scene/heightField.ts';
import { addRoads, createRoadKit, ROAD_LINE_Y } from './roads.ts';
import { roadRank } from './roadStyles.ts';

const ASPHALT = 0x3b3f46;
const SIZE = 500;

/** A field whose tile 0_0 has height f(x, north) at every post, encoded the way TN-48 writes tiles. */
function fieldOf(f: (x: number, north: number) => number) {
  const raw = new Int16Array(POSTS * POSTS);
  for (let j = 0; j < POSTS; j++) for (let i = 0; i < POSTS; i++) raw[j * POSTS + i] = Math.round(f((i - RING) * STEP, (j - RING) * STEP) * 100);
  const heights: TileHeights = { step: STEP, posts: POSTS, base: 0, cm: Buffer.from(raw.buffer).toString('base64') };
  const field = createHeightField(0, SIZE);
  field.add(0, 0, heights);
  field.setEnabled(true);
  return field;
}

const road = (coords: number[][], extra: Record<string, string> = {}): TownFeature => ({
  type: 'Feature', properties: { highway: 'secondary', ...extra }, geometry: { type: 'LineString', coordinates: coords },
});
const surfaceY = (layer: number) => 0.05 + roadRank({ layer, color: ASPHALT }) * 0.004;

function build(features: TownFeature[], field?: ReturnType<typeof fieldOf>) {
  const parent = new THREE.Group();
  const kit = { roads: createRoadKit(), labels: {} as never, ground: field };
  const network = addRoads(parent, features, kit);
  const meshes = parent.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh);
  return { network, meshes, kit };
}
const verticesOf = (mesh: THREE.Mesh) => {
  const p = mesh.geometry.getAttribute('position');
  return Array.from({ length: p.count }, (_, i) => ({ x: p.getX(i), y: p.getY(i), z: p.getZ(i) }));
};

// A slope, so a flat road would be buried or float.
const slope = fieldOf((x, n) => 40 + 0.2 * x + 0.1 * n);
// A valley under the middle of the way from x = 100 to 300: 60 m at the ends, 30 m at x = 200.
const valley = fieldOf(x => 60 - 0.003 * Math.max(0, 100 - Math.abs(x - 200)) ** 2);

test('without Heights a road is flat, lifted by its mesh position as before', () => {
  const flat = fieldOf(() => 0);
  flat.setEnabled(false);
  const { meshes } = build([road([[100, 100], [160, 100]])], flat);
  const surface = meshes.find(m => m.material instanceof THREE.MeshLambertMaterial)!;
  assert.ok(Math.abs(surface.position.y - surfaceY(6)) < 1e-9);
  assert.ok(verticesOf(surface).every(v => v.y === 0));
});

test('with Heights on every road vertex lies on the ground plus its rank offset', () => {
  const { meshes } = build([road([[100, 100], [160, 130], [200, 130]], { highway: 'secondary' })], slope);
  const surface = meshes[0];
  assert.equal(surface.position.y, 0);
  const vertices = verticesOf(surface);
  assert.ok(vertices.length > 36, 'quads are cut to the 10 m cells');
  for (const v of vertices) assert.ok(Math.abs(v.y - (slope.heightAt(v.x, v.z) + surfaceY(6))) < 1e-4, `${v.x},${v.z}`);
});

test('center lines follow the ground at ROAD_LINE_Y', () => {
  const { meshes } = build([road([[100, 100], [200, 100]])], slope);
  const lines = meshes.find(m => m.material instanceof THREE.MeshBasicMaterial)!;
  assert.ok(verticesOf(lines).length > 0);
  for (const v of verticesOf(lines)) assert.ok(Math.abs(v.y - (slope.heightAt(v.x, v.z) + ROAD_LINE_Y)) < 0.35, 'within one dash of the slope');
});

test('in a dip nothing of a road sticks out above it, which would cover its name: not its round joints, not its dashes', () => {
  // The ground climbs 40% away from x = 200 on both sides and 10% to the north. The road bends just beside the bottom.
  const dip = fieldOf((x, n) => 10 + 0.4 * Math.abs(x - 200) + 0.1 * n);
  const { meshes, kit } = build([road([[150, 250], [203, 252], [260, 240]])], dip);
  assert.equal(meshes.length, 2);
  for (const mesh of meshes) {
    const above = mesh.material === kit.roads.line ? ROAD_LINE_Y : surfaceY(6);
    const v = verticesOf(mesh);
    for (let k = 0; k < v.length; k += 3) {
      for (let i = 0; i <= 6; i++) for (let j = 0; i + j <= 6; j++) {
        const [a, b, c] = [i / 6, j / 6, 1 - (i + j) / 6];
        const at = (axis: 'x' | 'y' | 'z') => a * v[k][axis] + b * v[k + 1][axis] + c * v[k + 2][axis];
        const over = at('y') - dip.heightAt(at('x'), at('z')) - above;
        assert.ok(over < 0.004, `${over.toFixed(3)} m above the road at ${at('x').toFixed(1)}, ${at('z').toFixed(1)}`); // names lie 4 mm above the lines
      }
    }
  }
});

test('a bridge deck runs straight over the valley, clear of the ground, with a side face', () => {
  const { meshes, network } = build([road([[100, 100], [300, 100]], { bridge: 'yes', layer: '1', '@grade': '60 60 200 0 1' })], valley);
  const deck = meshes.find(m => m.material instanceof THREE.MeshLambertMaterial && m.material.color.getHex() === ASPHALT)!;
  const vertices = verticesOf(deck);
  for (const v of vertices) {
    assert.ok(Math.abs(v.y - (60 + surfaceY(6))) < 1e-4, `deck is level at ${v.x}: ${v.y}`);
    assert.ok(v.y >= valley.heightAt(v.x, v.z), 'never below the ground');
  }
  assert.ok(Math.max(...vertices.map(v => v.y - valley.heightAt(v.x, v.z))) > 25, 'about 30 m over the middle');
  const sides = meshes.find(m => m.material instanceof THREE.MeshLambertMaterial && m.material.color.getHex() === 0x8a8f96)!;
  const ys = verticesOf(sides).map(v => v.y);
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - 0.8) < 1e-4, 'a 0.8 m face');
  for (const s of network.segments) {
    assert.ok(Math.abs(s.ya! - 60) < 1e-4 && Math.abs(s.yb! - 60) < 1e-4, 'the deck height is on the segments');
  }
});

test('a bridge deck is never lower than the ground, and a tunnel never higher', () => {
  // The grade says 35 m, below the valley's 60 m ends: the bridge is held up by the ground, the tunnel stays at 35.
  const low = (kind: string) => build([road([[100, 100], [300, 100]], { [kind]: 'yes', '@grade': '35 35 200 0 1' })], valley);
  for (const v of verticesOf(low('bridge').meshes[0])) assert.ok(v.y >= valley.heightAt(v.x, v.z) + surfaceY(6) - 1e-4);
  for (const v of verticesOf(low('tunnel').meshes[0])) assert.ok(v.y <= valley.heightAt(v.x, v.z) + surfaceY(6) + 1e-4);
  const sideFaces = (kind: string) => low(kind).meshes.filter(m => m.material instanceof THREE.MeshLambertMaterial && m.material.color.getHex() === 0x8a8f96).length;
  assert.equal(sideFaces('tunnel'), 0, 'a tunnel has no side face');
  assert.equal(sideFaces('bridge'), 1);
});

test('a graded piece with no field (Heights off) is drawn flat', () => {
  const flat = fieldOf(() => 0);
  flat.setEnabled(false);
  const { meshes, network } = build([road([[100, 100], [300, 100]], { bridge: 'yes', '@grade': '60 60 200 0 1' })], flat);
  assert.ok(verticesOf(meshes[0]).every(v => v.y === 0));
  assert.equal(network.segments[0].ya, undefined);
});
