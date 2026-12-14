import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { Point2 } from './geometry.ts';

// The kit paints its textures on canvases; node has none, so give it a context that ignores every call.
const noop: object = new Proxy(function () {}, { get: () => noop, set: () => true, apply: () => noop });
(globalThis as { document?: unknown }).document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop }) };
const { createApartmentFacadeKit } = await import('./apartmentFacade.ts');

const block: Point2[] = [[0, 0], [24, 0], [24, 30], [0, 30]];

function facadeBoxes(floors: number, height: number): number {
  const builder = createApartmentFacadeKit().begin();
  builder.add('way/1', block, height, floors);
  return builder.finish(new THREE.Group()).stats.boxes;
}

test('a one-floor apartment gets facade parts', () => {
  assert.ok(facadeBoxes(1, 3) > 0);
});

test('a one-floor apartment has no podium or balconies, so fewer parts than a taller one', () => {
  assert.ok(facadeBoxes(1, 3) < facadeBoxes(4, 12));
});
