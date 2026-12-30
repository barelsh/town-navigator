import * as THREE from 'three';
import { distanceToSegment } from '../town/geometry.ts';
import type { StreetSegment } from '../town/roads.ts';
import { CELLS, STEP, type HeightField } from './heightField.ts';

/**
 * Rock faces on the survey's cliffs (TN-58). The tiler marks the grid cells a cliff crosses, and each is covered with a
 * jagged, ledged limestone skin over the terrain. It is only drawn: heightAt, draping and the car don't know about it.
 */

const SUB = 4;            // quads per cell side
const QUAD = STEP / SUB;  // 2.5 m
const LIFT = 0.05;        // above the earth
const BAND = 2;           // height of a ledge, meters
const LEDGE = 0.8;        // how much more a ledge juts out at its top than at its foot
const RAISE = 0.15;       // a pushed vertex rises by this share of its push
const DROP_MARGIN = 0.5;  // triangles with their center this close to a road are left out
const STILL_MARGIN = 2;   // vertices this close to a road's edge are not pushed
const SLOPE_SPAN = 2;     // the downhill direction is read over this far to each side
const OFF_EARTH = 0.3;    // a triangle that strays this far from the earth under it is left out
const TONES = [0xd9c59c, 0xc7ad84, 0xb89c72];

/** One byte per cell of the tile, 1 for rock: rows south to north, each west to east. */
export function decodeRock(base64: string): Uint8Array {
  const bytes = atob(base64);
  return Uint8Array.from({ length: CELLS * CELLS }, (_, i) => (bytes.charCodeAt(i >> 3) >> (i & 7)) & 1);
}

/** Whether a world point is in one of the tile's rock cells. */
export function rockAt(mask: Uint8Array, tx: number, ty: number, size: number): (x: number, z: number) => boolean {
  return (x, z) => {
    const i = Math.floor((x - tx * size) / STEP), j = Math.floor((-z - ty * size) / STEP);
    return i >= 0 && j >= 0 && i < CELLS && j < CELLS && mask[j * CELLS + i] === 1;
  };
}

export function createRockMaterial(): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({
    vertexColors: true, flatShading: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
}

/** 0 to 1, the same for a world position whichever cell or tile asks. */
function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

interface Vertex { x: number; z: number; y: number; at: [number, number, number] } // where it stands, and where it is pushed to

/**
 * The rock over a tile's marked cells as one mesh, or undefined when none is left. A vertex on an edge with a cell that
 * is not rock stays on the earth, so the two meet without a gap. Cells beyond the tile count as not rock: its mask
 * doesn't say, and both tiles then meet on the earth at their border.
 */
export function buildRock(
  field: Pick<HeightField, 'heightAt'>, tx: number, ty: number, size: number, mask: Uint8Array,
  segments: StreetSegment[], material: THREE.Material,
): THREE.Mesh | undefined {
  const isRock = (i: number, j: number) => i >= 0 && j >= 0 && i < CELLS && j < CELLS && mask[j * CELLS + i] === 1;
  const positions: number[] = [], colors: number[] = [];
  const color = new THREE.Color();
  /** Whether the earth between the corners is where a flat triangle has it. Not across the step at a tunnel's portal. */
  const follows = ([p, q, r]: Vertex[]) =>
    [[p, q], [q, r], [r, p]].every(([a, b]) => Math.abs(field.heightAt((a.x + b.x) / 2, (a.z + b.z) / 2) - (a.y + b.y) / 2) <= OFF_EARTH)
    && Math.abs(field.heightAt((p.x + q.x + r.x) / 3, (p.z + q.z + r.z) / 3) - (p.y + q.y + r.y) / 3) <= OFF_EARTH;

  for (let cell = 0; cell < mask.length; cell++) {
    if (!mask[cell]) continue;
    const i = cell % CELLS, j = Math.floor(cell / CELLS);
    const west = tx * size + i * STEP, south = ty * size + j * STEP;
    // The segments that can reach this cell's triangles.
    const near = segments.filter(s => {
      const reach = s.halfWidth + STILL_MARGIN;
      return Math.min(s.ax, s.bx) - reach <= west + STEP && Math.max(s.ax, s.bx) + reach >= west
        && Math.min(s.az, s.bz) - reach <= -south && Math.max(s.az, s.bz) + reach >= -south - STEP;
    });
    /** Meters from the nearest road's edge, negative on the road. */
    const gap = (x: number, z: number) =>
      near.reduce((best, s) => Math.min(best, distanceToSegment(x, z, s.ax, s.az, s.bx, s.bz) - s.halfWidth), Infinity);

    const vertex = (a: number, b: number): Vertex => {
      const x = west + a * QUAD, z = -(south + b * QUAD), y = field.heightAt(x, z);
      const is = a === 0 ? [i - 1, i] : a === SUB ? [i, i + 1] : [i];
      const js = b === 0 ? [j - 1, j] : b === SUB ? [j, j + 1] : [j];
      const pinned = is.some(ii => js.some(jj => !isRock(ii, jj)));
      let push = 0;
      if (!pinned && gap(x, z) > STILL_MARGIN) {
        const into = (((y % BAND) + BAND) % BAND) / BAND;
        push = 0.3 + 0.9 * hash(x, z) + LEDGE * into;
      }
      const gx = field.heightAt(x + SLOPE_SPAN, z) - field.heightAt(x - SLOPE_SPAN, z);
      const gz = field.heightAt(x, z + SLOPE_SPAN) - field.heightAt(x, z - SLOPE_SPAN);
      const slope = Math.hypot(gx, gz);
      if (slope === 0) push = 0;
      const out = push ? push / slope : 0;
      return { x, z, y, at: [x - gx * out, y + LIFT + push * RAISE, z - gz * out] };
    };
    const grid: Vertex[] = [];
    for (let b = 0; b <= SUB; b++) for (let a = 0; a <= SUB; a++) grid.push(vertex(a, b));
    const at = (a: number, b: number) => grid[b * (SUB + 1) + a];

    for (let b = 0; b < SUB; b++) {
      for (let a = 0; a < SUB; a++) {
        // Split south-west to north-east like the terrain, so each triangle lies on one of the terrain's.
        for (const triangle of [[at(a, b), at(a + 1, b), at(a + 1, b + 1)], [at(a, b), at(a + 1, b + 1), at(a, b + 1)]]) {
          const [p, q, r] = triangle;
          const cx = (p.x + q.x + r.x) / 3, cz = (p.z + q.z + r.z) / 3;
          // A corner on the road counts too: a triangle 2.5 m across can reach onto it with its center well off.
          if (gap(cx, cz) <= DROP_MARGIN || triangle.some(v => gap(v.x, v.z) < 0) || !follows(triangle)) continue;
          const band = Math.floor((p.y + q.y + r.y) / 3 / BAND);
          color.setHex(TONES[((band % TONES.length) + TONES.length) % TONES.length]).offsetHSL(0, 0, (hash(cx, cz) - 0.5) * 0.08);
          for (const v of triangle) {
            positions.push(...v.at);
            colors.push(color.r, color.g, color.b);
          }
        }
      }
    }
  }
  if (!positions.length) return undefined;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true; // like the terrain, it doesn't cast
  mesh.name = `rock ${tx},${ty}`;
  return mesh;
}
