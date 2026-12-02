const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  DEM_DIR, readCog, openDem, toLonLat, cellsFor, bakeHeights, encodeHeights, decodeHeights, innerRange, catmullRom,
} = require('./dem.js');

const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} != ${b} (±${eps})`);
const ARCSEC = 1 / 3600;

/** A synthetic 1° raster of posts from (lon0, lat0) going east and south, heights from f(lon, lat). */
function raster(lon0, lat0, f, size = 40) {
  const data = new Float32Array(size * size);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) data[r * size + c] = f(lon0 + c * ARCSEC, lat0 - r * ARCSEC);
  return { width: size, height: size, data, dx: ARCSEC, dy: ARCSEC, nodata: -9999, lon0, lat0 };
}

// A plane in arc-seconds, so it is exactly representable in Float32 at these sizes.
const plane = (lon, lat) => 3 * Math.round((lon - 35) * 3600) - 2 * Math.round((lat - 32) * 3600) + 50;

test('Catmull-Rom passes through its middle posts and is exact on a line', () => {
  assert.equal(catmullRom(1, 7, 3, 9, 0), 7);
  assert.equal(catmullRom(1, 7, 3, 9, 1), 3);
  near(catmullRom(2, 4, 6, 8, 0.37), 4.74, 1e-12);
});

test('heightAt returns the post value at a post and is exact on a plane', () => {
  const dem = openDem([raster(35, 32.01, plane)]);
  for (const [c, r] of [[5, 7], [12, 20], [30, 9]]) {
    const lon = 35 + c * ARCSEC, lat = 32.01 - r * ARCSEC;
    near(dem.heightAt(lon, lat), plane(lon, lat), 1e-3, `post ${c},${r}`);
  }
  // Between posts, on the plane 3·east − 2·north (in arc-seconds) + 50.
  const lon = 35 + 10.3 * ARCSEC, lat = 32.01 - 17.6 * ARCSEC;
  near(dem.heightAt(lon, lat), 3 * 10.3 - 2 * (36 - 17.6) + 50, 1e-3, 'between posts');
});

test('heightAt is continuous across a file seam', () => {
  const hill = (lon, lat) => 100 + 40 * Math.sin((lon - 34.99) * 900) * Math.cos((lat - 32) * 700);
  const west = raster(35 - 20 * ARCSEC, 32.005, hill), east = raster(35, 32.005, hill);
  const dem = openDem([west, east]);
  const cm = 0.01 / (6378137 * Math.PI / 180 * Math.cos(32 * Math.PI / 180)); // 1 cm in degrees of longitude
  const lat = 32.005 - 13.4 * ARCSEC;
  near(dem.heightAt(35 - cm, lat), dem.heightAt(35 + cm, lat), 0.01, 'across 35° E');
  // And the joined DEM agrees with one raster holding both sides.
  const whole = openDem([raster(35 - 20 * ARCSEC, 32.005, hill, 60)]);
  near(dem.heightAt(35 + 0.4 * ARCSEC, lat), whole.heightAt(35 + 0.4 * ARCSEC, lat), 1e-3, 'same as one raster');
});

test('posts outside every raster and NODATA count as 0 m', () => {
  const r = raster(35, 32.01, () => 80);
  r.data[0] = -9999;
  const dem = openDem([r]);
  assert.equal(dem.post(-1e6, -1e6), 0);
  assert.equal(dem.heightAt(35, 32.01) < 80, true); // the NODATA corner pulls the sample down to 0
});

test('encodeHeights and decodeHeights round-trip within 5 mm, and equal centimeters decode identically', () => {
  const values = Float64Array.from({ length: 53 * 53 }, (_, k) => 58.3 + Math.sin(k) * 25 + k * 0.001);
  const encoded = encodeHeights(53, values);
  assert.equal(encoded.step, 10);
  assert.equal(encoded.posts, 53);
  assert.equal(Number.isInteger(encoded.base), true);
  const decoded = decodeHeights(encoded);
  for (let k = 0; k < values.length; k++) near(decoded[k], values[k], 0.005, `post ${k}`);
  // A different base (another tile) gives the very same number for the same height.
  const shifted = decodeHeights(encodeHeights(2, [values[7], values[7] + 40, 10, 11]));
  assert.equal(shifted[0], decoded[7]);
});

test('neighbouring tiles share their edge and ring posts exactly', () => {
  const origin = { lon: 34.96607265, lat: 32.0928619 };
  const dem = { heightAt: (lon, lat) => 100 + 3000 * Math.sin(lon * 400) * Math.cos(lat * 300) / 40 };
  const decode = (tx, ty) => {
    const { posts, values } = bakeHeights(dem, origin, [tx * 500, ty * 500], 500);
    assert.equal(posts, 53);
    return decodeHeights(encodeHeights(posts, values));
  };
  const a = decode(0, 0), east = decode(1, 0), north = decode(0, 1);
  for (let j = 0; j < 53; j++) {
    assert.equal(a[j * 53 + 51], east[j * 53 + 1], `east edge row ${j}`);
    assert.equal(a[j * 53 + 52], east[j * 53 + 2], `east ring row ${j}`);
    assert.equal(a[j * 53 + 50], east[j * 53 + 0], `east neighbour ring row ${j}`);
  }
  for (let i = 0; i < 53; i++) {
    assert.equal(a[51 * 53 + i], north[53 + i], `north edge column ${i}`);
    assert.equal(a[52 * 53 + i], north[2 * 53 + i], `north ring column ${i}`);
  }
});

test('innerRange skips the ring', () => {
  const values = new Float64Array(5 * 5).fill(10);
  values[0] = -50;          // ring corner
  values[2 * 5 + 2] = 30;   // inside
  assert.deepEqual(innerRange(5, values), { min: 10, max: 30 });
});

test('toLonLat inverts the normalizer around the origin', () => {
  const origin = { lon: 34.96607265, lat: 32.0928619 };
  const [lon, lat] = toLonLat(origin, 0, 0);
  assert.equal(lon, origin.lon);
  assert.equal(lat, origin.lat);
  const [lonE] = toLonLat(origin, 1000, 0);
  near((lonE - origin.lon) * 6378137 * Math.PI / 180 * Math.cos(origin.lat * Math.PI / 180), 1000, 1e-6);
});

test('Rosh HaAyin needs the two cells either side of 35° E', () => {
  const origin = { lon: 34.96607265, lat: 32.0928619 };
  assert.deepEqual(cellsFor(origin, [-3163.93, -2574.81, 3163.93, 2574.81], 1000), ['N32E034', 'N32E035']);
});

const fabdem = path.join(DEM_DIR, 'N32E034_FABDEM_V1-2.tif');
test('readCog reads a FABDEM tile', { skip: !fs.existsSync(fabdem) && 'run npm run dem -- rosh_haayin first' }, () => {
  const r = readCog(fs.readFileSync(fabdem));
  assert.equal(r.width, 3600);
  assert.equal(r.height, 3600);
  near(r.dx, ARCSEC, 1e-12);
  assert.equal(r.nodata, -9999);
  near(r.lon0, 34, 1e-9);
  near(r.lat0, 33, 1e-9);
  // The town's west side is low coastal plain: tens of meters, not NODATA.
  const dem = openDem([r]);
  const h = dem.heightAt(34.94, 32.09);
  assert.ok(h > 10 && h < 120, `height ${h}`);
});
