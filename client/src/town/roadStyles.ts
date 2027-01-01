import type { TownProperties } from '@town-navigator/shared';

export const MIN_DRIVABLE_LAYER = 3; // service roads and above; excludes tracks and paths

const LANE_WIDTH = 3.5;

export const CONCRETE = 0xa9a9a4;
const ASPHALT = 0x3b3f46, PAVERS = 0x8f8a80, DIRT = 0x9a7b54;
const FOOTPATH = 0xc9c4b8, CYCLE_LANE = 0xa8584a;

/** Every road color in a fixed order, so a (layer, color) pair always gets the same surface height. */
export const ROAD_COLORS = [ASPHALT, CONCRETE, PAVERS, DIRT, CYCLE_LANE, FOOTPATH] as const;
export const ROAD_RANKS = 8 * ROAD_COLORS.length; // layers 0-7

export function roadRank({ layer, color }: Pick<RoadStyle, 'layer' | 'color'>): number {
  const index = ROAD_COLORS.indexOf(color as (typeof ROAD_COLORS)[number]);
  return layer * ROAD_COLORS.length + (index < 0 ? 0 : index);
}

const ROAD_BASE_Y = 0.05;
export const ROAD_RANK_GAP = 0.004; // meters; fixed per (layer, color) so tiles line up

/** Height of the center lines, above every road surface. */
export const ROAD_LINE_Y = ROAD_BASE_Y + ROAD_RANKS * ROAD_RANK_GAP;

/** A road surface's height above the ground or deck under it. */
export const roadSurfaceY = (style: Pick<RoadStyle, 'layer' | 'color'>): number => ROAD_BASE_Y + roadRank(style) * ROAD_RANK_GAP;

export interface RoadStyle {
  width: number; // meters
  color: number;
  layer: number; // higher layers draw on top where roads meet
  line: boolean; // center line
}

// Types not listed here (e.g. proposed roads) are not drawn.
const ROAD_STYLES: Record<string, Omit<RoadStyle, 'line'> & { line?: boolean } | undefined> = {
  motorway:       { width: 12,  color: ASPHALT,    layer: 7, line: true },
  trunk:          { width: 11,  color: ASPHALT,    layer: 7, line: true },
  primary:        { width: 10,  color: ASPHALT,    layer: 7, line: true },
  secondary:      { width: 9,   color: ASPHALT,    layer: 6, line: true },
  tertiary:       { width: 8,   color: ASPHALT,    layer: 6, line: true },
  trunk_link:     { width: 5.5, color: ASPHALT,    layer: 5 },
  primary_link:   { width: 5.5, color: ASPHALT,    layer: 5 },
  secondary_link: { width: 5.5, color: ASPHALT,    layer: 5 },
  tertiary_link:  { width: 5.5, color: ASPHALT,    layer: 5 },
  residential:    { width: 6.5, color: ASPHALT,    layer: 4, line: true },
  unclassified:   { width: 6,   color: ASPHALT,    layer: 4, line: true },
  road:           { width: 6,   color: ASPHALT,    layer: 4, line: true },
  living_street:  { width: 5,   color: ASPHALT,    layer: 4 },
  service:        { width: 4,   color: ASPHALT,    layer: 3 },
  track:          { width: 3,   color: DIRT,       layer: 2 },
  cycleway:       { width: 2.5, color: CYCLE_LANE, layer: 1 },
  pedestrian:     { width: 4,   color: FOOTPATH,   layer: 0 },
  footway:        { width: 2,   color: FOOTPATH,   layer: 0 },
  steps:          { width: 2,   color: FOOTPATH,   layer: 0 },
  path:           { width: 1.5, color: FOOTPATH,   layer: 0 },
};

const SURFACE_COLORS: Record<string, number | undefined> = {
  asphalt: ASPHALT, concrete: CONCRETE, paving_stones: PAVERS, sett: PAVERS, ground: DIRT, unpaved: DIRT,
};

/**
 * Which way traffic may run along a road drawn from a to b: 1 for a to b only (oneway=yes, 1 or true, and
 * roundabouts), -1 for b to a only (oneway=-1), 0 for both. Keep in sync with buildJunctions in data/scripts/tile_town.js.
 */
export function onewayOf({ oneway, junction }: TownProperties): 0 | 1 | -1 {
  if (oneway === '-1') return -1;
  return oneway === 'yes' || oneway === '1' || oneway === 'true' || junction === 'roundabout' ? 1 : 0;
}

export function roadStyle({ highway, lanes, surface }: TownProperties): RoadStyle | null {
  const style = ROAD_STYLES[highway ?? ''];
  if (!style) return null;
  const laneCount = parseInt(lanes ?? '', 10);
  return {
    ...style,
    width: laneCount > 0 ? laneCount * LANE_WIDTH : style.width,
    color: SURFACE_COLORS[surface ?? ''] ?? style.color,
    line: Boolean(style.line) && laneCount !== 1,
  };
}

/** The gray of a bridge's side face (TN-51). */
export const BRIDGE_SIDE_COLOR = 0x8a8f96;

/** A bridge or tunnel's grade, stamped by the tiler as `@grade` (data/scripts/grade.js). */
export interface Grade {
  /** The deck's height above sea level at the chain's first and last point, meters: the ground there, or a joint's height. */
  h0: number;
  h1: number;
  /** The chain's length. */
  L: number;
  /** Distance along the chain at the piece's first coordinate. */
  s0: number;
  /** +1 when the piece's coordinates run with the chain, -1 against it. */
  dir: 1 | -1;
  /** Where other bridges join it: distance along the chain and the deck's height, in order. */
  joints: [s: number, h: number][];
}

/** 'bridge' or 'tunnel' for a way's tags, or null. Any value but "no" counts, a bridge first. A passage through a
 * building (`@passage`, TN-60) is neither. */
export function gradeKindOf(tags: TownProperties): 'bridge' | 'tunnel' | null {
  if (tags['@passage']) return null;
  if (tags.bridge && tags.bridge !== 'no') return 'bridge';
  if (tags.tunnel && tags.tunnel !== 'no') return 'tunnel';
  return null;
}

/** The piece's grade, or null when it has none or it is malformed. */
export function gradeOf(tags: TownProperties): Grade | null {
  const value = (tags as Record<string, unknown>)['@grade'];
  if (typeof value !== 'string') return null;
  const [h0, h1, L, s0, dir, ...rest] = value.trim().split(/\s+/).map(Number);
  if (![h0, h1, L, s0, ...rest].every(Number.isFinite) || (dir !== 1 && dir !== -1) || !(L > 0) || rest.length % 2) return null;
  return { h0, h1, L, s0, dir, joints: Array.from({ length: rest.length / 2 }, (_, i): [number, number] => [rest[2 * i], rest[2 * i + 1]]) };
}

/** The deck's height above sea level `d` meters along the piece: straight between the chain's ends and the joints on it. */
export function deckAt({ h0, h1, L, s0, dir, joints }: Grade, d: number): number {
  const s = s0 + dir * d;
  let from: [number, number] = [0, h0];
  for (const to of [...joints, [L, h1] as [number, number]]) {
    if (s <= to[0]) return to[0] === from[0] ? to[1] : from[1] + (to[1] - from[1]) * Math.max(0, (s - from[0]) / (to[0] - from[0]));
    from = to;
  }
  return h1;
}

/** Whether the point `d` meters along the piece is an end of the whole bridge: an end of its chain where no other bridge joins. */
export function isBridgeEnd({ L, s0, dir, joints }: Grade, d: number): boolean {
  const s = s0 + dir * d;
  return (s < 0.1 || s > L - 0.1) && !joints.some(([at]) => Math.abs(at - s) < 0.1);
}

/** How far a bridge piece's deck rises over its straight grade: [meters along the piece, meters up], stamped as `@lift` (TN-55). */
export type Lift = [d: number, dz: number][];

/** The piece's lift, or null when it has none or it is malformed. */
export function liftOf(tags: TownProperties): Lift | null {
  const value = (tags as Record<string, unknown>)['@lift'];
  if (typeof value !== 'string') return null;
  const numbers = value.trim().split(/\s+/).map(Number);
  if (numbers.length < 4 || numbers.length % 2 || !numbers.every(Number.isFinite)) return null;
  return Array.from({ length: numbers.length / 2 }, (_, i): [number, number] => [numbers[2 * i], numbers[2 * i + 1]]);
}

/** The lift `d` meters along the piece, straight between its points. */
export function liftAt(lift: Lift, d: number): number {
  let i = 1;
  while (i < lift.length - 1 && lift[i][0] < d) i++;
  const [d0, z0] = lift[i - 1], [d1, z1] = lift[i];
  return z0 + (z1 - z0) * (d1 === d0 ? 0 : Math.min(Math.max((d - d0) / (d1 - d0), 0), 1));
}
