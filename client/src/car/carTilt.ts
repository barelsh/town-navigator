import * as THREE from 'three';
import type { VehicleSpec } from './vehicles.ts';

/** The drivable height at a point, meters above the datum; `nearY` picks the level (bridge deck or road below); without it, the ground. */
export type SurfaceAt = (x: number, z: number, nearY?: number) => number;

export const MAX_PITCH = THREE.MathUtils.degToRad(25);
export const MAX_ROLL = THREE.MathUtils.degToRad(15);
export const TILT_RATE = 10; // per second: the tilt closes about 63% of the gap in 0.1 s

export interface GroundPose {
  y: number;
  /** Radians, positive when the nose is higher. */
  pitch: number;
  /** Radians, positive when the left side is higher. */
  roll: number;
}

/** The car's height and tilt on the ground under its four wheels (axles at ±35% of the length). */
export function poseOnGround(
  x: number, z: number, heading: number, spec: Pick<VehicleSpec, 'length' | 'width'>, surfaceAt: SurfaceAt, nearY?: number,
): GroundPose {
  const half = spec.length * 0.35, side = spec.width / 2;
  const fx = Math.sin(heading), fz = Math.cos(heading); // forward, as in carController
  const rx = -fz, rz = fx;                              // right-hand side
  const at = (a: number, s: number) => surfaceAt(x + fx * a + rx * s, z + fz * a + rz * s, nearY);
  const fl = at(half, -side), fr = at(half, side), bl = at(-half, -side), br = at(-half, side);
  const pitch = Math.atan2((fl + fr) / 2 - (bl + br) / 2, 2 * half);
  const roll = Math.atan2((fl + bl) / 2 - (fr + br) / 2, 2 * side);
  return {
    y: (fl + fr + bl + br) / 4,
    pitch: THREE.MathUtils.clamp(pitch, -MAX_PITCH, MAX_PITCH),
    roll: THREE.MathUtils.clamp(roll, -MAX_ROLL, MAX_ROLL),
  };
}

/** Moves a tilt toward its target, frame-rate independent, so the 10 m facets of the ground don't make the car twitch. */
export function easeTilt(current: number, target: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-TILT_RATE * dt));
}
