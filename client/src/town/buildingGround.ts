import * as THREE from 'three';
import type { HeightField } from '../scene/heightField.ts';
import { pointInRing, type Point2 } from './geometry.ts';

/** The plinth goes this far below the lowest ground, hiding any sliver at the downhill edge. */
export const SINK = 0.8;
/** A building whose ground varies by no more than this gets no plinth. */
export const MIN_PLINTH = 0.1;
const POST = 10; // the terrain's post spacing, meters

/**
 * The lowest and highest ground under a footprint, in meters above the town's lowest point. Samples every vertex
 * and every 10 m post inside the ring. The field is linear inside each triangle, so these give the exact extremes.
 */
export function groundUnder(ring: Point2[], field: Pick<HeightField, 'heightAt'>): { low: number; top: number } {
  let low = Infinity, top = -Infinity;
  const take = (x: number, z: number) => {
    const h = field.heightAt(x, z);
    low = Math.min(low, h);
    top = Math.max(top, h);
  };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of ring) {
    take(x, z);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  for (let x = Math.ceil(minX / POST) * POST; x < maxX; x += POST)
    for (let z = Math.ceil(minZ / POST) * POST; z < maxZ; z += POST)
      if (pointInRing(x, z, ring)) take(x, z);
  return { low, top };
}

/**
 * A stone base for a building on a slope: the footprint extruded from 0.8 m below the lowest ground up to `top`.
 * Null when the ground is level to within 10 cm. Groups: 0 = caps, 1 = sides, like the plain block.
 */
export function plinthGeometry(shape: THREE.Shape, low: number, top: number): THREE.BufferGeometry | null {
  if (top - low <= MIN_PLINTH) return null;
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: top - low + SINK, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, low - SINK, 0);
  return geometry;
}
