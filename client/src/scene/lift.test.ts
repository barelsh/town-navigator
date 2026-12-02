import test from 'node:test';
import assert from 'node:assert/strict';
import { densify, heightsAlong } from './lift.ts';
import { buildArrowArrays, buildRibbonArrays, LINE_LAYERS, LIFT_STEP } from '../hud/turnArrow.ts';

const path = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 3 }];

test('densify keeps the corners and leaves no gap over the step', () => {
  const out = densify(path, 4);
  assert.deepEqual(out[0], path[0]);
  assert.deepEqual(out[out.length - 1], path[2]);
  assert.ok(out.some(p => p.x === 10 && p.z === 0), 'corner kept');
  for (let i = 1; i < out.length; i++) assert.ok(Math.hypot(out[i].x - out[i - 1].x, out[i].z - out[i - 1].z) <= 4 + 1e-9);
  assert.equal(densify([path[0]], 4).length, 1);
});

test('heightsAlong gives nearY from the previous point', () => {
  const seen: (number | undefined)[] = [];
  const ys = heightsAlong(path, (x, _z, near) => { seen.push(near); return x + (near ?? 100); });
  assert.deepEqual(seen, [undefined, 100, 110]);
  assert.deepEqual(ys, [100, 110, 120]);
  assert.deepEqual(heightsAlong(path, 2), [2, 2, 2]);
});

test('a flat height builds the same arrays as before; a lift bends the ribbon and densifies it', () => {
  const flat = buildRibbonArrays([path.map(p => ({ x: p.x, z: p.z }))], LINE_LAYERS, 0.3);
  assert.ok(flat.positions.every((v, i) => i % 3 !== 1 || v === 0.3));
  assert.equal(flat.along.length, LINE_LAYERS.length * path.length * 2);
  const lifted = buildRibbonArrays([path], LINE_LAYERS, (x, z) => 5 + 0.1 * x + 0.2 * z);
  assert.ok(lifted.along.length > flat.along.length, 'more points');
  for (let i = 0; i < lifted.positions.length; i += 3) { // every vertex, also the ones beside the path, sits on the lift
    const [x, y, z] = [lifted.positions[i], lifted.positions[i + 1], lifted.positions[i + 2]];
    assert.ok(Math.abs(y - (5 + 0.1 * x + 0.2 * z)) < 1e-9);
  }
  assert.ok(LIFT_STEP <= 4);
  const arrow = buildArrowArrays(path, 0, (x, z) => 7 + x * 0.1 + z * 0.1);
  for (let i = 0; i < arrow.positions.length; i += 3) assert.ok(Math.abs(arrow.positions[i + 1] - (7 + arrow.positions[i] * 0.1 + arrow.positions[i + 2] * 0.1)) < 1e-9, 'head included');
});
