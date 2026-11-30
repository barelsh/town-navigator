import type { SurfaceKind, TownProperties } from '@town-navigator/shared';

export type TreeModel = 'broadleaf' | 'pine' | 'cypress' | 'palm' | 'olive' | 'bush';

/** Most trees one tile plants; the ones with the lowest keep-number stay. */
export const MAX_TREES_PER_TILE = 2000;
/**
 * Meters of the grid the cap and the instanced meshes follow: the default tile size, so a tile chunk and
 * the whole town plant the same trees, and the whole town's trees still cull in tile-sized groups.
 */
export const TREE_CELL = 500;
/** Meters of the blocks a chunk's trees are instanced in, so the camera and the sun's shadow pass cull them. */
export const TREE_BLOCK = 250;
export const ROAD_CLEARANCE = 2;       // meters past a road's edge
export const BUILDING_CLEARANCE = 1.5; // meters from a building's walls
export const STREAM_CLEARANCE = 0.5;   // meters past a stream's water
export const TREE_ROW_SPACING = 8;     // meters between trees along natural=tree_row

/** Scale range of each model (the models are built at their natural size). */
export const TREE_SIZES: Record<TreeModel, [min: number, max: number]> = {
  broadleaf: [0.8, 1.3],
  pine: [0.8, 1.4],
  cypress: [0.8, 1.25],
  palm: [0.9, 1.3],
  olive: [0.8, 1.2],
  bush: [0.6, 1.4],
};

/** Surfaces that never get trees, and that keep trees out of the surface under them. */
export const NO_TREES = new Set<SurfaceKind>(['pitch', 'track', 'playground', 'parking', 'paved', 'water', 'pool']);

/** One tree per `every` m² on a jittered grid, or a `grid` m grid with a small jitter; `mix` is [model, share][]. */
export interface PlantingPlan {
  every?: number;
  grid?: number;
  mix: [TreeModel, number][];
}

const PLANTING: Partial<Record<SurfaceKind, PlantingPlan>> = {
  forest: { every: 40, mix: [['pine', 0.6], ['broadleaf', 0.3], ['cypress', 0.1]] },
  scrub: { every: 120, mix: [['bush', 0.7], ['broadleaf', 0.3]] },
  orchard: { grid: 6, mix: [['olive', 1]] },
  cemetery: { every: 200, mix: [['cypress', 1]] },
  meadow: { every: 1500, mix: [['bush', 1]] },
};
const PARK_PLAN: PlantingPlan = { every: 150, mix: [['broadleaf', 0.45], ['palm', 0.2], ['pine', 0.2], ['cypress', 0.15]] };

/** The planting plan of an area's tags, or undefined when nothing grows there. Lawns (landuse=grass, dog parks) stay bare. */
export function planOf(tags: TownProperties): PlantingPlan | undefined {
  const kind = tags['@surface'] as SurfaceKind | undefined;
  if (!kind) return undefined;
  if (kind === 'grass') return tags.leisure === 'park' || tags.leisure === 'garden' ? PARK_PLAN : undefined;
  return Object.hasOwn(PLANTING, kind) ? PLANTING[kind] : undefined;
}

/** The model a random number in [0, 1) picks from a mix. */
export function pickModel(mix: [TreeModel, number][], r: number): TreeModel {
  let total = 0;
  for (const [model, share] of mix) {
    total += share;
    if (r < total) return model;
  }
  return mix[mix.length - 1][0];
}
