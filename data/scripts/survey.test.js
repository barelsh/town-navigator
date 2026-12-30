const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { itmToWgs84 } = require('./itm.js');
const { DEM_MARGIN, openTownDem, toLonLat, toTownMeters } = require('./dem.js');
const { SURVEY_DIR, NEAR, FAR, parseCsv, loadSurvey, findCliffs, cliffCells, openMergedDem, openTownSurvey } = require('./survey.js');

const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} != ${b} (±${eps})`);

const origin = { lon: 34.96607265, lat: 32.0928619 };
const bbox = [-300, -300, 300, 300];
const config = { source: 'test', layers: [{ id: 'new' }, { id: 'old', older: true }], shift: [0, 0] };

/** The ITM point that converts to (x, y) town meters. */
function toItm(x, y) {
  let e = 200000, n = 670000;
  for (let i = 0; i < 6; i++) {
    const [px, py] = toTownMeters(origin, ...itmToWgs84(e, n));
    e += x - px;
    n += y - py;
  }
  return [e, n];
}

const row = (x, y, z, layer = 'new') => {
  const [e, n] = toItm(x, y);
  return { x: e, y: n, z, layer };
};

/** A DEM given in town meters. */
const demOf = (f) => ({ heightAt: (lon, lat) => f(...toTownMeters(origin, lon, lat)), post: () => 0 });

/** Survey rows on a 10 m grid over a box, without the points skip(x, y) names. */
function grid(f, [minX, minY, maxX, maxY], skip = () => false) {
  const rows = [];
  for (let x = minX; x <= maxX; x += 10) for (let y = minY; y <= maxY; y += 10) if (!skip(x, y)) rows.push(row(x, y, f(x, y)));
  return rows;
}

const load = (rows, dem, options = {}) => loadSurvey(rows, { config, origin, bbox, dem, ...options });
const mergedAt = (merged, x, y) => merged.heightAt(...toLonLat(origin, x, y));

test('toTownMeters inverts toLonLat', () => {
  for (const [x, y] of [[0, 0], [1234.5, -987.25], [-3000, 2500]]) {
    const [x2, y2] = toTownMeters(origin, ...toLonLat(origin, x, y));
    near(x2, x, 1e-6);
    near(y2, y, 1e-6);
  }
});

test('parseCsv reads rows and leaves a missing height as NaN', () => {
  const rows = parseCsv('x_itm,y_itm,z,layer\n198890,667750,106.5,1501\n198890,667740,,2014_1502\n\n');
  assert.deepEqual(rows[0], { x: 198890, y: 667750, z: 106.5, layer: '1501' });
  assert.equal(Number.isNaN(rows[1].z), true);
  assert.equal(rows.length, 2);
});

test('loadSurvey drops bad points and averages points at one position', () => {
  const rows = [
    row(0, 0, 50), row(0.3, 0, 52),                       // one position
    row(100, 0, 0), row(110, 0, -3), row(120, 0, NaN),    // bad heights
    { x: 0, y: 0, z: 40, layer: 'new' },                  // the server's (0, 0) rows
    row(300 + DEM_MARGIN + 50, 0, 40),                    // outside the town
  ];
  const survey = load(rows, demOf(() => 40));
  assert.equal(survey.stats.points, 1);
  near(survey.points.xs[0], 0.15, 1e-3);
  near(survey.points.zs[0], 51, 1e-9);
  near(survey.points.residuals[0], 11, 1e-9);
});

test('an older point gives way to a newer one within 15 m', () => {
  const survey = load([row(0, 0, 50), row(14, 0, 60, 'old'), row(40, 0, 70, 'old')], demOf(() => 40));
  assert.equal(survey.stats.olderDropped, 1);
  assert.deepEqual([...survey.points.zs].sort(), [50, 70]);
});

test('the alignment shift moves the points', () => {
  const survey = load([row(20, 30, 50)], demOf(() => 40), { config: { ...config, shift: [-5, -5] } });
  near(survey.points.xs[0], 15, 1e-3);
  near(survey.points.ys[0], 25, 1e-3);
});

test('the regional offset follows the residuals and fades to their median', () => {
  const dem = demOf(() => 40);
  const even = load(grid(() => 42, [-100, -100, 100, 100]), dem);
  near(even.regionalAt(0, 0), 2, 1e-9);
  near(even.regionalAt(1200, 1200), 2, 1e-9);
  // A small high patch among many points at +1: it counts nearby, and not far away.
  const rows = [...grid(() => 41, [-300, -300, 0, 300]), ...grid(() => 45, [250, 250, 290, 290])];
  const patchy = load(rows, dem);
  assert.ok(patchy.regionalAt(270, 270) > 1.2);
  near(patchy.regionalAt(-1200, -1200), 1, 0.05);
});

test('the merged ground is exact on a plane, on the points and between them', () => {
  const fab = (x, y) => 40 + 0.02 * x - 0.01 * y;
  const truth = (x, y) => 43 + 0.05 * x + 0.03 * y;
  const merged = openMergedDem(demOf(fab), load(grid(truth, [-100, -100, 100, 100]), demOf(fab)), origin);
  for (const [x, y] of [[0, 0], [30, -20], [5, 5], [13, 27]]) near(mergedAt(merged, x, y), truth(x, y), 0.02, `${x},${y}`);
});

test('a 20 m hole in the survey is filled from the points around it', () => {
  const dem = demOf(() => 40);
  const truth = (x, y) => 45 + 0.05 * x + 0.02 * y;
  const rows = grid(truth, [-100, -100, 100, 100], (x, y) => Math.abs(x) <= 10 && Math.abs(y) <= 10);
  const merged = openMergedDem(dem, load(rows, dem), origin);
  for (const [x, y] of [[0, 0], [8, -6], [-10, 10]]) near(mergedAt(merged, x, y), truth(x, y), 0.05, `${x},${y}`);
});

test('no step where the blend starts at 30 m or ends at 80 m, and FABDEM + offset beyond', () => {
  const dem = demOf(() => 40);
  const survey = load(grid((x, y) => 43 + Math.sin(y / 30), [-200, -100, 0, 100]), dem);
  const merged = openMergedDem(dem, survey, origin);
  let previous = mergedAt(merged, 0, 3);
  for (let x = 1; x <= 150; x++) {
    const h = mergedAt(merged, x, 3);
    near(h, previous, 0.15, `step at ${x} m`);
    previous = h;
  }
  for (const d of [NEAR, FAR]) near(mergedAt(merged, d - 0.001, 3), mergedAt(merged, d + 0.001, 3), 0.001, `at ${d} m`);
  assert.equal(survey.nearestDistance(200, 3), FAR + 1);
  near(mergedAt(merged, 200, 3), 40 + survey.regionalAt(200, 3), 0.01); // the offset, smoothed
});

test('points on one side cannot tilt the ground beyond their own range', () => {
  const dem = demOf(() => 40);
  // Three points that rise steeply to the north, with nothing north of them.
  const survey = load([row(19, -41, 48), row(2, -56, 40), row(51, -32, 41)], dem);
  const merged = openMergedDem(dem, survey, origin);
  for (let y = -20; y <= 40; y += 5) {
    const h = mergedAt(merged, 0, y);
    assert.ok(h >= 40 && h <= 48, `${h} at ${y} m north`);
  }
});

test('smoothing evens out a small wobble and keeps a big step', () => {
  const dem = demOf(() => 40);
  const wobble = (x, y) => 42 + ((x / 10 + y / 10) % 2 ? 0.4 : -0.4);
  const flat = openMergedDem(dem, load(grid(wobble, [-100, -100, 100, 100]), dem), origin);
  near(mergedAt(flat, 0, 0), 42, 0.1);
  near(mergedAt(flat, 10, 0), 42, 0.1);
  const step = openMergedDem(dem, load(grid((x) => (x < 0 ? 42 : 57), [-100, -100, 100, 100]), dem), origin);
  // The plane fit itself rounds the corners by about half a meter; the 15 m face stays.
  near(mergedAt(step, -10, 0), 42, 0.7);
  near(mergedAt(step, 10, 0), 57, 0.7);
});

test('a town without a survey config or file has none, so the tiler keeps the DEM as it is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-'));
  try {
    const options = { origin, bbox, dem: demOf(() => 40) };
    assert.equal(openTownSurvey('rosh_haayin', options, dir), null);
    fs.writeFileSync(path.join(dir, 'elsewhere.csv'), 'x_itm,y_itm,z,layer\n');
    assert.equal(openTownSurvey('elsewhere', options, dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const townFile = path.join(__dirname, '..', 'town_meters_rosh_haayin.geojson');
const hasData = fs.existsSync(townFile) && fs.existsSync(path.join(SURVEY_DIR, 'rosh_haayin.csv'));

test('rosh_haayin: along 50 lines through the blend zone, 1 m steps over 0.5 m are only where the survey differs as much', {
  skip: !hasData && 'run npm run normalize, dem and survey for rosh_haayin first',
}, (t) => {
  const town = JSON.parse(fs.readFileSync(townFile, 'utf8'));
  const { dem } = openTownDem(town.origin, town.bbox, DEM_MARGIN);
  if (!dem) return t.skip('run npm run dem -- rosh_haayin first');
  const survey = openTownSurvey('rosh_haayin', { origin: town.origin, bbox: town.bbox, dem });
  const merged = openMergedDem(dem, survey, town.origin);
  const { xs, ys, zs } = survey.points;

  /** How much the survey's heights differ among the points a post at (x, y) is fitted from. */
  function spread(x, y) {
    const radius = survey.nearestDistance(x, y) + NEAR;
    let min = Infinity, max = -Infinity;
    for (let k = 0; k < xs.length; k++) {
      if ((xs[k] - x) ** 2 + (ys[k] - y) ** 2 > radius * radius) continue;
      min = Math.min(min, zs[k]);
      max = Math.max(max, zs[k]);
    }
    return max - min;
  }

  let seed = 99;
  const random = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
  const [minX, minY, maxX, maxY] = town.bbox;
  for (let lines = 0; lines < 50;) {
    const x = minX + random() * (maxX - minX), y = minY + random() * (maxY - minY);
    if (survey.zoneAt(x, y) !== 'blend') continue;
    lines++;
    const angle = random() * Math.PI * 2;
    let previous = null;
    for (let m = -100; m <= 100; m++) {
      const px = x + m * Math.cos(angle), py = y + m * Math.sin(angle);
      const h = merged.heightAt(...toLonLat(town.origin, px, py));
      if (previous !== null && Math.abs(h - previous) > 0.5) {
        assert.ok(spread(px, py) >= Math.abs(h - previous), `${Math.abs(h - previous).toFixed(2)} m step at ${px.toFixed(0)}, ${py.toFixed(0)}`);
      }
      previous = h;
    }
  }
});

test('a line of steep pairs is a cliff, a single high point and a short piece are not', () => {
  const dem = demOf(() => 40);
  const step = load(grid((x) => (x < 0 ? 40 : 52), [-50, -30, 40, 30]), dem);
  const cliffs = findCliffs(step);
  assert.equal(cliffs.length, 1);
  assert.ok(cliffs[0].length >= 7);
  for (const [x1, , x2] of cliffs[0]) assert.ok(Math.min(x1, x2) < -5 && Math.max(x1, x2) > -5);
  const spike = load(grid((x, y) => (x === 0 && y === 0 ? 52 : 40), [-50, -50, 50, 50]), dem);
  assert.deepEqual(findCliffs(spike), []);
  const short = load(grid((x, y) => (x >= 0 && y === 0 ? 52 : 40), [-10, -10, 0, 10], (x, y) => x === -10 && y !== 0), dem);
  assert.deepEqual(findCliffs(short), []);
});

test('cliffCells lists every cell a segment crosses', () => {
  assert.deepEqual([...cliffCells([[[5, 5, 25, 5]]])].sort(), ['0,0', '1,0', '2,0']);
  assert.deepEqual([...cliffCells([[[-5, 3, 3, 12]]])].sort(), ['-1,0', '0,0', '0,1']);
  assert.deepEqual([...cliffCells([[[5, 5, 15, 15]]])].sort(), ['0,0', '1,1']); // through the corner
  assert.equal(cliffCells([]).size, 0);
});

test('the jump is kept across a marked cell', () => {
  const dem = demOf(() => 40);
  const survey = load(grid((x) => (x < 0 ? 40 : 52), [-100, -100, 100, 100]), dem);
  const smooth = openMergedDem(dem, survey, origin);
  const kept = openMergedDem(dem, survey, origin, findCliffs(survey));
  // The posts either side of the step, which the plane fit would round off.
  assert.ok(mergedAt(smooth, 0, 0) - mergedAt(smooth, -10, 0) < 11.9);
  near(mergedAt(kept, -10, 0), 40, 0.01);
  near(mergedAt(kept, 0, 0), 52, 0.01);
  // Away from the cliff nothing changes.
  near(mergedAt(kept, 50, 0), mergedAt(smooth, 50, 0), 1e-9);
});

test('a post beside a road stays smoothed on a cliff', () => {
  const dem = demOf(() => 40);
  const survey = load(grid((x) => (x < 0 ? 40 : 52), [-100, -100, 100, 100]), dem);
  const cliffs = findCliffs(survey);
  const smooth = openMergedDem(dem, survey, origin);
  // A 6 m wide road along x = 5: the posts at 0 and 10 are within 6 m of its edge, the one at -10 is not.
  const kept = openMergedDem(dem, survey, origin, cliffs, [{ coords: [[5, -100], [5, 100]], halfWidth: 3 }]);
  near(mergedAt(kept, 0, 0), mergedAt(smooth, 0, 0), 1e-9);
  near(mergedAt(kept, -10, 0), 40, 0.01);
});
