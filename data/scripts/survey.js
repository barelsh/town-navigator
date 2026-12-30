// Ground heights from a town's municipal survey, merged with the FABDEM of dem.js. The survey's points
// are fetched into data/survey/<town>.csv by fetch_survey.js.
//
// openMergedDem works in residuals (survey - FABDEM). Within NEAR of a survey point the residual is a
// plane fitted to the points around, held within the range of their residuals; beyond FAR it is a
// smoothed regional offset, and in between the two blend. The correction this gives is then averaged
// with its neighbours where they are alike, which evens out small wobbles and leaves real steps.
//
// The smoothing also rounds off cliffs, so findCliffs picks them out of the survey's points, and the posts of the
// grid cells they cross keep the full jump: each takes the residual of its nearest point, unsmoothed. Posts beside
// a road stay smoothed, so a cliff's jump doesn't turn into a bump in the asphalt.

const fs = require('fs');
const path = require('path');
const { itmToWgs84 } = require('./itm.js');
const { DEM_MARGIN, toLonLat, toTownMeters } = require('./dem.js');

const SURVEY_DIR = path.join(__dirname, '..', 'survey');

const RH = 'Library://RoshHaAyin_ITM/FeatureSources/';
const newer = (id) => ({ id, resource: `${RH}FS_Klali/1500-1504.FeatureSource`, cls: 'Default:1500-1504', filter: `LAYER = '${id}'`, z: 'ELEVATION' });
const older = (layer) => ({ id: `2014_${layer}`, resource: `${RH}Mipui2014/${layer}.FeatureSource`, cls: `Default:${layer}`, z: 'METER_CM', older: true });

const TOWN_SURVEYS = {
  rosh_haayin: {
    source: 'Rosh Haayin GIS survey',
    agent: 'https://gisrh.taldor.co.il/mapguide/mapagent/mapagent.fcgi',
    // Not layer 1505: it sits 3 m above the ground, on the roofs.
    layers: [newer('1501'), newer('1502'), newer('1503'), newer('1504'), older('1502'), older('1503')],
    shift: [-5, -5], // meters east, north onto OSM, measured from 1505's roof points against OSM's buildings
  },
};

const NEAR = 30, FAR = 80;       // blend thresholds, meters; confirmed with survey_check.js
const OLDER_KEEP_OUT = 15;       // drop an older point this close to a newer one
const SAME_POINT = 0.5;          // points this close are averaged
const CELL = 10;                 // spatial hash cell, meters
const LATTICE = 50;              // regional offset lattice spacing, meters
const SIGMA = 250;               // regional offset Gaussian, meters
const PRIOR = 20;                // weight of the median residual, so empty areas fade to it
const REACH = 4 * SIGMA;         // the Gaussian is cut off here
const RIDGE = 1e-3;
const CAP_RAMP = 10;             // a point this far inside the fit radius counts fully towards the cap
const SMOOTH_SIGMA = 10;         // correction smoothing Gaussian, meters
const SMOOTH_STEP = 4;           // corrections differing by this much (meters) hardly mix
const SPACING = 10;              // between the smoothing samples: the tiles' post spacing
const CLIFF_DROP = 5;            // a steep pair's two points differ by at least this (meters)
const CLIFF_SLOPE = Math.tan(35 * Math.PI / 180);
const CLIFF_REACH = 14.5;        // and are at most this far apart: the 10 m grid's diagonal
const CLIFF_GROUP = 15;          // pairs whose midpoints are this close belong to one group
const CLIFF_PAIRS = 3;           // a group of fewer is left out
const CLIFF_ROAD_MARGIN = 6;     // posts this close to a road's edge stay smoothed

const smoothstep = (t) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/**
 * Points bucketed in CELL squares over a box, for radius queries. Point k is
 * (xs[k], ys[k]); the indexes of a cell are items[start[c] .. start[c + 1]).
 */
function spatialHash(xs, ys, [minX, minY, maxX, maxY]) {
  const nx = Math.floor((maxX - minX) / CELL) + 1, ny = Math.floor((maxY - minY) / CELL) + 1;
  const cellX = (x) => Math.floor((x - minX) / CELL), cellY = (y) => Math.floor((y - minY) / CELL);
  const start = new Int32Array(nx * ny + 1), items = new Int32Array(xs.length);
  const cellOf = xs.map((x, k) => cellY(ys[k]) * nx + cellX(x));
  for (const c of cellOf) start[c + 1]++;
  for (let c = 0; c < nx * ny; c++) start[c + 1] += start[c];
  const next = start.slice(0, nx * ny);
  cellOf.forEach((c, k) => { items[next[c]++] = k; });
  /** Calls visit(k) for every point in the cells that a circle of radius r around (x, y) touches. */
  function around(x, y, r, visit) {
    const i0 = Math.max(0, cellX(x - r)), i1 = Math.min(nx - 1, cellX(x + r));
    const j0 = Math.max(0, cellY(y - r)), j1 = Math.min(ny - 1, cellY(y + r));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const c = j * nx + i;
        for (let n = start[c]; n < start[c + 1]; n++) visit(items[n]);
      }
    }
  }
  return around;
}

/** `x_itm,y_itm,z,layer` text to rows of numbers. Missing values become NaN. */
function parseCsv(text) {
  const number = (s) => (s === undefined || s.trim() === '' ? NaN : Number(s));
  return text.split('\n').slice(1).filter((line) => line.trim()).map((line) => {
    const [x, y, z, layer] = line.split(',');
    return { x: number(x), y: number(y), z: number(z), layer: layer?.trim() };
  });
}

/**
 * Converts survey rows to town meters, cleans them and prepares the queries openMergedDem needs.
 * config: a TOWN_SURVEYS entry. dem: the FABDEM the residuals are measured against.
 */
function loadSurvey(rows, { config, origin, bbox, dem }) {
  const olderLayers = new Set(config.layers.filter((l) => l.older).map((l) => l.id));
  const box = [bbox[0] - DEM_MARGIN, bbox[1] - DEM_MARGIN, bbox[2] + DEM_MARGIN, bbox[3] + DEM_MARGIN];
  const [shiftX, shiftY] = config.shift;

  const points = [];
  for (const row of rows) {
    if (!Number.isFinite(row.x) || !Number.isFinite(row.y) || !Number.isFinite(row.z) || row.z <= 0) continue;
    if (row.x === 0 && row.y === 0) continue;
    const [mx, my] = toTownMeters(origin, ...itmToWgs84(row.x, row.y));
    const x = mx + shiftX, y = my + shiftY;
    if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
    points.push({ x, y, z: row.z, older: olderLayers.has(row.layer) });
  }
  const good = points.length;

  // 2014 points give way to newer ones: the ground was regraded in places since.
  const newest = points.filter((p) => !p.older);
  const newestAround = spatialHash(newest.map((p) => p.x), newest.map((p) => p.y), box);
  const current = points.filter((p) => {
    if (!p.older) return true;
    let covered = false;
    newestAround(p.x, p.y, OLDER_KEEP_OUT, (k) => {
      if (Math.hypot(newest[k].x - p.x, newest[k].y - p.y) <= OLDER_KEEP_OUT) covered = true;
    });
    return !covered;
  });

  // Average points at the same position: each point joins the first one kept within SAME_POINT.
  const currentAround = spatialHash(current.map((p) => p.x), current.map((p) => p.y), box);
  const taken = new Uint8Array(current.length);
  const xs = [], ys = [], zs = [];
  current.forEach((p, i) => {
    if (taken[i]) return;
    let n = 0, sx = 0, sy = 0, sz = 0;
    currentAround(p.x, p.y, SAME_POINT, (k) => {
      const q = current[k];
      if (taken[k] || Math.hypot(q.x - p.x, q.y - p.y) > SAME_POINT) return;
      taken[k] = 1;
      n++; sx += q.x; sy += q.y; sz += q.z;
    });
    xs.push(sx / n); ys.push(sy / n); zs.push(sz / n);
  });
  if (!xs.length) throw new Error('the survey has no usable points near the town');

  const residuals = Float64Array.from(xs, (x, k) => zs[k] - dem.heightAt(...toLonLat(origin, x, ys[k])));
  const sorted = Float64Array.from(residuals).sort();
  const median = (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;

  // Regional offset on a lattice over the box: a Gaussian mean of the residuals. Each point is added
  // to the nodes around it, its weight the product of one factor per axis.
  const nx = Math.ceil((box[2] - box[0]) / LATTICE) + 1, ny = Math.ceil((box[3] - box[1]) / LATTICE) + 1;
  const sum = new Float64Array(nx * ny).fill(PRIOR * median), weight = new Float64Array(nx * ny).fill(PRIOR);
  const gauss = (d) => Math.exp(-(d * d) / (2 * SIGMA * SIGMA));
  const wx = new Float64Array(nx);
  xs.forEach((x, k) => {
    const y = ys[k], r = residuals[k];
    const i0 = Math.max(0, Math.ceil((x - REACH - box[0]) / LATTICE)), i1 = Math.min(nx - 1, Math.floor((x + REACH - box[0]) / LATTICE));
    const j0 = Math.max(0, Math.ceil((y - REACH - box[1]) / LATTICE)), j1 = Math.min(ny - 1, Math.floor((y + REACH - box[1]) / LATTICE));
    for (let i = i0; i <= i1; i++) wx[i] = gauss(box[0] + i * LATTICE - x);
    for (let j = j0; j <= j1; j++) {
      const wy = gauss(box[1] + j * LATTICE - y);
      for (let i = i0; i <= i1; i++) {
        const w = wx[i] * wy;
        sum[j * nx + i] += w * r;
        weight[j * nx + i] += w;
      }
    }
  });
  const lattice = sum.map((s, n) => s / weight[n]);

  function regionalAt(x, y) {
    const fx = Math.min(nx - 1, Math.max(0, (x - box[0]) / LATTICE)), fy = Math.min(ny - 1, Math.max(0, (y - box[1]) / LATTICE));
    const i = Math.min(nx - 2, Math.floor(fx)), j = Math.min(ny - 2, Math.floor(fy)), u = fx - i, v = fy - j;
    const at = (a, b) => lattice[b * nx + a];
    return (1 - v) * ((1 - u) * at(i, j) + u * at(i + 1, j)) + v * ((1 - u) * at(i, j + 1) + u * at(i + 1, j + 1));
  }

  const around = spatialHash(xs, ys, box);
  const CAP = FAR + 1;

  /** Distance to the nearest point, or FAR + 1 when there is none that close. */
  function nearestDistance(x, y) {
    let best = CAP * CAP;
    const visit = (k) => {
      const dx = xs[k] - x, dy = ys[k] - y, d2 = dx * dx + dy * dy;
      if (d2 < best) best = d2;
    };
    // Widen until the best point found is inside the radius searched: nothing outside can beat it.
    for (let r = CELL; ; r *= 2) {
      const reach = Math.min(r, CAP);
      around(x, y, reach, visit);
      if (best <= reach * reach || reach === CAP) return Math.sqrt(best);
    }
  }

  // Weighted plane fit of the residuals within R of (x, y), evaluated there. Continuous in (x, y)
  // because the taper takes a point's weight to 0 at R; the ridge keeps a flat fit when points line up.
  // The plane is capped to the residuals it came from, so sparse points on one side can't tilt it into
  // a hill or a pit of its own.
  // keep(k), for survey_check.js, leaves points out of the fit.
  function localResidual(x, y, R, keep) {
    let s = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, t = 0, tx = 0, ty = 0;
    const R2 = R * R;
    const used = [];
    around(x, y, R, (k) => {
      const dx = xs[k] - x, dy = ys[k] - y, d2 = dx * dx + dy * dy;
      if (d2 >= R2 || (keep && !keep(k))) return;
      const taper = 1 - d2 / R2;
      const w = taper * taper / (d2 + 4);
      const r = residuals[k];
      used.push(r, Math.min(1, (R - Math.sqrt(d2)) / CAP_RAMP));
      s += w; sx += w * dx; sy += w * dy;
      sxx += w * dx * dx; sxy += w * dx * dy; syy += w * dy * dy;
      t += w * r; tx += w * r * dx; ty += w * r * dy;
    });
    if (s === 0) return regionalAt(x, y);
    const ridge = RIDGE * s * R2;
    sxx += ridge; syy += ridge;
    // Solve [[s, sx, sy], [sx, sxx, sxy], [sy, sxy, syy]] [a, b, c] = [t, tx, ty] for a (Cramer).
    const m0 = sxx * syy - sxy * sxy, m1 = sx * syy - sxy * sy, m2 = sx * sxy - sxx * sy;
    const det = s * m0 - sx * m1 + sy * m2;
    const plane = (t * m0 - sx * (tx * syy - sxy * ty) + sy * (tx * sxy - sxx * ty)) / det;
    // The range around the weighted mean. A point near the edge of the radius widens it only in part,
    // so the cap doesn't jump as points come and go.
    const mean = t / s;
    let below = 0, above = 0;
    for (let n = 0; n < used.length; n += 2) {
      const off = (used[n] - mean) * used[n + 1];
      below = Math.min(below, off);
      above = Math.max(above, off);
    }
    return Math.min(mean + above, Math.max(mean + below, plane));
  }

  /** Which rule a post follows: 'survey', 'blend' or 'fabdem'. */
  function zoneAt(x, y) {
    const d = nearestDistance(x, y);
    return d <= NEAR ? 'survey' : d < FAR ? 'blend' : 'fabdem';
  }

  /** The residual of the point nearest to (x, y), or the regional offset when there is none within FAR. */
  function nearestResidual(x, y) {
    const reach = nearestDistance(x, y);
    if (reach > FAR) return regionalAt(x, y);
    let best = Infinity, residual = 0;
    around(x, y, reach, (k) => {
      const d2 = (xs[k] - x) ** 2 + (ys[k] - y) ** 2;
      if (d2 < best) { best = d2; residual = residuals[k]; }
    });
    return residual;
  }

  return {
    source: config.source,
    nearestDistance, nearestResidual, regionalAt, localResidual, zoneAt,
    points: { xs, ys, zs, residuals },
    stats: { rows: rows.length, good, olderDropped: good - current.length, points: xs.length, median },
  };
}

// The smoothing samples around a point, [dx, dy, weight]: a Gaussian cut off at two sigma.
const KERNEL = [];
for (let i = -2 * SMOOTH_SIGMA; i <= 2 * SMOOTH_SIGMA; i += SPACING) {
  for (let j = -2 * SMOOTH_SIGMA; j <= 2 * SMOOTH_SIGMA; j += SPACING) {
    KERNEL.push([i, j, Math.exp(-(i * i + j * j) / (2 * SMOOTH_SIGMA * SMOOTH_SIGMA))]);
  }
}

/**
 * The survey's cliffs, each a list of segments [x1, y1, x2, y2] between two points that differ by CLIFF_DROP or more
 * at 35° or steeper. Segments with close midpoints make one cliff. A group of fewer than CLIFF_PAIRS is left out, as
 * is one whose segments all share a point: that is one odd point (a wall or a survey error), not a line.
 */
function findCliffs(survey) {
  const { xs, ys, zs } = survey.points;
  if (!xs.length) return [];
  const around = spatialHash(xs, ys, boundsOf(xs, ys));
  const pairs = [];
  for (let i = 0; i < xs.length; i++) {
    around(xs[i], ys[i], CLIFF_REACH, (j) => {
      if (j <= i) return;
      const d = Math.hypot(xs[j] - xs[i], ys[j] - ys[i]), drop = Math.abs(zs[j] - zs[i]);
      if (d <= CLIFF_REACH && drop >= CLIFF_DROP && drop >= d * CLIFF_SLOPE) pairs.push([i, j]);
    });
  }
  if (!pairs.length) return [];

  const mx = pairs.map(([i, j]) => (xs[i] + xs[j]) / 2), my = pairs.map(([i, j]) => (ys[i] + ys[j]) / 2);
  const parent = pairs.map((_, n) => n);
  const root = (n) => {
    while (parent[n] !== n) n = parent[n] = parent[parent[n]];
    return n;
  };
  const midsAround = spatialHash(mx, my, boundsOf(mx, my));
  pairs.forEach((_, a) => {
    midsAround(mx[a], my[a], CLIFF_GROUP, (b) => {
      if (b > a && Math.hypot(mx[b] - mx[a], my[b] - my[a]) <= CLIFF_GROUP) parent[root(a)] = root(b);
    });
  });
  const groups = new Map();
  pairs.forEach((pair, n) => {
    const key = root(n);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pair);
  });
  return [...groups.values()]
    .filter((group) => group.length >= CLIFF_PAIRS && !group[0].some((point) => group.every((pair) => pair.includes(point))))
    .map((group) => group.map(([i, j]) => [xs[i], ys[i], xs[j], ys[j]]));
}

/** [minX, minY, maxX, maxY] of the points. Math.min(...xs) would overflow the stack on 100,000 of them. */
function boundsOf(xs, ys) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  xs.forEach((x, k) => {
    box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], ys[k]);
    box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], ys[k]);
  });
  return box;
}

/**
 * The CELL x CELL squares, anchored at the origin, that a cliff segment crosses: "i,j" for the square from
 * (i * CELL, j * CELL). Touching only a corner or running along an edge from below does not count.
 */
function cliffCells(cliffs) {
  const cells = new Set();
  for (const [x1, y1, x2, y2] of cliffs.flat()) {
    const ax = x1 / CELL, ay = y1 / CELL, dx = x2 / CELL - ax, dy = y2 / CELL - ay;
    for (let i = Math.floor(Math.min(ax, ax + dx)); i <= Math.floor(Math.max(ax, ax + dx)); i++) {
      for (let j = Math.floor(Math.min(ay, ay + dy)); j <= Math.floor(Math.max(ay, ay + dy)); j++) {
        // The part of the segment, t in [t0, t1], inside the square.
        let t0 = 0, t1 = 1;
        for (const [from, step, low] of [[ax, dx, i], [ay, dy, j]]) {
          if (step === 0) {
            if (from < low || from >= low + 1) t1 = -1;
            continue;
          }
          const u = (low - from) / step, v = (low + 1 - from) / step;
          t0 = Math.max(t0, Math.min(u, v));
          t1 = Math.min(t1, Math.max(u, v));
        }
        if (t1 - t0 > 1e-9) cells.add(`${i},${j}`);
      }
    }
  }
  return cells;
}

/**
 * A test for points within CLIFF_ROAD_MARGIN of a road's edge. roads: { coords, halfWidth }, town meters.
 */
function roadside(roads) {
  const buckets = new Map();
  const BUCKET = 50;
  for (const { coords, halfWidth } of roads) {
    const reach = halfWidth + CLIFF_ROAD_MARGIN;
    for (let k = 1; k < coords.length; k++) {
      const [ax, ay] = coords[k - 1], [bx, by] = coords[k];
      for (let i = Math.floor((Math.min(ax, bx) - reach) / BUCKET); i <= Math.floor((Math.max(ax, bx) + reach) / BUCKET); i++) {
        for (let j = Math.floor((Math.min(ay, by) - reach) / BUCKET); j <= Math.floor((Math.max(ay, by) + reach) / BUCKET); j++) {
          const key = `${i},${j}`;
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push([ax, ay, bx - ax, by - ay, reach]);
        }
      }
    }
  }
  return (x, y) => (buckets.get(`${Math.floor(x / BUCKET)},${Math.floor(y / BUCKET)}`) ?? []).some(([ax, ay, dx, dy, reach]) => {
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy) <= reach;
  });
}

/**
 * FABDEM corrected by the survey: the same interface as openDem. In and on the edges of the cells that the cliffs
 * (from findCliffs) cross, the height is the nearest point's, unsmoothed, so the jump stays. Not beside the roads,
 * those at ground level: { coords, halfWidth }.
 */
function openMergedDem(dem, survey, origin, cliffs = [], roads = []) {
  const rock = cliffCells(cliffs), byRoad = roadside(roads);
  /** The indexes of the cells along one axis that hold v: two on a cell edge. */
  const cellsAt = (v) => (v % CELL === 0 ? [v / CELL - 1, v / CELL] : [Math.floor(v / CELL)]);
  const onCliff = (x, y) => rock.size > 0 && cellsAt(x).some((i) => cellsAt(y).some((j) => rock.has(`${i},${j}`)));

  /** What the survey adds to FABDEM at (x, y), before smoothing. */
  function correctionAt(x, y) {
    const d = survey.nearestDistance(x, y);
    const regional = survey.regionalAt(x, y);
    if (d >= FAR) return regional;
    const local = survey.localResidual(x, y, d + NEAR);
    const w = smoothstep((FAR - d) / (FAR - NEAR)); // 1 inside NEAR, 0 at FAR
    return w * local + (1 - w) * regional;
  }
  // Each post is a sample for its neighbours too. Only whole meters are kept, as the posts are.
  const known = new Map();
  function sample(x, y) {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return correctionAt(x, y);
    const key = `${x},${y}`;
    let value = known.get(key);
    if (value === undefined) known.set(key, value = correctionAt(x, y));
    return value;
  }
  function heightAt(lon, lat) {
    // To a millimeter, so a post is the same numbers however it was reached.
    const [x, y] = toTownMeters(origin, lon, lat).map((v) => Math.round(v * 1000) / 1000);
    if (onCliff(x, y) && !byRoad(x, y)) return dem.heightAt(lon, lat) + survey.nearestResidual(x, y);
    const own = sample(x, y);
    let sum = 0, weight = 0;
    for (const [dx, dy, g] of KERNEL) {
      const value = sample(x + dx, y + dy);
      const w = g * Math.exp(-((value - own) ** 2) / (2 * SMOOTH_STEP * SMOOTH_STEP));
      sum += w * value;
      weight += w;
    }
    return dem.heightAt(lon, lat) + sum / weight;
  }
  return { heightAt, post: dem.post, stats: survey.stats };
}

/** The town's survey from data/survey/, or null when the town has no survey config or no file. */
function openTownSurvey(town, { origin, bbox, dem }, dir = SURVEY_DIR) {
  const config = Object.hasOwn(TOWN_SURVEYS, town) ? TOWN_SURVEYS[town] : undefined;
  const file = path.join(dir, `${town}.csv`);
  if (!config || !fs.existsSync(file)) return null;
  return loadSurvey(parseCsv(fs.readFileSync(file, 'utf8')), { config, origin, bbox, dem });
}

module.exports = {
  SURVEY_DIR, TOWN_SURVEYS, NEAR, FAR, OLDER_KEEP_OUT, SIGMA, PRIOR,
  parseCsv, loadSurvey, findCliffs, cliffCells, openMergedDem, openTownSurvey,
};
