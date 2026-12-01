// Converts raw.geojson (WGS84 lon/lat) into town_meters.geojson: the same
// features with [x east, y north] positions in meters around the town center.
//
// The input is either an overpass-turbo GeoJSON export, or raw Overpass OSM
// JSON (an `elements` array, e.g. raw_<town>.osm.json). OSM JSON is converted
// with osmtogeojson and keeps what GeoJSON drops, for the backend only: road
// node ids (`osm.nodes`), tagged nodes as Point features and turn restrictions
// (`osm.restrictions` on the collection).
//
// Uses an equirectangular projection, which is accurate to under a meter at
// town scale. The output keeps the GeoJSON structure, but RFC 7946 requires
// lon/lat positions, so map tools will misplace it.

const fs = require('fs');
const path = require('path');
const osmtogeojson = require('osmtogeojson');
const { clipPolygon, clipLine } = require('./clip.js');
const { bestAnchor } = require('./playset.js');
const { surfaceKindOf, WATERWAY_TYPES } = require('./surfaceRules.js');

const DATA_DIR = path.join(__dirname, '..');
const DEFAULT_INPUT = 'raw.geojson';

// Same rule as VALID_TOWN_ID in server/src/services/townStore.ts and tile_town.js.
const VALID_TOWN_ID = /^[A-Za-z0-9_-]+$/;

// raw.geojson -> town_meters.geojson, other.geojson -> town_meters_other.geojson,
// other.osm.json -> town_meters_other.geojson. An explicit town id names the output instead.
function outputPathFor(inputPath, townId) {
  const inputName = path.basename(inputPath, path.extname(inputPath)).replace(/\.osm$/, '');
  const defaultName = path.basename(DEFAULT_INPUT, path.extname(DEFAULT_INPUT));
  const name = townId ?? inputName;
  const suffix = name === defaultName ? '' : `_${name}`;
  return path.join(DATA_DIR, `town_meters${suffix}.geojson`);
}

const isArea = (geometry) => geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon';
const isRoadOrBuilding = (p) => Boolean(p.highway || p.building);

// What the town file keeps: roads and buildings as before, the areas that have a surface kind,
// waterway and tree-row lines, and tagged nodes of roads and buildings or trees.
// Dropped: landuse=residential (the default ground), military areas, nature reserves, cliffs, hedges...
function keepFeature(feature, roadNodes) {
  const p = feature.properties ?? {};
  if (isRoadOrBuilding(p)) return true;
  const { type } = feature.geometry ?? {};
  if (isArea(feature.geometry)) return Boolean(surfaceKindOf(p));
  if (type === 'LineString') return WATERWAY_TYPES.has(p.waterway) || p.natural === 'tree_row';
  if (type === 'Point') return roadNodes.has(Number(p['@id'].slice(5))) || p.natural === 'tree';
  return false;
}

// Raw Overpass OSM JSON -> a lon/lat FeatureCollection shaped like an
// overpass-turbo export, plus node ids, tagged-node Points and restrictions.
function fromOverpass(raw) {
  // The export lists some elements twice (once for a road, once for an area), so drop repeats.
  const seen = new Set();
  const elements = raw.elements.filter((e) => {
    const key = `${e.type}/${e.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const duplicates = raw.elements.length - elements.length;
  raw = { ...raw, elements };
  const ways = new Map(elements.filter((e) => e.type === 'way').map((w) => [w.id, w]));
  const tags = new Map(elements.map((e) => [`${e.type}/${e.id}`, e.tags ?? {}]));
  const geo = osmtogeojson(raw);
  const stats = { roadsWithNodes: 0, taggedNodes: 0, restrictions: 0, duplicates, dropped: 0 };

  // Nodes of roads and buildings: their tags (signals, entrances...) are kept, other tagged nodes are not.
  const roadNodes = new Set();
  for (const way of ways.values()) {
    if (way.tags?.highway || way.tags?.building) for (const node of way.nodes) roadNodes.add(node);
  }

  const features = [];
  for (const feature of geo.features) {
    const id = String(feature.id);
    // Restriction relations go to collection.osm instead of becoming features.
    if (id.startsWith('relation/') && tags.get(id)?.type === 'restriction') continue;
    feature.properties = { '@id': id, ...tags.get(id) };
    if (!keepFeature(feature, roadNodes)) {
      stats.dropped++;
      continue;
    }
    const way = id.startsWith('way/') && ways.get(Number(id.slice(4)));
    if (way && feature.geometry?.type === 'LineString') {
      const positions = feature.geometry.coordinates.length;
      if (way.nodes.length !== positions) {
        throw new Error(`${id}: ${way.nodes.length} nodes, ${positions} positions`);
      }
      if (feature.properties.highway) {
        feature.osm = { nodes: way.nodes };
        stats.roadsWithNodes++;
      }
    }
    if (id.startsWith('node/')) stats.taggedNodes++;
    features.push(feature);
  }

  const restrictions = raw.elements
    .filter((e) => e.type === 'relation' && e.tags?.type === 'restriction')
    .map(({ id, tags: relationTags, members }) => ({
      id,
      tags: relationTags,
      members: members.map(({ type, ref, role }) => ({ type, ref, role })),
    }));
  stats.restrictions = restrictions.length;

  return {
    collection: {
      type: 'FeatureCollection',
      generator: raw.generator,
      copyright: raw.osm3s?.copyright,
      timestamp: raw.osm3s?.timestamp_osm_base,
      features,
      osm: { restrictions },
    },
    stats,
  };
}

const EARTH_RADIUS_M = 6378137;
const DEG_TO_RAD = Math.PI / 180;

const round = (value) => Math.round(value * 100) / 100; // 1 cm

// Applies fn to every position, at any coordinate nesting depth.
function mapPositions(coordinates, fn) {
  return typeof coordinates[0] === 'number'
    ? fn(coordinates)
    : coordinates.map((child) => mapPositions(child, fn));
}

function mapGeometry(geometry, fn) {
  if (!geometry) return geometry;
  if (geometry.type === 'GeometryCollection') {
    return { ...geometry, geometries: geometry.geometries.map((g) => mapGeometry(g, fn)) };
  }
  return { ...geometry, coordinates: mapPositions(geometry.coordinates, fn) };
}

function assertLonLat([lon, lat]) {
  if (!(Math.abs(lon) <= 180 && Math.abs(lat) <= 90)) {
    throw new Error(`Position [${lon}, ${lat}] is not lon/lat. Is the input already normalized?`);
  }
}

function createBounds() {
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, count: 0 };
  bounds.add = ([x, y]) => {
    bounds.minX = Math.min(bounds.minX, x);
    bounds.minY = Math.min(bounds.minY, y);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.maxY = Math.max(bounds.maxY, y);
    bounds.count++;
  };
  return bounds;
}

const GROUND_MARGIN = 300; // meters past the roads and buildings that the ground plane covers

// Roads, buildings and their nodes set the town's origin and bbox; areas and waterways never do,
// so a 23 km² military area can't move the town center. Inputs that aren't raw OSM use every feature.
const setsBounds = (feature, selective) => !selective || isRoadOrBuilding(feature.properties ?? {})
  || (feature.geometry?.type === 'Point' && !feature.properties?.natural);

// Drops rings with fewer than 4 positions (open or missing rings of a cut-off multipolygon).
function validPolygons(geometry, stats) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons
    .map((rings) => {
      const kept = rings.filter((ring) => ring.length >= 4);
      stats.brokenRings += rings.length - kept.length;
      return rings[0]?.length >= 4 ? kept : null;
    })
    .filter(Boolean);
}

// Clips an area to the ground. Returns null when nothing is left.
function clipArea(geometry, extent, stats) {
  const pieces = validPolygons(geometry, stats).map((rings) => clipPolygon(rings, extent)).filter(Boolean);
  if (!pieces.length) return null;
  return pieces.length === 1 ? { type: 'Polygon', coordinates: pieces[0] } : { type: 'MultiPolygon', coordinates: pieces };
}

function clipLines(geometry, extent) {
  const pieces = clipLine(geometry.coordinates, extent);
  if (!pieces.length) return null;
  return pieces.length === 1 ? { type: 'LineString', coordinates: pieces[0] } : { type: 'MultiLineString', coordinates: pieces };
}

function normalize(raw, { previousOrigin } = {}) {
  if (raw.type !== 'FeatureCollection' || !Array.isArray(raw.features)) {
    throw new Error('Input is not a GeoJSON FeatureCollection.');
  }

  const selective = Boolean(raw.osm); // raw OSM export: areas and waterways don't set the bounds
  const source = createBounds();
  for (const feature of raw.features) {
    const counts = setsBounds(feature, selective);
    mapGeometry(feature.geometry, (position) => {
      assertLonLat(position);
      if (counts) source.add(position);
      return position;
    });
  }
  if (source.count === 0) throw new Error('Input has no positions.');

  // Reuse the existing origin so saved favorites and start points still match.
  const lon0 = previousOrigin?.lon ?? (source.minX + source.maxX) / 2;
  const lat0 = previousOrigin?.lat ?? (source.minY + source.maxY) / 2;
  const metersPerDegreeLat = DEG_TO_RAD * EARTH_RADIUS_M;
  const metersPerDegreeLon = metersPerDegreeLat * Math.cos(lat0 * DEG_TO_RAD);

  const target = createBounds();
  let counting = true;
  const project = ([lon, lat, ...rest]) => {
    const position = [
      round((lon - lon0) * metersPerDegreeLon),
      round((lat - lat0) * metersPerDegreeLat),
      ...rest,
    ];
    if (counting) target.add(position);
    return position;
  };

  let features = raw.features.map((feature) => {
    counting = setsBounds(feature, selective);
    return { ...feature, geometry: mapGeometry(feature.geometry, project) };
  });

  // Stamp each area's surface kind and clip areas and waterways to the ground (bbox + margin).
  const clipStats = { brokenRings: 0, clipped: 0, outside: 0, kinds: {}, waterways: 0, trees: 0, playsets: 0 };
  const extent = [target.minX - GROUND_MARGIN, target.minY - GROUND_MARGIN, target.maxX + GROUND_MARGIN, target.maxY + GROUND_MARGIN];
  const inside = ([x, y]) => x >= extent[0] && x <= extent[2] && y >= extent[1] && y <= extent[3];
  features = features.flatMap((feature) => {
    const p = feature.properties ?? {};
    const kind = selective && isArea(feature.geometry) && !isRoadOrBuilding(p) ? surfaceKindOf(p) : undefined;
    let geometry = feature.geometry;
    if (kind) {
      geometry = clipArea(geometry, extent, clipStats);
      if (!geometry) {
        clipStats.outside++;
        return [];
      }
      clipStats.kinds[kind] = (clipStats.kinds[kind] ?? 0) + 1;
      const properties = { ...p, '@surface': kind };
      if (kind === 'playground') {
        const anchor = bestAnchor(geometry); // x, y, radius, angle of the playset (TN-47)
        if (anchor) {
          properties['@playset'] = anchor.join(',');
          clipStats.playsets++;
        }
      }
      return [{ ...feature, properties, geometry }];
    }
    if (selective && !isRoadOrBuilding(p) && feature.geometry?.type === 'LineString') {
      geometry = clipLines(geometry, extent);
      if (!geometry) {
        clipStats.outside++;
        return [];
      }
      if (p.natural === 'tree') clipStats.trees++;
      else if (WATERWAY_TYPES.has(p.waterway)) clipStats.waterways++;
      else clipStats.trees++; // tree_row
      return [{ ...feature, geometry }];
    }
    if (selective && p.natural === 'tree' && feature.geometry?.type === 'Point') {
      if (!inside(feature.geometry.coordinates)) {
        clipStats.outside++;
        return [];
      }
      clipStats.trees++;
    }
    return [feature];
  });

  return {
    collection: {
      ...raw,
      units: 'meters',
      origin: { lon: lon0, lat: lat0 },
      bbox: [target.minX, target.minY, target.maxX, target.maxY],
      features,
    },
    pointCount: target.count,
    clipStats: selective ? clipStats : null,
    keptOrigin: Boolean(previousOrigin),
  };
}

function main() {
  // Optional argument: raw file name, relative to the data dir.
  // Optional second argument: the town id of the output, e.g. rosh_haayin.
  const input = path.resolve(DATA_DIR, process.argv[2] ?? DEFAULT_INPUT);
  const townId = process.argv[3];
  if (townId !== undefined && !VALID_TOWN_ID.test(townId)) {
    throw new Error(`Invalid town id "${townId}". Use letters, digits, _ and -.`);
  }
  let raw = JSON.parse(fs.readFileSync(input, 'utf8'));
  let osmStats = null;
  if (Array.isArray(raw.elements)) ({ collection: raw, stats: osmStats } = fromOverpass(raw));
  const output = outputPathFor(input, townId);
  const previousOrigin = fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')).origin : undefined;
  const { collection, pointCount, clipStats, keptOrigin } = normalize(raw, { previousOrigin });
  fs.writeFileSync(output, `${JSON.stringify(collection)}\n`);

  const [minX, minY, maxX, maxY] = collection.bbox;
  console.log(`Features: ${collection.features.length}, points: ${pointCount}`);
  console.log(`${keptOrigin ? 'kept origin' : 'Origin:'} lon ${collection.origin.lon}, lat ${collection.origin.lat}`);
  console.log(`Extent (m): x ${minX} to ${maxX}, y ${minY} to ${maxY}`);
  if (osmStats) {
    const n = (value) => value.toLocaleString('en-US');
    console.log(`Roads with node ids: ${n(osmStats.roadsWithNodes)} · tagged nodes: ${n(osmStats.taggedNodes)} · restrictions: ${n(osmStats.restrictions)}`);
  }
  if (clipStats) {
    const kinds = Object.entries(clipStats.kinds).sort((a, b) => b[1] - a[1]);
    console.log(`Surfaces: ${kinds.reduce((sum, [, n]) => sum + n, 0)} (${kinds.map(([k, n]) => `${n} ${k}`).join(', ')})`);
    console.log(`Playsets: ${clipStats.playsets} of ${clipStats.kinds.playground ?? 0} playgrounds`);
    console.log(`Waterways: ${clipStats.waterways} · trees: ${clipStats.trees} (mapped points and rows) · outside the ground: ${clipStats.outside}`);
    console.log(`Dropped ${osmStats.dropped} features that are not drawn · duplicate elements: ${osmStats.duplicates} · broken multipolygon rings skipped: ${clipStats.brokenRings}`);
    console.log(`Ground: bbox + ${GROUND_MARGIN} m`);
  }
  console.log(`Wrote ${path.relative(process.cwd(), output)}`);
}

try {
  main();
} catch (error) {
  console.error(`normalize_coordinates: ${error.message}`);
  process.exitCode = 1;
}
