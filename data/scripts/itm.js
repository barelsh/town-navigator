// Israeli Transverse Mercator (EPSG:2039) to WGS84, for the municipal survey points (survey.js).
//
// EPSG:2039 is a transverse Mercator on GRS80 in the Israel 1993 datum; Israel 1993 -> WGS84 is the
// geocentric shift (-48, 55, 52) m (EPSG:1073). The two ellipsoids differ by less than 0.1 mm, so
// both are treated as GRS80.

const A = 6378137;
const F = 1 / 298.257222101;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);

const RAD = Math.PI / 180;
const dms = (d, m, s) => (d + m / 60 + s / 3600) * RAD;
const LAT0 = dms(31, 44, 3.817);
const LON0 = dms(35, 12, 16.261);
const K0 = 1.0000067;
const FALSE_EASTING = 219529.584;
const FALSE_NORTHING = 626907.39;
const SHIFT = [-48, 55, 52];

/** Length of the meridian from the equator to a latitude (radians). */
function meridian(lat) {
  const e4 = E2 * E2, e6 = e4 * E2;
  return A * ((1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * lat
    - (3 * E2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * lat)
    + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * lat)
    - (35 * e6 / 3072) * Math.sin(6 * lat));
}

/** ITM meters to Israel 1993 [lat, lon] in radians (Snyder's series). */
function inverseTm(e, n) {
  const M = meridian(LAT0) + (n - FALSE_NORTHING) / K0;
  const mu = M / (A * (1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const phi = mu
    + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
    + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu)
    + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const sin = Math.sin(phi), cos = Math.cos(phi), tan = Math.tan(phi);
  const C = EP2 * cos * cos, T = tan * tan;
  const N = A / Math.sqrt(1 - E2 * sin * sin);
  const R = A * (1 - E2) / (1 - E2 * sin * sin) ** 1.5;
  const D = (e - FALSE_EASTING) / (N * K0);
  const lat = phi - (N * tan / R) * (D ** 2 / 2
    - (5 + 3 * T + 10 * C - 4 * C ** 2 - 9 * EP2) * D ** 4 / 24
    + (61 + 90 * T + 298 * C + 45 * T ** 2 - 252 * EP2 - 3 * C ** 2) * D ** 6 / 720);
  const lon = LON0 + (D - (1 + 2 * T + C) * D ** 3 / 6
    + (5 - 2 * C + 28 * T - 3 * C ** 2 + 8 * EP2 + 24 * T ** 2) * D ** 5 / 120) / cos;
  return [lat, lon];
}

/** Israel 1993 [lat, lon] in radians to ITM [e, n]: the forward projection, to check inverseTm against. */
function forwardTm(lat, lon) {
  const sin = Math.sin(lat), cos = Math.cos(lat), tan = Math.tan(lat);
  const C = EP2 * cos * cos, T = tan * tan;
  const N = A / Math.sqrt(1 - E2 * sin * sin);
  const D = (lon - LON0) * cos;
  const e = FALSE_EASTING + K0 * N * (D + (1 - T + C) * D ** 3 / 6
    + (5 - 18 * T + T ** 2 + 72 * C - 58 * EP2) * D ** 5 / 120);
  const n = FALSE_NORTHING + K0 * (meridian(lat) - meridian(LAT0) + N * tan * (D ** 2 / 2
    + (5 - T + 9 * C + 4 * C ** 2) * D ** 4 / 24
    + (61 - 58 * T + T ** 2 + 600 * C - 330 * EP2) * D ** 6 / 720));
  return [e, n];
}

/** Earth-centred X, Y, Z (meters) to [lon, lat] in degrees. */
function geocentricToGeodetic(x, y, z) {
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - E2));
  for (let i = 0; i < 5; i++) {
    const sin = Math.sin(lat);
    const N = A / Math.sqrt(1 - E2 * sin * sin);
    lat = Math.atan2(z + E2 * N * sin, p);
  }
  return [Math.atan2(y, x) / RAD, lat / RAD];
}

/** ITM meters to WGS84 [lon, lat] in degrees. */
function itmToWgs84(e, n) {
  const [lat, lon] = inverseTm(e, n);
  const N = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
  return geocentricToGeodetic(
    N * Math.cos(lat) * Math.cos(lon) + SHIFT[0],
    N * Math.cos(lat) * Math.sin(lon) + SHIFT[1],
    N * (1 - E2) * Math.sin(lat) + SHIFT[2],
  );
}

module.exports = { itmToWgs84, inverseTm, forwardTm };
