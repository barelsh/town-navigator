import type { Earthwork, TileHeights } from '@town-navigator/shared';
import { earthworkCover } from './earthworks.ts';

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
  /** The end of a bridge (TN-55): (dx, dz) points away from it into the fill behind it, and a road on the line is on the fill. */
  abutment?: true;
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
  /** The cover's height at a point, -Infinity where it has none. On a portal line, `side` is a point on the side that is asked for:
   *  only which side of each portal's line it is on may matter, since heights are kept by that. */
  at(x: number, z: number, side?: { x: number; z: number }): number;
  /** The ramps' surface. It replaces the ground, and any other tunnel's earth, where it lies. */
  ramps: RampFace[];
  /** A level the bare ground is taken down to before the covers are laid on it, Infinity where it isn't (TN-55). */
  lid?(x: number, z: number, side?: { x: number; z: number }): number;
  /** `at` is a level the ground is cut down to, Infinity where it isn't. */
  cut?: boolean;
  /** Its slopes need the 1.25 m mesh. */
  fine?: boolean;
  /** Convex pieces, seen from above, where no cut applies (TN-55). */
  holds?: [x: number, z: number][][];
  /** How firmly they hold at a point: 1 fully, 0 not at all. */
  grip?(x: number, z: number): number;
  /** Whether it may change anything in a rectangle. Without it, the bbox decides. */
  touches?(minX: number, minZ: number, maxX: number, maxZ: number): boolean;
}

/** Whether a point is in a convex piece, seen from above. */
export function inPiece(piece: [x: number, z: number][], x: number, z: number): boolean {
  let left = false, right = false;
  for (let i = 0; i < piece.length; i++) {
    const [ax, az] = piece[i], [bx, bz] = piece[(i + 1) % piece.length];
    const side = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    if (side > 0) left = true; else if (side < 0) right = true;
  }
  return !(left && right);
}

/** The mesh's grid under a cover, and the grid heightAt interpolates on there. Divides STEP, so it stays inside the 10 m triangles. */
export const COVER_CELL = 2.5;
/** The same along embankments and cuttings (TN-55), where a road's edge is 1 m from the top of a slope. */
export const FINE_CELL = 1.25;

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
  /** The bare terrain, without tunnel covers and earthworks. */
  groundAt(x: number, z: number): number;
  /** Replaces the covers a tile brings. They may overhang its neighbours. */
  setCovers(tx: number, ty: number, covers: Cover[]): void;
  /** Replaces the earthworks a tile lists (TN-55). Tiles share the ones on their borders: each counts once, while any tile lists it. */
  setEarthworks(tx: number, ty: number, earthworks: Earthwork[]): void;
  /** The covers of every tile that touch a rectangle, earthworks included. */
  coversIn(minX: number, minZ: number, maxX: number, maxZ: number): Cover[];
  /**
   * The terrain's normal at a point: the post normals interpolated on the same triangle as heightAt, which is what the
   * mesh's own vertex normals give on screen. (0, 1, 0) when off or where no tile is loaded.
   */
  normalAt(x: number, z: number, out: NormalOut, side?: { x: number; z: number }): NormalOut;
  /** Frees the normals kept while a tile was built: driving asks for heights only. */
  trim(): void;
}

/** Posts as meters above the datum. Shared posts come out identical in both tiles: (base*100 + cm) / 100. */
export function decodeHeights({ base, cm }: TileHeights, datum: number): Float32Array {
  const bytes = Uint8Array.from(atob(cm), c => c.charCodeAt(0));
  const raw = new Int16Array(bytes.buffer); // little-endian, as every browser runs
  return Float32Array.from(raw, v => (base * 100 + v) / 100 - datum);
}

/** A 2.5 m cell under covers: the covers heightAt looks at there and the size of the mesh's cells in it. */
interface CoverCell {
  near: Cover[];
  size: number;
  /** The ground at the cell's corners and, 1.25 m apart, between them, once asked for (NaN until then), by `viewOf` the point asked from. */
  tops: Map<number, Float64Array>;
}

/** A point under covers, with its normals by `viewOf` the point asked from. */
interface CoverPost { near: Cover[]; normals: Map<number, NormalOut> }

/** What a height depends on besides its point: the side of each portal's line `from` is on, and the fills that hold there. -1: too many to tell apart. */
function viewOf(near: Cover[], from: { x: number; z: number }, held: Cover[]): number {
  let view = 0, bits = 0;
  for (const cover of near) {
    for (const p of cover.portals) view |= (from.x - p.x) * p.dx + (from.z - p.z) * p.dz < 0 ? 1 << bits++ : (bits++, 0);
    if (held.length) view |= held.includes(cover) ? 1 << bits++ : (bits++, 0);
  }
  return bits > 30 ? -1 : view * 2 + (held.length ? 1 : 0);
}

/** The height in a cell split south-west to north-east, at (u, v) in it, from the heights p(a, b) at its corners. */
function onSplit(u: number, v: number, p: (a: number, b: number) => number): number {
  const sw = p(0, 0), ne = p(1, 1);
  if (u >= v) { const se = p(1, 0); return sw + u * (se - sw) + v * (ne - se); }
  const nw = p(0, 1);
  return sw + v * (nw - sw) + u * (ne - nw);
}

/** `datum` is the town's lowest ground in meters above sea level; it becomes y = 0. `size` is the tile size in meters. */
export function createHeightField(datum: number, size: number): HeightField {
  const tiles = new Map<string, Float32Array>();
  const coversOf = new Map<string, Cover[]>();
  const worksOf = new Map<string, string[]>(); // tile -> ids
  const works = new Map<string, { cover: Cover; uses: number }>(); // by id
  let covers: Cover[] = []; // of all tiles
  let index = new Map<number, Cover[]>(); // 10 m cell -> the covers that touch it, filled as cells are asked for
  let cells = new Map<number, CoverCell>(); // the same for the 2.5 m cells heightAt reads, with the heights it worked out there
  let coverPosts = new Map<number, Map<number, CoverPost>>(); // and for single points, by x and z, with their normals
  let enabled = false;

  /** The posts and the fractional post position of a point. A point in a tile that isn't loaded is read from a loaded
   *  neighbour's ring (10 m around its tile), which holds the very same values: a road or river that overhangs a tile's
   *  border by its half width is draped right even before the next tile arrives. */
  let h: Float32Array | undefined, fx = 0, fy = 0;
  let lastPosts: Float32Array | undefined, lastTx = 0, lastTy = 0; // the tile the last point was in: the next one usually is too
  function locate(x: number, north: number): boolean {
    const tx = Math.floor(x / size), ty = Math.floor(north / size);
    if (!lastPosts || tx !== lastTx || ty !== lastTy) {
      lastPosts = tiles.get(`${tx},${ty}`);
      lastTx = tx; lastTy = ty;
    }
    h = lastPosts;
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
    const reaches = (c: Cover, x0: number, z0: number, x1: number, z1: number) =>
      c.bbox[0] <= x1 && c.bbox[2] >= x0 && c.bbox[1] <= z1 && c.bbox[3] >= z0 && (!c.touches || c.touches(x0, z0, x1, z1));
    const i = Math.floor(minX / STEP), j = Math.floor(minZ / STEP);
    if (maxX > (i + 1) * STEP || maxZ > (j + 1) * STEP) return covers.filter(c => reaches(c, minX, minZ, maxX, maxZ));
    const key = (i + 0x8000) * 0x10000 + (j + 0x8000);
    let near = index.get(key);
    if (!near) index.set(key, near = covers.filter(c => reaches(c, i * STEP, j * STEP, (i + 1) * STEP, (j + 1) * STEP)));
    return near.length ? near.filter(c => reaches(c, minX, minZ, maxX, maxZ)) : near;
  }

  /** The higher of the ground and the covers, exactly at a point, then the lower of that and the cuts, unless a fill holds them off. */
  function topAt(x: number, z: number, near: Cover[], side: { x: number; z: number } | undefined, held: Cover[]): number {
    let top = groundAt(x, z);
    for (const cover of near) if (cover.lid) top = Math.min(top, cover.lid(x, z, side));
    for (const cover of near) if (!cover.cut) top = Math.max(top, cover.at(x, z, side));
    let low = top;
    for (const cover of near) if (cover.cut) low = Math.min(low, cover.at(x, z, side));
    if (low === top || !held.length) return low;
    let grip = 0;
    for (const cover of held) grip = Math.max(grip, cover.grip ? cover.grip(x, z) : 1);
    return low + (top - low) * grip;
  }

  /** The fills whose core a point is on, if there is a cut for them to hold off. */
  const holdersAt = (x: number, z: number, near: Cover[]) =>
    near.some(c => c.cut) ? near.filter(c => c.holds?.some(piece => inPiece(piece, x, z))) : [];

  /** Forgets everything worked out from the covers and the posts. */
  function forget(): void {
    index = new Map();
    cells = new Map();
    coverPosts = new Map();
    lastPosts = undefined;
  }

  /** The 2.5 m cell whose south-west corner is (x0, n0). Roads, surfaces and the terrain ask for the same ones over and over. */
  function cellAt(x0: number, n0: number): CoverCell {
    const key = (x0 / COVER_CELL + 0x8000) * 0x10000 + (n0 / COVER_CELL + 0x8000);
    let cell = cells.get(key);
    if (!cell) {
      const near = coversIn(x0, -n0 - COVER_CELL, x0 + COVER_CELL, -n0);
      cells.set(key, cell = { near, size: near.some(c => c.fine) ? FINE_CELL : COVER_CELL, tops: new Map() });
    }
    return cell;
  }

  function changeCovers(key: string, next: Cover[]): void {
    if (next.length) coversOf.set(key, next); else coversOf.delete(key);
    collect();
  }

  function collect(): void {
    covers = [...[...coversOf.values()].flat(), ...[...works.values()].map(w => w.cover)];
    forget();
  }

  function setEarthworks(tx: number, ty: number, list: Earthwork[]): void {
    const key = `${tx},${ty}`, before = worksOf.get(key) ?? [];
    if (!before.length && !list.length) return;
    for (const e of list) {
      const known = works.get(e.id);
      if (known) known.uses++;
      else works.set(e.id, { cover: earthworkCover(e, datum, groundAt), uses: 1 });
    }
    for (const id of before) {
      const known = works.get(id);
      if (known && --known.uses === 0) works.delete(id);
    }
    if (list.length) worksOf.set(key, list.map(e => e.id)); else worksOf.delete(key);
    collect();
  }

  /** Which side of the portals a point without a hint reads: its own, where a hair inside the line still counts as outside. */
  function ownSide(x: number, z: number, near: Cover[]): { x: number; z: number } {
    for (const { portals } of near) {
      for (const p of portals) {
        const along = (x - p.x) * p.dx + (z - p.z) * p.dz;
        if (Math.abs(along) < 0.05 && Math.abs((x - p.x) * p.dz - (z - p.z) * p.dx) <= p.reach) {
          const out = p.abutment ? 0.1 : -0.1; // onto the fill, or out of the tunnel
          return { x: x + p.dx * out, z: z + p.dz * out };
        }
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
    setEnabled(on) { enabled = on; forget(); },
    add(tx, ty, heights) {
      tiles.set(`${tx},${ty}`, decodeHeights(heights, datum));
      forget();
    },
    posts: (tx, ty) => tiles.get(`${tx},${ty}`),
    remove(tx, ty) {
      tiles.delete(`${tx},${ty}`);
      changeCovers(`${tx},${ty}`, []);
      setEarthworks(tx, ty, []);
    },
    setCovers(tx, ty, next) { changeCovers(`${tx},${ty}`, next); },
    trim() { coverPosts = new Map(); },
    setEarthworks,
    coversIn,
    groundAt,
    heightAt(x, z, side) {
      if (!enabled || !covers.length) return groundAt(x, z);
      const north = -z;
      let x0 = Math.floor(x / COVER_CELL) * COVER_CELL, n0 = Math.floor(north / COVER_CELL) * COVER_CELL;
      const { near, size: cell, tops } = cellAt(x0, n0);
      if (!near.length) return groundAt(x, z);
      // On the mesh's own triangle: a 2.5 m cell split south-west to north-east, its corners read from one side of a portal.
      const from = side ?? ownSide(x, z, near);
      const ramp = rampAt(from.x, from.z, near);
      if (ramp) { const { y0, gx, gz } = planeOf(ramp); return y0 + gx * x + gz * z; }
      const cx = x0, cn = n0;
      if (cell !== COVER_CELL) { x0 = Math.floor(x / cell) * cell; n0 = Math.floor(north / cell) * cell; }
      const held = holdersAt(from.x, from.z, near);
      const u = (x - x0) / cell, v = (north - n0) / cell;
      const view = viewOf(near, from, held);
      if (view < 0) return onSplit(u, v, (a, b) => topAt(x0 + a * cell, -(n0 + b * cell), near, from, held));
      let known = tops.get(view);
      if (!known) tops.set(view, known = new Float64Array(9).fill(NaN));
      const heights = known;
      return onSplit(u, v, (a, b) => { // each corner is worked out once per view
        const px = x0 + a * cell, pn = n0 + b * cell, k = (px - cx) / FINE_CELL + 3 * (pn - cn) / FINE_CELL;
        const height = heights[k];
        return height === height ? height : (heights[k] = topAt(px, -pn, near, from, held)); // NaN: not worked out yet
      });
    },
    normalAt(x, z, out, side) {
      let post: CoverPost | undefined, view = -1;
      if (covers.length) { // every piece that meets at a point asks for it: it keeps what was worked out
        let column = coverPosts.get(x);
        if (!column) coverPosts.set(x, column = new Map());
        post = column.get(z);
        if (!post) column.set(z, post = { near: coversIn(x - 0.5, z - 0.5, x + 0.5, z + 0.5), normals: new Map() });
      }
      if (post?.near.length) {
        const { near } = post;
        const from = side ?? ownSide(x, z, near);
        const ramp = rampAt(from.x, from.z, near);
        if (ramp) {
          const { gx, gz } = planeOf(ramp), length = Math.hypot(gx, 1, gz);
          out.x = -gx / length; out.y = 1 / length; out.z = -gz / length;
          return out;
        }
        const held = holdersAt(from.x, from.z, near);
        view = viewOf(near, from, held);
        const known = view < 0 ? undefined : post.normals.get(view);
        if (known) { out.x = known.x; out.y = known.y; out.z = known.z; return out; }
        if (Math.abs(topAt(x, z, near, from, held) - groundAt(x, z)) > 1e-6) {
          const dx = topAt(x + 0.5, z, near, from, held) - topAt(x - 0.5, z, near, from, held);
          const dz = topAt(x, z + 0.5, near, from, held) - topAt(x, z - 0.5, near, from, held);
          const length = Math.hypot(dx, 1, dz);
          out.x = -dx / length; out.y = 1 / length; out.z = -dz / length;
          if (view >= 0) post.normals.set(view, { x: out.x, y: out.y, z: out.z });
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
      if (view >= 0) post!.normals.set(view, { x: out.x, y: out.y, z: out.z });
      return out;
    },
  };
}
