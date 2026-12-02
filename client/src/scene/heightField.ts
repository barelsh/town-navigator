import type { TileHeights } from '@town-navigator/shared';

/** Grid constants of a tile's heights (TN-48): a post every 10 m, 53 posts with a 1-post ring around 50 cells. */
export const STEP = 10;
export const POSTS = 53;
export const RING = 1;
export const CELLS = POSTS - 2 * RING - 1; // 50: the mesh has CELLS + 1 vertices per side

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
  };
}
