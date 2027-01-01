// Cuts a normalized town (town_meters_<town>.geojson) into a square grid of
// tiles anchored at the origin (0, 0), and writes one GeoJSON file per
// non-empty tile plus an index, to data/tiles/<town>/.
//
// Buildings (any polygon) go whole to the tile of their centroid. Roads and
// waterways (any line) are cut where they cross a grid line, so no piece leaves
// its tile. Surface areas (polygons with `@surface`) are clipped to every tile
// they overlap, each piece keeping the feature's id and tags plus `part`.
// Mapped trees stay as Points.
// Tiles stay in the same meter space as the source, so each is a valid town.
//
// Each tile also gets a `junctions` list: drivable road nodes where 3+ branches
// meet, and dead ends, with the direction, road and one-way flow of every
// branch. Nodes are matched by OSM node id (`osm.nodes`) when the town has
// them, otherwise by coordinates. The backend-only OSM data (`osm` on features,
// tagged-node Points) is not written to tiles.
//
// When npm run dem has fetched the town's DEM into data/dem/, every grid cell
// gets a tile (empty ones too, so the ground has no holes) and each tile gets
// `heights`: a 10 m grid of ground heights with a 1-post ring around it (see
// dem.js). The index gets the town's range and each tile's min and max.
//
// When npm run survey has also fetched the town's survey into data/survey/, the
// heights are the two merged (survey.js). The grid cells a survey cliff crosses are listed in `heights.rock`, a
// bitmask the client draws rock faces from.
//
// With the DEM present, every bridge and tunnel piece also gets `@grade` (grade.js): the chain's ground heights at its two
// ends, so the client can run the deck straight between them instead of draping it over the valley. Bridges that join each
// other, as in an interchange, also get the height of every joint, the same on each of them.
//
// A tunnel that runs under a building is a passage through it (passages.js): both get `@passage`, and the way is
// then treated as a road on the ground.
//
// Bridges without enough room over what they cross are lifted and what runs under them is lowered (earthworks.js): bridge
// pieces get `@lift`, and every tile an embankment or a cutting touches lists it in `earthworks`. A path's tunnel under a road
// is lowered until its roof is under the road: its `@grade` ends lie in cuttings.

const fs = require('fs');
const path = require('path');
const { DRIVABLE_HIGHWAYS, onewayOf, nodeDegrees, halfWidthOf, isDrawnRoad } = require('./roadRules.js');
const { clipPolygon, boundsOf } = require('./clip.js');
const { isTreePoint } = require('./surfaceRules.js');
const { DEM_MARGIN, SOURCE: DEM_SOURCE, STEP: DEM_STEP, openTownDem, bakeHeights, encodeHeights, innerRange, toLonLat } = require('./dem.js');
const { GRADE_TAG, gradeKind, buildGradeChains, gradeString } = require('./grade.js');
const { LIFT_TAG, insetPortals, buildEarthworks, earthworkBox, liftString } = require('./earthworks.js');
const { openTownSurvey, openMergedDem, findCliffs, cliffCells } = require('./survey.js');
const { stampPassages } = require('./passages.js');

const DATA_DIR = path.join(__dirname, '..');
const TILES_DIR = path.join(DATA_DIR, 'tiles');
const DEFAULT_TILE_SIZE = 500;
const WORK_MARGIN = 15; // meters around a tile whose earthworks it lists too: roads overhang its border

// Same rules as VALID_TOWN_ID and townFileName in server/src/services/townStore.ts
// (plain JS can't import the TypeScript).
const VALID_TOWN_ID = /^[A-Za-z0-9_-]+$/;
const DEFAULT_RAW_NAME = 'raw'; // normalize writes raw.geojson without a name suffix

function townFileName(id) {
  return id === DEFAULT_RAW_NAME ? 'town_meters.geojson' : `town_meters_${id}.geojson`;
}

const round = (value) => Math.round(value * 100) / 100; // 1 cm
const r3 = (value) => Math.round(value * 1000) / 1000;

const NODE_CONTROLS = new Set(['traffic_signals', 'stop', 'give_way', 'mini_roundabout', 'turning_circle']);

// A tagged OSM node, kept as a Point in the backend town file only.
const isNodePoint = (feature) => feature.geometry?.type === 'Point' && String(feature.id).startsWith('node/');

const tileOf = ([x, y], size) => ({ tx: Math.floor(x / size), ty: Math.floor(y / size) });
const tileName = (town, { tx, ty }) => `${town}_${tx}_${ty}`;
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

function length(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
  }
  return total;
}

// Parameters t in (0, 1), ascending, where the segment a-b crosses a grid line.
function crossings([ax, ay], [bx, by], size) {
  const ts = [];
  const along = (from, to) => {
    if (from === to) return;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    // Grid lines strictly between the ends; an end lying exactly on a line needs no cut.
    for (let k = Math.floor(lo / size) + 1; k * size < hi; k++) ts.push((k * size - from) / (to - from));
  };
  along(ax, bx);
  along(ay, by);
  return [...new Set(ts)].filter((t) => t > 0 && t < 1).sort((p, q) => p - q);
}

// Cuts a line at grid lines. Returns [{ key: {tx, ty}, coords }] in line order.
// Each piece also says how far along the line it starts (`start`, meters), for the bridge grade.
function splitLine(coords, size) {
  const pieces = [];
  let current = [coords[0]];
  let key = tileOf(coords[0], size);
  let start = 0;     // distance along the line at the current piece's first coordinate
  let travelled = 0; // distance along the line at coords[i - 1]
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const segment = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (const t of crossings(a, b, size)) {
      const p = [round(a[0] + (b[0] - a[0]) * t), round(a[1] + (b[1] - a[1]) * t)];
      current.push(p);
      // Name the next tile from just past the cut, so a cut exactly on a corner is handled.
      const next = tileOf(lerp(a, b, t + 1e-9), size);
      if (next.tx !== key.tx || next.ty !== key.ty) {
        pieces.push({ key, coords: current, start });
        current = [p];
        key = next;
        start = travelled + t * segment;
      }
    }
    current.push(b);
    travelled += segment;
  }
  pieces.push({ key, coords: current, start });
  return pieces.filter((piece) => piece.coords.length >= 2 && length(piece.coords) > 0.01);
}

const average = (points) => [
  points.reduce((sum, p) => sum + p[0], 0) / points.length,
  points.reduce((sum, p) => sum + p[1], 0) / points.length,
];

// Every position of a geometry's first part, used to place multi-part and mixed geometries.
function firstPartPositions(geometry) {
  switch (geometry.type) {
    case 'Point': return [geometry.coordinates];
    case 'MultiPoint': return geometry.coordinates;
    case 'LineString': return geometry.coordinates;
    case 'MultiLineString': return geometry.coordinates[0] ?? [];
    case 'Polygon': return geometry.coordinates[0] ?? [];
    case 'MultiPolygon': return geometry.coordinates[0]?.[0] ?? [];
    case 'GeometryCollection': return geometry.geometries.length ? firstPartPositions(geometry.geometries[0]) : [];
    default: return [];
  }
}

// Junctions and dead ends of the drivable road graph over the whole town.
// Degree counts way occurrences: +1 at a way's end, +2 in its middle.
// useIds: false forces coordinate matching, for comparison.
function buildJunctions(source, { useIds = true } = {}) {
  const nodes = new Map(); // key -> { x, y, id, degree, branches }
  const controls = new Map(); // node id -> control, from Point features 'node/<id>'
  for (const f of source.features) {
    if (isNodePoint(f) && NODE_CONTROLS.has(f.properties?.highway)) {
      controls.set(Number(String(f.id).slice(5)), f.properties.highway);
    }
  }
  const roads = source.features.filter((f) => f.geometry?.type === 'LineString' && DRIVABLE_HIGHWAYS.has(f.properties?.highway));
  const keyOf = (f, i) => {
    const ids = useIds ? f.osm?.nodes : undefined;
    const pos = f.geometry.coordinates[i];
    return ids ? ids[i] : `${pos[0]},${pos[1]}`;
  };
  const degrees = nodeDegrees(roads, keyOf);
  for (const f of roads) {
    const p = f.properties ?? {};
    const c = f.geometry.coordinates;
    const ids = useIds ? f.osm?.nodes : undefined;
    const oneway = onewayOf(p);
    const forwardOnly = oneway === 1;
    const backwardOnly = oneway === -1;
    c.forEach((pos, i) => {
      const key = keyOf(f, i);
      const node = nodes.get(key) ?? { x: pos[0], y: pos[1], id: ids ? ids[i] : null, degree: degrees.get(key), branches: [] };
      for (const [j, along] of [[i + 1, true], [i - 1, false]]) {
        if (j < 0 || j >= c.length) continue;
        const dx = c[j][0] - pos[0];
        const dy = c[j][1] - pos[1];
        const len = Math.hypot(dx, dy);
        if (len === 0) continue;
        const flow = forwardOnly ? (along ? 'out' : 'in') : backwardOnly ? (along ? 'in' : 'out') : 'both';
        // Undefined fields are left out of the JSON, so tiles stay small.
        node.branches.push({ dx: r3(dx / len), dy: r3(dy / len), highway: p.highway, lanes: p.lanes, name: p.name, flow });
      }
      nodes.set(key, node);
    });
  }
  const junctions = [];
  for (const n of nodes.values()) {
    if (n.degree !== 1 && n.degree < 3) continue;
    junctions.push({
      id: n.id,
      x: n.x,
      y: n.y,
      kind: n.degree === 1 ? 'dead_end' : 'junction',
      ...(n.id !== null && controls.has(n.id) ? { control: controls.get(n.id) } : {}),
      branches: n.branches,
    });
  }
  return junctions;
}

const countKinds = (junctions) => ({
  junctions: junctions.filter((j) => j.kind === 'junction').length,
  deadEnds: junctions.filter((j) => j.kind === 'dead_end').length,
});

function classify(feature) {
  const tags = feature.properties ?? {};
  if (tags.building) return 'buildings';
  if (tags.highway) return 'roads';
  if (tags['@surface'] === 'water' || tags['@surface'] === 'pool' || tags.waterway) return 'water';
  if (tags['@surface']) return 'surfaces';
  if (tags.natural === 'tree' || tags.natural === 'tree_row') return 'trees';
  return 'other';
}

function parseArgs(argv) {
  const [town, sizeArg] = argv;
  if (!town) throw new Error('Usage: npm run tile -- <town> [tileSize]');
  if (!VALID_TOWN_ID.test(town)) throw new Error(`Invalid town id "${town}". Use letters, digits, _ and -.`);
  let size = DEFAULT_TILE_SIZE;
  if (sizeArg !== undefined) {
    size = Number(sizeArg);
    if (!(Number.isFinite(size) && size > 0)) throw new Error(`Tile size "${sizeArg}" must be a positive number of meters.`);
  }
  return { town, size };
}

function readSource(town) {
  const fileName = townFileName(town);
  const file = path.join(DATA_DIR, fileName);
  if (!fs.existsSync(file)) {
    throw new Error(`No data/${fileName}. Run npm run normalize -- raw_${town}.geojson first.`);
  }
  const source = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (source.type !== 'FeatureCollection' || source.units !== 'meters') {
    throw new Error(`data/${fileName} is not normalized. Run npm run normalize first.`);
  }
  return { source, fileName };
}

function assign(source, size, grades = new Map(), lifts = new Map()) {
  const tiles = new Map(); // "tx,ty" -> { tx, ty, features }
  const put = (key, feature) => {
    const id = `${key.tx},${key.ty}`;
    if (!tiles.has(id)) tiles.set(id, { ...key, features: [] });
    tiles.get(id).features.push(feature);
  };
  const stats = { roads: 0, pieces: 0, multiPart: 0, surfaces: 0, surfacePieces: 0 };

  for (const { osm, ...feature } of source.features) { // osm: backend only
    const geometry = feature.geometry;
    if (!geometry || (isNodePoint(feature) && !isTreePoint(feature))) continue;
    if (feature.properties?.['@surface'] && (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon')) {
      const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
      const perTile = new Map(); // "tx,ty" -> polygons
      for (const polygon of polygons) {
        const [minX, minY, maxX, maxY] = boundsOf(polygon[0]);
        for (let tx = Math.floor(minX / size); tx * size < maxX; tx++) {
          for (let ty = Math.floor(minY / size); ty * size < maxY; ty++) {
            const piece = clipPolygon(polygon, [tx * size, ty * size, (tx + 1) * size, (ty + 1) * size]);
            if (!piece) continue;
            const id = `${tx},${ty}`;
            if (!perTile.has(id)) perTile.set(id, []);
            perTile.get(id).push(piece);
          }
        }
      }
      let part = 0;
      for (const [id, pieces] of perTile) {
        const [tx, ty] = id.split(',').map(Number);
        const pieceGeometry = pieces.length === 1 ? { type: 'Polygon', coordinates: pieces[0] } : { type: 'MultiPolygon', coordinates: pieces };
        put({ tx, ty }, perTile.size === 1
          ? { ...feature, geometry: pieceGeometry }
          : { ...feature, properties: { ...feature.properties, part: part++ }, geometry: pieceGeometry });
      }
      stats.surfaces++;
      stats.surfacePieces += perTile.size;
      continue;
    }
    if (geometry.type === 'LineString') {
      stats.roads++;
      const pieces = splitLine(geometry.coordinates, size);
      stats.pieces += pieces.length;
      const grade = grades.get(feature.id);
      const lift = lifts.get(feature.id);
      const withGrade = (piece) => ({
        ...(grade ? { [GRADE_TAG]: gradeString(grade, piece.start) } : {}),
        ...(lift ? { [LIFT_TAG]: liftString(lift, piece.start, length(piece.coords)) } : {}),
      });
      if (pieces.length === 1 && pieces[0].coords.length === geometry.coordinates.length) {
        // inside one tile: written unchanged, but for the grade
        put(pieces[0].key, grade ? { ...feature, properties: { ...feature.properties, ...withGrade(pieces[0]) } } : feature);
      } else {
        pieces.forEach((piece, part) => {
          put(piece.key, {
            ...feature,
            properties: { ...feature.properties, part, ...withGrade(piece) },
            geometry: { ...geometry, coordinates: piece.coords },
          });
        });
      }
    } else {
      let positions = firstPartPositions(geometry);
      if (geometry.type === 'Polygon' && positions.length > 1) positions = positions.slice(0, -1); // drop closing point
      if (!positions.length) continue;
      if (geometry.type !== 'Polygon' && geometry.type !== 'Point') stats.multiPart++;
      put(tileOf(average(positions), size), feature);
    }
  }
  return { tiles, stats };
}

// Grades for every bridge and tunnel of the town: the DEM's ground height at the two ends of each chain.
function gradeChains(source, groundAt) {
  const ways = source.features
    .filter((f) => f.geometry?.type === 'LineString' && f.id !== undefined && gradeKind(f.properties))
    .map((f) => ({ id: f.id, kind: gradeKind(f.properties), layer: f.properties.layer, highway: f.properties.highway, half: halfWidthOf(f.properties), coords: f.geometry.coordinates, nodes: f.osm?.nodes }));
  return buildGradeChains(ways, groundAt);
}

function drawnGround(source, dem) {
  // The ground the client draws: the DEM's 10 m posts (whole centimeters), interpolated on the same two triangles per
  // cell as the terrain mesh and heightAt (client/src/scene/heightField.ts), so a deck starts exactly on the road's ground.
  const post = (i, j) => Math.round(dem.heightAt(...toLonLat(source.origin, i * DEM_STEP, j * DEM_STEP)) * 100) / 100;
  return (x, y) => {
    const fx = x / DEM_STEP, fy = y / DEM_STEP, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
    const p00 = post(i, j), p11 = post(i + 1, j + 1);
    return u >= v
      ? p00 + u * (post(i + 1, j) - p00) + v * (p11 - post(i + 1, j))
      : p00 + v * (post(i, j + 1) - p00) + u * (p11 - post(i, j + 1));
  };
}

const roadSegments = (features) => features
  .filter((f) => f.geometry?.type === 'LineString' && isDrawnRoad(f.properties ?? {}))
  .flatMap((f) => f.geometry.coordinates.slice(1).map((b, k) => [f.geometry.coordinates[k], b, halfWidthOf(f.properties)]));

const onRoad = ([x, y], segments) => segments.some(([[ax, ay], [bx, by], halfWidth]) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy) < halfWidth;
});

// The cliff cells without those that a neighbouring tile's road reaches into: the client cuts the rock away only
// under the tile's own roads. A road along a tile's border is in one tile and overhangs the other.
function clearOfNeighbours(rock, tiles, tile, size) {
  const own = roadSegments(tile.features);
  const others = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx || dy) others.push(...roadSegments(tiles.get(`${tile.tx + dx},${tile.ty + dy}`)?.features ?? []));
    }
  }
  const side = Math.round(size / DEM_STEP), i0 = tile.tx * side, j0 = tile.ty * side;
  const clear = new Set();
  for (let i = i0; i < i0 + side; i++) {
    for (let j = j0; j < j0 + side; j++) {
      // Only a cell on the border can be reached from outside.
      if (!rock.has(`${i},${j}`)) continue;
      const border = i === i0 || j === j0 || i === i0 + side - 1 || j === j0 + side - 1;
      const reached = () => {
        for (let u = 0; u <= DEM_STEP; u += 0.25) {
          for (let v = 0; v <= DEM_STEP; v += 0.25) {
            const point = [i * DEM_STEP + u, j * DEM_STEP + v];
            if (onRoad(point, others) && !onRoad(point, own)) return true;
          }
        }
        return false;
      };
      if (!border || !reached()) clear.add(`${i},${j}`);
    }
  }
  return clear;
}

// A tile's cliff cells as base64 of a bitmask, rows south to north, each west to east: bit i of byte i >> 3 is
// cell i. Undefined when it has none.
function rockMask(rock, [minX, minY], size) {
  const side = Math.round(size / DEM_STEP), i0 = Math.round(minX / DEM_STEP), j0 = Math.round(minY / DEM_STEP);
  const bytes = Buffer.alloc(Math.ceil(side * side / 8));
  let count = 0;
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      if (!rock.has(`${i0 + i},${j0 + j}`)) continue;
      const bit = j * side + i;
      bytes[bit >> 3] |= 1 << (bit & 7);
      count++;
    }
  }
  return count ? { mask: bytes.toString('base64'), count } : undefined;
}

// How many of the posts inside the town's bbox are the survey's, blended, or corrected FABDEM. The tiles
// reach further, to the edges of their grid cells, where there is no town and no survey.
function surveySummary(survey, [minX, minY, maxX, maxY]) {
  const count = { survey: 0, blend: 0, fabdem: 0 };
  let posts = 0;
  for (let y = Math.ceil(minY / DEM_STEP) * DEM_STEP; y <= maxY; y += DEM_STEP) {
    for (let x = Math.ceil(minX / DEM_STEP) * DEM_STEP; x <= maxX; x += DEM_STEP) {
      count[survey.zoneAt(x, y)]++;
      posts++;
    }
  }
  const share = (zone) => `${(100 * count[zone] / posts).toFixed(1)}%`;
  const { rows, points, olderDropped, median } = survey.stats;
  return `Survey: ${points} points from ${rows} rows (${olderDropped} old ones near newer dropped), median ${median >= 0 ? '+' : ''}${median.toFixed(2)} m over ${DEM_SOURCE}
  posts in the town's bbox: ${share('survey')} survey, ${share('blend')} blend, ${share('fabdem')} corrected ${DEM_SOURCE}`;
}

function main() {
  const { town, size } = parseArgs(process.argv.slice(2));
  const { source, fileName } = readSource(town);
  const { passages, skipped } = stampPassages(source.features); // before anything asks what is a tunnel
  const junctions = buildJunctions(source);
  const hasNodeIds = junctions.some((j) => j.id !== null);
  const { dem: fabdem, missing } = openTownDem(source.origin, source.bbox, DEM_MARGIN);
  // The town's survey, when npm run survey has fetched one, corrects the DEM.
  const survey = fabdem ? openTownSurvey(town, { origin: source.origin, bbox: source.bbox, dem: fabdem }) : null;
  const cliffs = survey ? findCliffs(survey) : [];
  // Drivable roads on the ground: bridges and tunnels run on their own grade.
  const roads = source.features
    .filter((f) => f.geometry?.type === 'LineString' && DRIVABLE_HIGHWAYS.has(f.properties?.highway) && !gradeKind(f.properties))
    .map((f) => ({ coords: f.geometry.coordinates, halfWidth: halfWidthOf(f.properties) }));
  const dem = survey ? openMergedDem(fabdem, survey, source.origin, cliffs, roads) : fabdem;
  const demSource = survey ? `${survey.source} + ${DEM_SOURCE}` : DEM_SOURCE;
  const groundAt = dem ? drawnGround(source, dem) : null;
  if (dem) for (const f of insetPortals(source.features)) console.log(`Portal moved in: ${f.id}`);
  const graded = dem ? gradeChains(source, groundAt) : null;
  const works = dem ? buildEarthworks(source.features, graded.grades, groundAt) : null;
  const { tiles, stats } = assign(source, size, graded?.grades, works?.lifts);
  for (const junction of junctions) {
    const key = tileOf([junction.x, junction.y], size);
    const id = `${key.tx},${key.ty}`;
    if (!tiles.has(id)) tiles.set(id, { ...key, features: [] });
    (tiles.get(id).junctions ??= []).push(junction);
  }

  const rock = { cells: 0, tiles: 0 };
  // Ground heights from the DEM fetched by npm run dem: every grid cell gets a tile, so the ground has no holes.
  if (dem) {
    const present = [...tiles.values()];
    const [minTx, maxTx] = [Math.min(...present.map((t) => t.tx)), Math.max(...present.map((t) => t.tx))];
    const [minTy, maxTy] = [Math.min(...present.map((t) => t.ty)), Math.max(...present.map((t) => t.ty))];
    for (let tx = minTx; tx <= maxTx; tx++) {
      for (let ty = minTy; ty <= maxTy; ty++) if (!tiles.has(`${tx},${ty}`)) tiles.set(`${tx},${ty}`, { tx, ty, features: [] });
    }
    const rockCells = cliffCells(cliffs);
    for (const tile of tiles.values()) {
      const { posts, values } = bakeHeights(dem, source.origin, [tile.tx * size, tile.ty * size], size);
      tile.heights = encodeHeights(posts, values);
      tile.range = innerRange(posts, values);
      const marked = rockMask(clearOfNeighbours(rockCells, tiles, tile, size), [tile.tx * size, tile.ty * size], size);
      if (marked) {
        tile.heights.rock = marked.mask;
        rock.cells += marked.count;
        rock.tiles++;
      }
    }
    for (const work of works.earthworks) {
      const [minX, minY, maxX, maxY] = earthworkBox(work);
      for (let tx = Math.floor((minX - WORK_MARGIN) / size); tx * size <= maxX + WORK_MARGIN; tx++) {
        for (let ty = Math.floor((minY - WORK_MARGIN) / size); ty * size <= maxY + WORK_MARGIN; ty++) {
          const tile = tiles.get(`${tx},${ty}`);
          if (tile) (tile.earthworks ??= []).push(work);
        }
      }
    }
  }

  const outDir = path.join(TILES_DIR, town);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const entries = [...tiles.values()].sort((a, b) => a.ty - b.ty || a.tx - b.tx);
  const index = [];
  for (const tile of entries) {
    const name = tileName(town, tile);
    const body = `${JSON.stringify({
      type: 'FeatureCollection',
      units: 'meters',
      origin: source.origin,
      bbox: source.bbox,
      tile: {
        tx: tile.tx,
        ty: tile.ty,
        size,
        bounds: [tile.tx * size, tile.ty * size, (tile.tx + 1) * size, (tile.ty + 1) * size],
      },
      features: tile.features,
      junctions: tile.junctions ?? [],
      ...(tile.heights ? { heights: tile.heights } : {}),
      ...(tile.earthworks ? { earthworks: tile.earthworks } : {}),
    })}\n`;
    fs.writeFileSync(path.join(outDir, `${name}.geojson`), body);
    const count = { buildings: 0, roads: 0, other: 0, surfaces: 0, water: 0, trees: 0 };
    for (const feature of tile.features) count[classify(feature)]++;
    index.push({
      tx: tile.tx,
      ty: tile.ty,
      file: `${name}.geojson`,
      ...count,
      junctions: tile.junctions?.length ?? 0,
      ...(tile.range ? { minHeight: round(tile.range.min), maxHeight: round(tile.range.max) } : {}),
      bytes: Buffer.byteLength(body),
    });
  }

  const grid = {
    minTx: Math.min(...entries.map((t) => t.tx)),
    maxTx: Math.max(...entries.map((t) => t.tx)),
    minTy: Math.min(...entries.map((t) => t.ty)),
    maxTy: Math.max(...entries.map((t) => t.ty)),
  };
  const heightsSummary = dem && {
    source: demSource,
    step: DEM_STEP,
    min: round(Math.min(...index.map((t) => t.minHeight))),
    max: round(Math.max(...index.map((t) => t.maxHeight))),
  };
  fs.writeFileSync(
    path.join(outDir, `${town}_index.json`),
    `${JSON.stringify({
      town,
      source: fileName,
      units: 'meters',
      origin: source.origin,
      bbox: source.bbox,
      tileSize: size,
      grid,
      ...(dem ? { heights: heightsSummary } : {}),
      tiles: index,
    }, null, 2)}\n`,
  );

  const max = (key) => index.reduce((best, t) => (t[key] > best[key] ? t : best), index[0]);
  const cells = (grid.maxTx - grid.minTx + 1) * (grid.maxTy - grid.minTy + 1);
  const total = (key) => index.reduce((sum, t) => sum + t[key], 0);
  const label = (t) => tileName(town, t);
  console.log(`Tile size: ${size} m, grid tx ${grid.minTx}..${grid.maxTx}, ty ${grid.minTy}..${grid.maxTy}`);
  console.log(`Tiles written: ${index.length} (of ${cells} grid cells; empty cells skipped)`);
  console.log(`Buildings: ${total('buildings')} in ${index.length} tiles, max ${max('buildings').buildings} per tile (${label(max('buildings'))})`);
  console.log(`Road pieces: ${stats.pieces} from ${stats.roads} roads, max ${max('roads').roads} per tile (${label(max('roads'))})`);
  const kinds = countKinds(junctions);
  console.log(`Surfaces: ${stats.surfaces} areas in ${stats.surfacePieces} tile pieces · water ${total('water')} · trees ${total('trees')} · other ${total('other')}`);
  console.log(`Junctions: ${kinds.junctions} (dead ends: ${kinds.deadEnds}) by ${hasNodeIds ? 'node id' : 'coordinates'}`);
  if (hasNodeIds) {
    const byCoords = countKinds(buildJunctions(source, { useIds: false }));
    console.log(`  coordinate matching would find ${byCoords.junctions} (dead ends: ${byCoords.deadEnds})`);
  }
  if (dem) {
    console.log(`Heights: ${demSource}, ${DEM_STEP} m posts, ${heightsSummary.min.toFixed(1)} to ${heightsSummary.max.toFixed(1)} m`);
    if (survey) console.log(surveySummary(survey, source.bbox));
    else console.log(`Survey: none for ${town}`);
    if (survey) console.log(`Rock: ${rock.cells} cells in ${rock.tiles} tiles, from ${cliffs.length} cliffs`);
    const { chains, bridges, tunnels, networks, fallbacks } = graded.stats;
    console.log(`Graded: ${chains} chains (${bridges} bridges, ${tunnels} tunnels), ${networks} networks of joined bridges, ${fallbacks} branching fallbacks`);
    const deepest = Math.max(0, ...works.underpasses.map((u) => u.drop));
    console.log(`Underpasses: ${works.underpasses.length} lowered, up to ${deepest.toFixed(2)} m (${works.underpasses.map((u) => `${u.id} ${u.drop.toFixed(2)}`).join(', ')})`);
    const short = works.crossings.filter((c) => c.cut > 0), of = (kind) => short.filter((c) => c.under.kind === kind).length;
    const count = (mode) => works.earthworks.filter((e) => e.mode === mode).length;
    console.log(`Earthworks: ${short.length} crossings (${of('road')} road, ${of('path')} path, ${of('water')} stream), ${count('fill')} fills, ${count('cut')} cuts`);
  } else {
    console.log(`No heights: run npm run dem -- ${town} (missing ${missing.map((file) => path.basename(file)).join(', ')})`);
  }
  if (passages.size) console.log(`Passages: ${passages.size} (${[...passages.keys()].join(', ')})`);
  if (skipped.length) console.log(`Not passages, kept as tunnels (courtyard, or not once in and once out): ${skipped.join(', ')}`);
  console.log(`Largest tile: ${Math.round(max('bytes').bytes / 1024)} KB (${label(max('bytes'))})`);
  if (stats.multiPart) console.log(`Warning: ${stats.multiPart} multi-part features were placed by their first part.`);
  console.log(`Wrote ${path.relative(process.cwd(), outDir)}/ (${index.length} tiles + ${town}_index.json)`);
}

try {
  main();
} catch (error) {
  console.error(`tile_town: ${error.message}`);
  process.exitCode = 1;
}
