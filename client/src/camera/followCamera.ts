import * as THREE from 'three';
import type { ChaseOffset } from '../car/vehicles.ts';
import { createCameraCollision } from './cameraCollision.ts';

const CHASE = 0, TOP_DOWN = 1;
const CAMERA_MODES = 2;
const TOP_DOWN_CLEARANCE = 30; // meters above the tallest building
const TOP_DOWN_MIN_HEIGHT = 100; // meters; the top-down view never sits lower than this
const GROUND_CLEARANCE = 1.5; // meters the chase camera keeps above the ground under it

/** What the camera needs to know about the terrain (TN-53). */
export interface CameraGround {
  /** False with Heights off: the camera is not kept above the ground, as before. */
  enabled(): boolean;
  /** Ground height at a point, meters above the datum. */
  heightAt(x: number, z: number): number;
  /** The highest ground in the 3 x 3 tiles around the car. */
  highestNear(): number;
  /** True while the car is well below the ground over it: the chase camera then stays with the car. */
  carInTunnel(): boolean;
}

export interface FollowCamera {
  update(dt: number, carPosition: THREE.Vector3, heading: number): void;
  /** Turns the camera-switch key on or off. */
  setInputEnabled(enabled: boolean): void;
  /** Sets how far behind and above the car the chase camera sits, for the current vehicle. */
  setChaseOffset(offset: ChaseOffset): void;
  /** Snaps to the car instead of gliding there. */
  jumpTo(carPosition: THREE.Vector3, heading: number): void;
  /** Raises the top-down height to clear a taller building. It never lowers, so the camera doesn't bob down. */
  setTallestBuilding(height: number): void;
}

export function createFollowCamera(
  camera: THREE.PerspectiveCamera,
  startPosition: THREE.Vector3,
  initialTallestBuilding: number,
  occluders: THREE.Object3D[],
  ground: CameraGround,
): FollowCamera {
  let tallestBuilding = initialTallestBuilding;
  // Above the car, and above the highest hill around with the tallest building on it, so nothing cuts through the view.
  const topDownY = (car: THREE.Vector3) =>
    Math.max(car.y + TOP_DOWN_MIN_HEIGHT, ground.highestNear() + tallestBuilding + TOP_DOWN_CLEARANCE);
  /** Lifts the chase camera to 1.5 m above the ground under it, at once; the glide eases it back. Not inside a tunnel. */
  const clearGround = () => {
    if (!ground.enabled() || ground.carInTunnel()) return;
    const floor = ground.heightAt(camera.position.x, camera.position.z) + GROUND_CLEARANCE;
    if (camera.position.y < floor) camera.position.y = floor;
  };
  const collision = createCameraCollision(occluders);
  let mode = CHASE;
  let inputEnabled = true;
  let chase: ChaseOffset = { distance: 10, height: 5, pivotHeight: 1.6 }; // for a 4.5 m, 1.45 m car
  addEventListener('keydown', e => {
    if (inputEnabled && e.code === 'KeyC') mode = (mode + 1) % CAMERA_MODES;
  });

  const target = startPosition.clone();
  camera.position.set(startPosition.x - 10, startPosition.y + 6, startPosition.z - 10);

  return {
    setInputEnabled(enabled) {
      inputEnabled = enabled;
    },
    setTallestBuilding(height) {
      tallestBuilding = Math.max(tallestBuilding, height);
    },
    setChaseOffset(offset) {
      chase = offset;
      collision.setPivotHeight(offset.pivotHeight);
    },
    jumpTo(carPosition, heading) {
      target.copy(carPosition).setY(carPosition.y + 1);
      if (mode === TOP_DOWN) {
        camera.position.set(carPosition.x, topDownY(carPosition), carPosition.z);
        camera.up.set(Math.sin(heading), 0, Math.cos(heading));
      } else {
        camera.position.set(
          carPosition.x - Math.sin(heading) * chase.distance, carPosition.y + chase.height,
          carPosition.z - Math.cos(heading) * chase.distance);
        clearGround();
        camera.up.set(0, 1, 0);
      }
      camera.lookAt(target);
      collision.reset();
    },
    update(dt, carPosition, heading) {
      const offset = mode === TOP_DOWN
        ? new THREE.Vector3(0, topDownY(carPosition) - carPosition.y, 0)
        : new THREE.Vector3(-Math.sin(heading) * chase.distance, chase.height, -Math.cos(heading) * chase.distance);
      // Top-down, screen up follows the car, so the map turns around it.
      const up = mode === TOP_DOWN
        ? new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading))
        : new THREE.Vector3(0, 1, 0);
      camera.position.lerp(carPosition.clone().add(offset), 1 - Math.exp(-dt * 5));
      if (mode === CHASE) {
        collision.apply(camera, carPosition, dt);
        clearGround();
      } else collision.reset();
      camera.up.lerp(up, 1 - Math.exp(-dt * 5)).normalize();
      target.lerp(carPosition.clone().setY(carPosition.y + 1), 1 - Math.exp(-dt * 8));
      camera.lookAt(target);
    },
  };
}
