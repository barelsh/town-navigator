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
  // One-sided at the very edge of a tile's posts (the ring's outer posts), central everywhere else.
  const col = k % POSTS, row = (k - col) / POSTS;
  const w = col > 0 ? k - 1 : k, e = col < POSTS - 1 ? k + 1 : k, s = row > 0 ? k - POSTS : k, n = row < POSTS - 1 ? k + POSTS : k;
  const dx = (h[e] - h[w]) / ((e - w) * STEP), dn = (h[n] - h[s]) / (((n - s) / POSTS) * STEP);
  const length = Math.sqrt(dx * dx + 1 + dn * dn);
  out.x = -dx / length; out.y = 1 / length; out.z = dn / length;
}

/** Where a tunnel ends: a line across (x, z), with the unit vector that points into the bore. */
export interface Portal {
  x: number; z: number;
  dx: number; dz: number;
  /** Meters to each side that the cover reaches. */
  reach: number;
}

/** One flat triangle of a graded ramp: its corners with their heights. */
export type RampFace = [a: RampCorner, b: RampCorner, c: RampCorner];
export interface RampCorner { x: number; y: number; z: number }

/** Whether a point is on a ramp's triangle, seen from above. */
export function onFace([a, b, c]: RampFace, x: number, z: number): boolean {
  const side = (p: RampCorner, q: RampCorner) => (q.x - p.x) * (z - p.z) - (q.z - p.z) * (x - p.x);
  const s = side(a, b), t = side(b, c), u = side(c, a);
  return (s >= 0 && t >= 0 && u >= 0) || (s <= 0 && t <= 0 && u <= 0);
}

/** The ramp's plane: y = y0 + gx * x + gz * z. */
function planeOf([a, b, c]: RampFace): { y0: number; gx: number; gz: number } {
  const bx = b.x - a.x, bz = b.z - a.z, by = b.y - a.y, cx = c.x - a.x, cz = c.z - a.z, cy = c.y - a.y;
  const det = bx * cz - bz * cx, gx = (by * cz - bz * cy) / det, gz = (bx * cy - by * cx) / det;
  return { y0: a.y - gx * a.x - gz * a.z, gx, gz };
}

/** What a tunnel does to the ground: earth over the bore (TN-54), which ends in a vertical step at each portal, and a
 *  graded ramp in front of each portal, which stands off from the ground beside it along retaining walls. */
export interface Cover {
  bbox: [minX: number, minZ: number, maxX: number, maxZ: number];
  portals: Portal[];
  /** The cover's height at a point, -Infinity where it has none. On a portal line, `side` is a point on the side that is asked for. */
  at(x: number, z: number, side?: { x: number; z: number }): number;
  /** The ramps' surface. It replaces the ground, and any other tunnel's earth, where it lies. */
  ramps: RampFace[];
}

/** The mesh's grid under a cover, and the grid heightAt interpolates on there. Divides STEP, so it stays inside the 10 m triangles. */
export const COVER_CELL = 2.5;

export interface HeightField {
  /** The town's lowest ground in meters above sea level: y = 0. */
  readonly datum: number;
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
   * Includes the earth covers over tunnels, on the finer triangles the mesh has there. A cover ends in a step at a
   * portal: `side` is a point on the side to read, without it the point's own side.
   * 0 when off, or where no tile with heights is loaded.
   */
  heightAt(x: number, z: number, side?: { x: number; z: number }): number;
  /** The bare terrain, without tunnel covers. */
  groundAt(x: number, z: number): number;
  /** Replaces the covers a tile brings. They may overhang its neighbours. */
  setCovers(tx: number, ty: number, covers: Cover[]): void;
  /** The covers of every tile that touch a rectangle. */
  coversIn(minX: number, minZ: number, maxX: number, maxZ: number): Cover[];
  /**
   * The terrain's normal at a point: the post normals interpolated on the same triangle as heightAt, which is what the
   * mesh's own vertex normals give on screen. (0, 1, 0) when off or where no tile is loaded.
   */
  normalAt(x: number, z: number, out: NormalOut, side?: { x: number; z: number }): NormalOut;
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
  const coversOf = new Map<string, Cover[]>();
  let covers: Cover[] = []; // of all tiles
  let enabled = false;

  /** The posts and the fractional post position of a point. A point in a tile that isn't loaded is read from a loaded
   *  neighbour's ring (10 m around its tile), which holds the very same values: a road or river that overhangs a tile's
   *  border by its half width is draped right even before the next tile arrives. */
  let h: Float32Array | undefined, fx = 0, fy = 0;
  function locate(x: number, north: number): boolean {
    const tx = Math.floor(x / size), ty = Math.floor(north / size);
    h = tiles.get(`${tx},${ty}`);
    if (h) {
      fx = (x - tx * size) / STEP + RING;
      fy = (north - ty * size) / STEP + RING;
      return true;
    }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        h = tiles.get(`${tx + dx},${ty + dy}`);
        if (!h) continue;
        fx = (x - (tx + dx) * size) / STEP + RING;
        fy = (north - (ty + dy) * size) / STEP + RING;
        if (fx >= 0 && fx < POSTS - 1 && fy >= 0 && fy < POSTS - 1) return true;
      }
    }
    return false;
  }

  function groundAt(x: number, z: number): number {
    if (!enabled || !locate(x, -z)) return 0;
    const posts = h!;
    const i = Math.min(Math.floor(fx), POSTS - 2), j = Math.min(Math.floor(fy), POSTS - 2);
    const u = fx - i, v = fy - j;
    const p = (a: number, b: number) => posts[(j + b) * POSTS + i + a];
    return u >= v
      ? p(0, 0) + u * (p(1, 0) - p(0, 0)) + v * (p(1, 1) - p(1, 0))
      : p(0, 0) + v * (p(0, 1) - p(0, 0)) + u * (p(1, 1) - p(0, 1));
  }

  function coversIn(minX: number, minZ: number, maxX: number, maxZ: number): Cover[] {
    if (!enabled || !covers.length) return [];
    return covers.filter(({ bbox }) => bbox[0] <= maxX && bbox[2] >= minX && bbox[1] <= maxZ && bbox[3] >= minZ);
  }

  /** The higher of the ground and the covers, exactly at a point. */
  function topAt(x: number, z: number, near: Cover[], side?: { x: number; z: number }): number {
    let top = groundAt(x, z);
    for (const cover of near) top = Math.max(top, cover.at(x, z, side));
    return top;
  }

  function changeCovers(key: string, next: Cover[]): void {
    if (next.length) coversOf.set(key, next); else coversOf.delete(key);
    covers = [...coversOf.values()].flat();
  }

  /** Which side of the portals a point without a hint reads: its own, where a hair inside the line still counts as outside. */
  function ownSide(x: number, z: number, near: Cover[]): { x: number; z: number } {
    for (const { portals } of near) {
      for (const p of portals) {
        const along = (x - p.x) * p.dx + (z - p.z) * p.dz;
        if (Math.abs(along) < 0.05 && Math.abs((x - p.x) * p.dz - (z - p.z) * p.dx) <= p.reach) return { x: x - p.dx * 0.1, z: z - p.dz * 0.1 };
      }
    }
    return { x, z };
  }

  const rampAt = (x: number, z: number, near: Cover[]): RampFace | undefined => {
    for (const { ramps } of near) for (const face of ramps) if (onFace(face, x, z)) return face;
    return undefined;
  };

  return {
    datum,
    get enabled() { return enabled; },
    setEnabled(on) { enabled = on; },
    add(tx, ty, heights) {
      tiles.set(`${tx},${ty}`, decodeHeights(heights, datum));
    },
    posts: (tx, ty) => tiles.get(`${tx},${ty}`),
    remove(tx, ty) {
      tiles.delete(`${tx},${ty}`);
      changeCovers(`${tx},${ty}`, []);
    },
    setCovers(tx, ty, next) { changeCovers(`${tx},${ty}`, next); },
    coversIn,
    groundAt,
    heightAt(x, z, side) {
      if (!enabled || !covers.length) return groundAt(x, z);
      const north = -z, x0 = Math.floor(x / COVER_CELL) * COVER_CELL, n0 = Math.floor(north / COVER_CELL) * COVER_CELL;
      const near = coversIn(x0, -n0 - COVER_CELL, x0 + COVER_CELL, -n0);
      if (!near.length) return groundAt(x, z);
      // On the mesh's own triangle: a 2.5 m cell split south-west to north-east, its corners read from one side of a portal.
      const from = side ?? ownSide(x, z, near);
      const ramp = rampAt(from.x, from.z, near);
      if (ramp) { const { y0, gx, gz } = planeOf(ramp); return y0 + gx * x + gz * z; }
      const u = (x - x0) / COVER_CELL, v = (north - n0) / COVER_CELL;
      const p = (a: number, b: number) => topAt(x0 + a * COVER_CELL, -(n0 + b * COVER_CELL), near, from);
      const sw = p(0, 0), ne = p(1, 1);
      if (u >= v) { const se = p(1, 0); return sw + u * (se - sw) + v * (ne - se); }
      const nw = p(0, 1);
      return sw + v * (nw - sw) + u * (ne - nw);
    },
    normalAt(x, z, out, side) {
      const near = covers.length ? coversIn(x - 0.5, z - 0.5, x + 0.5, z + 0.5) : [];
      if (near.length) {
        const from = side ?? ownSide(x, z, near);
        const ramp = rampAt(from.x, from.z, near);
        if (ramp) {
          const { gx, gz } = planeOf(ramp), length = Math.hypot(gx, 1, gz);
          out.x = -gx / length; out.y = 1 / length; out.z = -gz / length;
          return out;
        }
        if (topAt(x, z, near, from) > groundAt(x, z)) {
          const dx = topAt(x + 0.5, z, near, from) - topAt(x - 0.5, z, near, from);
          const dz = topAt(x, z + 0.5, near, from) - topAt(x, z - 0.5, near, from);
          const length = Math.hypot(dx, 1, dz);
          out.x = -dx / length; out.y = 1 / length; out.z = -dz / length;
          return out;
        }
      }
      if (!enabled || !locate(x, -z)) { out.x = 0; out.y = 1; out.z = 0; return out; }
      const posts = h!;
      const i = Math.min(Math.floor(fx), POSTS - 2), j = Math.min(Math.floor(fy), POSTS - 2);
      const u = fx - i, v = fy - j;
      // The triangle's three posts and their weights, as in heightAt.
      let nx = 0, ny = 0, nz = 0;
      const add = (da: number, db: number, w: number) => {
        if (w === 0) return;
        postNormal(posts, (j + db) * POSTS + i + da, out);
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
