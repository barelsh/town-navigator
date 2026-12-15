import type { TileHeights } from '@town-navigator/shared';

export interface Raster {
  width: number;
  height: number;
  /** Row-major from the north-west post, rows going south. */
  data: Float32Array;
  dx: number;
  dy: number;
  nodata: number | null;
  /** Position of post (0, 0). */
  lon0: number;
  lat0: number;
}

export interface Dem {
  heightAt(lon: number, lat: number): number;
  post(gi: number, gj: number): number;
}

export interface Origin { lon: number; lat: number }

export const DEM_DIR: string;
export const DEM_MARGIN: number;
export const SOURCE: string;
export const STEP: number;
export const RING: number;
export const M_LAT: number;
export function readCog(buffer: Buffer): Raster;
export function openDem(rasters: Raster[]): Dem;
export function openTownDem(origin: Origin, bbox: number[], margin: number, dir?: string): { dem: Dem | null; missing: string[] };
export function toLonLat(origin: Origin, x: number, y: number): [lon: number, lat: number];
export function toTownMeters(origin: Origin, lon: number, lat: number): [x: number, y: number];
export function cellsFor(origin: Origin, bbox: number[], margin: number): string[];
export function cellName(lat: number, lon: number): string;
export function cellFile(cell: string): string;
export function bakeHeights(dem: Dem, origin: Origin, corner: [minX: number, minY: number], size: number): { posts: number; values: Float64Array };
export function encodeHeights(posts: number, values: ArrayLike<number>): TileHeights;
export function decodeHeights(heights: Pick<TileHeights, 'posts' | 'base' | 'cm'>): Float64Array;
export function innerRange(posts: number, values: ArrayLike<number>): { min: number; max: number };
export function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number;
