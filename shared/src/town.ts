// Types shared by the client and server. Import with `import type` only:
// this package has no runtime code.

import type { Feature, FeatureCollection, Geometry, LineString, MultiPolygon, Point, Polygon } from 'geojson';

/** OpenStreetMap tags of a feature, such as `highway`, `building` or `name`. */
export type TownProperties = Record<string, string | undefined>;

export type TownFeature = Feature<Geometry, TownProperties>;
export type BuildingFeature = Feature<Polygon, TownProperties>;
export type RoadFeature = Feature<LineString, TownProperties> & {
  /** OSM node ids, 1:1 with the coordinates. Backend town file only: tiles strip it. */
  osm?: { nodes: number[] };
};

/**
 * `@grade` (TN-51), stamped by the tiler on every piece of a bridge or tunnel when the town has heights:
 * "<h0> <h1> <L> <s0> <dir>", the ground heights above sea level at the two ends of the chain of connected bridge or
 * tunnel ways, the chain's length, the piece's distance along the chain at its first coordinate, and +1 or -1 when the
 * piece's coordinates run with or against the chain. The deck runs straight between the two ends.
 */

/**
 * `@lift` (TN-55), stamped by the tiler on the pieces of a bridge that moves: "<d0> <dz0> <d1> <dz1> …", how many meters its
 * deck rises over the straight grade (negative: sinks) at distances along the piece's own coordinates, straight between them.
 */

/**
 * `@passage` (TN-60), stamped by the tiler on a tunnel way that is really an opening through a building, and on that
 * building. On the way it is the building's id. On the building it is "<half> <clear> x0 y0 x1 y1 …": half the opening's
 * width, its clear height (meters), and the way's points, [x east, y north].
 */

/** What an area is, stamped as `@surface` by the normalizer (TN-41). */
export type SurfaceKind = 'grass' | 'pitch' | 'meadow' | 'scrub' | 'forest' | 'orchard' | 'farmland' | 'cemetery'
  | 'playground' | 'track' | 'parking' | 'paved' | 'construction' | 'quarry' | 'water' | 'pool';

/**
 * A ground area; pieces cut at tile borders carry `part`. A playground also carries `@playset` (TN-47), the
 * string "x,y,radius,angle" of its largest inscribed circle (meters, [x east, y north]) and the angle of its
 * longest edge in radians. Every piece of a cut playground carries it.
 */
export type SurfaceFeature = Feature<Polygon | MultiPolygon, TownProperties & { '@surface': SurfaceKind }>;
export type WaterwayFeature = Feature<LineString, TownProperties & { waterway: string }>;
export type TreeFeature = Feature<Point | LineString, TownProperties & { natural: 'tree' | 'tree_row' }>;

export type TownBounds = [minX: number, minY: number, maxX: number, maxY: number];

/** A normalized town: positions are [x east, y north] in meters around `origin`. */
export interface Town extends Omit<FeatureCollection<Geometry, TownProperties>, 'bbox'> {
  units: 'meters';
  origin: { lon: number; lat: number };
  bbox: TownBounds;
  /** Turn restrictions from the OSM export. Backend town file only: tiles strip it. */
  osm?: { restrictions: OsmRestriction[] };
}

/** An OSM `type=restriction` relation, kept for routing (IDEA-3). */
export interface OsmRestriction {
  id: number;
  tags: Record<string, string>;
  members: { type: 'node' | 'way' | 'relation'; ref: number; role: string }[];
}

export type JunctionControl = 'traffic_signals' | 'stop' | 'give_way' | 'mini_roundabout' | 'turning_circle';

/** One direction a road leaves a junction in. */
export interface JunctionBranch {
  /** Unit vector from the node toward the next vertex, [x east, y north], 3 decimals. */
  dx: number;
  dy: number;
  highway: string;
  lanes?: string;
  name?: string;
  /** 'out': traffic may only leave along it; 'in': one-way toward the junction, arriving only. */
  flow: 'both' | 'out' | 'in';
}

/** A drivable road node where 3+ branches meet, or where a road ends. */
export interface Junction {
  /** OSM node id; null when the town has no node ids (coordinate fallback). */
  id: number | null;
  /** Meters, same space as the features. */
  x: number;
  y: number;
  kind: 'junction' | 'dead_end';
  control?: JunctionControl;
  /** Dead ends have one. */
  branches: JunctionBranch[];
}

/** One written tile, as listed in a town's tile index. */
export interface TileEntry {
  tx: number;
  ty: number;
  file: string;
  buildings: number;
  roads: number;
  other: number;
  /** Missing in indexes written before TN-33. */
  junctions?: number;
  /** Missing in indexes written before TN-41. */
  surfaces?: number;
  water?: number;
  trees?: number;
  /** Lowest and highest ground inside the tile, meters above sea level. Only when the town has heights (TN-48). */
  minHeight?: number;
  maxHeight?: number;
  bytes: number;
}

/**
 * A tile's ground heights: (posts × posts) samples every `step` meters, starting one step south-west of
 * the tile's corner, so there is a 1-post ring around the tile for edge normals. A 500 m tile has 53.
 * Neighbouring tiles hold identical values for the posts they share.
 */
export interface TileHeights {
  step: number;
  posts: number;
  /** Meters above sea level that `cm` counts from. */
  base: number;
  /** Base64 of Int16 little-endian centimeters above `base`, rows from south to north, each row west to east.
   *  Decode a post as (base * 100 + cm) / 100, so shared posts come out identical in both tiles. */
  cm: string;
  /** Base64 of a bitmask over the tile's CELLS × CELLS cells (rows south to north, each west to east,
   *  bit i of byte i >> 3 is cell i). A set bit is a cliff cell drawn as rock. Absent when none. */
  rock?: string;
}

/**
 * An embankment or a cutting along a stretch of a way (TN-55). On its axis the ground is at `h` plus (fill) or minus (cut)
 * `dz`; that level is `core` meters wide to each side, then slopes 1 m per 1.5 m until it meets the ground. A fill's core also
 * holds its height against every cutting, so a cutting never undermines the road behind a bridge: its `dz` may then be 0.
 */
export interface Earthwork {
  /** "fill:way/<id>" or "cut:way/<id>", with "#<n>" for a way's further stretches. The same in every tile that lists it. */
  id: string;
  mode: 'fill' | 'cut';
  /** The axis, [x east, y north] in town meters. */
  path: [number, number][];
  /** Per point of `path`: the ground's height above sea level there, and the meters it is moved by, never negative. */
  h: number[];
  dz: number[];
  /** Half width of the flat top or floor: the road's half width plus a 1 m shoulder. */
  core: number;
  /** Nothing further than this from the axis is changed. */
  reach: number;
  /** Fills only: whether the hold against cuttings fades out toward the first and the last point, or goes on in the next way's. */
  fade?: [start: boolean, end: boolean];
  /** Where it stops in a vertical face: [x, y, dx, dy, half width of the face]. A fill stops at the bridge ends it leads to, (dx, dy)
   *  away from the bridge; a cut stops at the portals of path tunnels (TN-61), (dx, dy) out of the tunnel. */
  ends?: [number, number, number, number, number][];
}

/** data/tiles/<town>/<town>_index.json: the town's grid and the tiles that have content. */
export interface TileIndex {
  town: string;
  source: string;
  units: 'meters';
  origin: { lon: number; lat: number };
  bbox: TownBounds;
  tileSize: number;
  grid: { minTx: number; maxTx: number; minTy: number; maxTy: number };
  /** Present when the tiles carry heights (TN-48): the DEM and the town's ground range above sea level. */
  heights?: { source: string; step: number; min: number; max: number };
  tiles: TileEntry[];
}

/** One tile: a Town holding only the tile's features, plus its grid position. */
export interface TownTile extends Town {
  tile: { tx: number; ty: number; size: number; bounds: TownBounds };
  /** Missing in tiles written before TN-33. */
  junctions?: Junction[];
  /** Missing in tiles written before TN-48, or when the DEM wasn't fetched. */
  heights?: TileHeights;
  /** Every earthwork that touches the tile, whole. Missing without heights or bridges to make room under. */
  earthworks?: Earthwork[];
}

export interface ApiError {
  message: string;
}

export type * from './route.ts';
