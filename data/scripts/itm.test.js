const test = require('node:test');
const assert = require('node:assert/strict');
const { itmToWgs84, inverseTm, forwardTm } = require('./itm.js');

const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} != ${b} (±${eps})`);
const M = Math.PI / 180 * 6378137;
const ORIGIN = [219529.584, 626907.39];

test('the projection origin maps to its WGS84 position', () => {
  const [lon, lat] = itmToWgs84(...ORIGIN);
  near(lon, 35.20528, 1e-5, 'lon');
  near(lat, 31.73483, 1e-5, 'lat');
});

test('the datum shift moves the origin 72.6 m east and 48.2 m north', () => {
  const [lon, lat] = itmToWgs84(...ORIGIN);
  const lat0 = 31 + 44 / 60 + 3.817 / 3600, lon0 = 35 + 12 / 60 + 16.261 / 3600;
  near((lon - lon0) * M * Math.cos(lat0 * Math.PI / 180), 72.6, 0.2, 'east');
  near((lat - lat0) * M, 48.2, 0.2, 'north');
});

test('inverse then forward projection returns within 1 mm', () => {
  for (const [e, n] of [ORIGIN, [198890, 667750], [194629.626667, 666724], [260000, 750000], [150000, 400000]]) {
    const [e2, n2] = forwardTm(...inverseTm(e, n));
    near(e2, e, 0.001, 'e');
    near(n2, n, 0.001, 'n');
  }
});
