import type { TileHeights } from '@town-navigator/shared';

/** Grid constants of a tile's heights (TN-48): a post every 10 m, 53 posts with a 1-post ring around 50 cells. */
export const STEP = 10;
export const POSTS = 53;
export const RING = 1;
export const CELLS = POSTS - 2 * RING - 1; // 50: the mesh has CELLS + 1 vertices per side

/** A unit vector written by normalAt. THREE.Vector3 fits. */
export interface NormalOut { x: number; y: number; z: number }

/**
 * The terrain's normal at post `k` of a tile's posts: central differences over the neighbouring posts, so a post on a
 * tile edge reads its neighbour tile's ring and both tiles agree. z = -north flips the north slope.
 */
export function postNormal(h: Float32Array, k: number, out: NormalOut): void {
  const dx = (h[k + 1] - h[k - 1]) / (2 * STEP), dn = (h[k + POSTS] - h[k - POSTS]) / (2 * STEP);
  const length = Math.sqrt(dx * dx + 1 + dn * dn);
  out.x = -dx / length; out.y = 1 / length; out.z = dn / length;
}

export interface HeightField {
  /** Whether heightAt reads the tiles. Off, the whole town is flat at 0. */
  readonly enabled: boolean;
  setEnabled(on: boolean): void;
  /** Decodes and keeps a tile's posts. Replaces what the tile had. */
  add(tx: number, ty: number, heights: TileHeights): void;
  /** The tile's posts, meters above the town's lowest point, rows from south to north. */
  posts(tx: number, ty: number): Float32Array | undefined;
  remove(tx: number, ty: number): void;
  /**
   * World-space ground height. Interpolates on the same two triangles per cell that the mesh draws
   * (split south-west to north-east), so anything placed with it sits exactly on the visible ground.
   * 0 when off, or where no tile with heights is loaded.
   */
  heightAt(x: number, z: number): number;
  /**
   * The terrain's normal at a point: the post normals interpolated on the same triangle as heightAt, which is what the
   * mesh's own vertex normals give on screen. (0, 1, 0) when off or where no tile is loaded.
   */
  normalAt(x: number, z: number, out: NormalOut): NormalOut;
}

/** Posts as meters above the datum. Shared posts come out identical in both tiles: (base*100 + cm) / 100. */
export function decodeHeights({ base, cm }: TileHeights, datum: number): Float32Array {
  const bytes = Uint8Array.from(atob(cm), c => c.charCodeAt(0));
  const raw = new Int16Array(bytes.buffer); // little-endian, as every browser runs
  return Float32Array.from(raw, v => (base * 100 + v) / 100 - datum);
}

/** `datum` is the town's lowest ground in meters above sea level; it becomes y = 0. `size` is the tile size in meters. */
export function createHeightField(datum: number, size: number): HeightField {
  const tiles = new Map<string, Float32Array>();
  let enabled = false;
  return {
    get enabled() { return enabled; },
    setEnabled(on) { enabled = on; },
    add(tx, ty, heights) {
      tiles.set(`${tx},${ty}`, decodeHeights(heights, datum));
    },
    posts: (tx, ty) => tiles.get(`${tx},${ty}`),
    remove(tx, ty) {
      tiles.delete(`${tx},${ty}`);
    },
    heightAt(x, z) {
      if (!enabled) return 0;
      const north = -z, tx = Math.floor(x / size), ty = Math.floor(north / size);
      const h = tiles.get(`${tx},${ty}`);
      if (!h) return 0;
      const fx = (x - tx * size) / STEP + RING, fy = (north - ty * size) / STEP + RING;
      const i = Math.min(Math.floor(fx), POSTS - 2), j = Math.min(Math.floor(fy), POSTS - 2);
      const u = fx - i, v = fy - j;
      const p = (a: number, b: number) => h[(j + b) * POSTS + i + a];
      return u >= v
        ? p(0, 0) + u * (p(1, 0) - p(0, 0)) + v * (p(1, 1) - p(1, 0))
        : p(0, 0) + v * (p(0, 1) - p(0, 0)) + u * (p(1, 1) - p(0, 1));
    },
    normalAt(x, z, out) {
      const north = -z, tx = Math.floor(x / size), ty = Math.floor(north / size);
      const h = enabled ? tiles.get(`${tx},${ty}`) : undefined;
      if (!h) { out.x = 0; out.y = 1; out.z = 0; return out; }
      const fx = (x - tx * size) / STEP + RING, fy = (north - ty * size) / STEP + RING;
      const i = Math.min(Math.floor(fx), POSTS - 2), j = Math.min(Math.floor(fy), POSTS - 2);
      const u = fx - i, v = fy - j;
      // The triangle's three posts and their weights, as in heightAt.
      let nx = 0, ny = 0, nz = 0;
      const add = (da: number, db: number, w: number) => {
        if (w === 0) return;
        postNormal(h, (j + db) * POSTS + i + da, out);
        nx += out.x * w; ny += out.y * w; nz += out.z * w;
      };
      if (u >= v) { add(0, 0, 1 - u); add(1, 0, u - v); add(1, 1, v); }
      else { add(0, 0, 1 - v); add(0, 1, v - u); add(1, 1, u); }
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
      out.x = nx / length; out.y = ny / length; out.z = nz / length;
      return out;
    },
  };
}
