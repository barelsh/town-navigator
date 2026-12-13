import assert from 'node:assert/strict';
import { test } from 'node:test';
import { easeTilt, MAX_PITCH, MAX_ROLL, poseOnGround } from './carTilt.ts';

const spec = { length: 4.5, width: 1.8 };
const deg = (r: number) => (r * 180) / Math.PI;
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('a flat field gives no tilt and the field height', () => {
  const p = poseOnGround(10, 20, 1.2, spec, () => 7, 7);
  near(p.y, 7); near(p.pitch, 0); near(p.roll, 0);
});

test('a 10% plane rising along +z: facing +z the nose is up', () => {
  const rising = (_x: number, z: number) => 0.1 * z; // heading 0 faces +z
  const p = poseOnGround(0, 50, 0, spec, rising, 0);
  near(p.pitch, Math.atan(0.1)); near(p.roll, 0); near(p.y, 5);
  const back = poseOnGround(0, 50, Math.PI, spec, rising, 0); // facing downhill
  near(back.pitch, -Math.atan(0.1)); near(back.roll, 0);
});

test('a 10% plane rising along +x: facing +z the left side (+x) is higher, so the roll is positive', () => {
  const rising = (x: number) => 0.1 * x;
  const p = poseOnGround(30, 0, 0, spec, rising, 0);
  near(p.pitch, 0); near(p.roll, Math.atan(0.1));
});

test('heading 90° (facing +x) on the plane rising along +x: the nose is up and there is no roll', () => {
  const rising = (x: number) => 0.1 * x;
  const p = poseOnGround(30, 0, Math.PI / 2, spec, rising, 0);
  near(p.pitch, Math.atan(0.1)); near(p.roll, 0);
});

test('tilt is capped at 25° of pitch and 15° of roll', () => {
  const wall = (_x: number, z: number) => 5 * z;
  const side = (x: number) => 5 * x;
  near(poseOnGround(0, 0, 0, spec, wall, 0).pitch, MAX_PITCH);
  near(poseOnGround(0, 0, 0, spec, side, 0).roll, MAX_ROLL);
  assert.ok(deg(MAX_PITCH) === 25 && Math.round(deg(MAX_ROLL)) === 15);
});

test('nearY reaches the surface lookup', () => {
  let seen: number | undefined = NaN;
  poseOnGround(0, 0, 0, spec, (_x, _z, y) => { seen = y; return 0; }, 42);
  assert.equal(seen, 42);
});

test('easeTilt closes about 63% of the gap in 0.1 s, and never overshoots', () => {
  near(easeTilt(0, 1, 0.1), 1 - Math.exp(-1));
  assert.ok(easeTilt(0, 1, 10) <= 1);
  assert.equal(easeTilt(0.3, 0.3, 0.016), 0.3);
});
