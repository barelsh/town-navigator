import type { SurfaceKind } from '@town-navigator/shared';
import type * as THREE from 'three';

export type SurfaceFamily = 'natural' | 'paved' | 'water';
export interface SurfaceStyle { color: number; rank: number; family: SurfaceFamily }

/** Every flat ground layer lies here; the draw order, not the height, decides what's on top. */
export const SURFACE_Y = 0.01;
/** The earth plane draws first. Everything else in the scene keeps renderOrder 0, so it draws after. */
export const GROUND_ORDER = -100;
export const surfaceOrder = (rank: number, family: SurfaceFamily) => -90 + rank * 2 + (family === 'paved' ? 1 : 0);

export const SURFACE_STYLES: Record<SurfaceKind, SurfaceStyle> = {
  farmland: { color: 0xa39a62, rank: 0, family: 'natural' },
  meadow: { color: 0xb0a865, rank: 1, family: 'natural' },
  scrub: { color: 0x8c8a52, rank: 1, family: 'natural' },
  orchard: { color: 0x9c8a5e, rank: 1, family: 'natural' },
  construction: { color: 0xa07a50, rank: 1, family: 'paved' },
  quarry: { color: 0xd2c6a8, rank: 1, family: 'paved' },
  paved: { color: 0xbab6ad, rank: 1, family: 'paved' },
  forest: { color: 0x5b7d3a, rank: 2, family: 'natural' },
  cemetery: { color: 0x8f9a83, rank: 2, family: 'natural' },
  grass: { color: 0x6fae4f, rank: 3, family: 'natural' }, // TN-30's grass green
  pitch: { color: 0x4e9e3e, rank: 4, family: 'natural' },
  playground: { color: 0xd9b98a, rank: 4, family: 'paved' },
  track: { color: 0xb5553f, rank: 4, family: 'paved' },
  parking: { color: 0x73777c, rank: 5, family: 'paved' }, // lighter than ASPHALT 0x3b3f46
  water: { color: 0x3f86b5, rank: 6, family: 'water' }, // drawn by TN-43
  pool: { color: 0x4fc3e0, rank: 7, family: 'water' },
};

/**
 * Ground layers pull toward the camera in the depth test, so a layer draped on the terrain wins against the terrain
 * under it. They don't write depth, so the pull only matters against what is already there. No visible effect when flat.
 */
export const GROUND_POLYGON_OFFSET = { factor: -2, units: -4 };
export function offsetGroundLayer<T extends THREE.Material>(material: T): T {
  material.polygonOffset = true;
  material.polygonOffsetFactor = GROUND_POLYGON_OFFSET.factor;
  material.polygonOffsetUnits = GROUND_POLYGON_OFFSET.units;
  return material;
}
