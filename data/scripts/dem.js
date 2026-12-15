// Ground heights from FABDEM V1-2 (University of Bristol): bare-earth Copernicus GLO-30, 1 arc-second
// posts in 1° x 1° Float32 Cloud-Optimized GeoTIFFs. Fetched into data/dem/ by fetch_dem.js.
//
// readCog reads one GeoTIFF; openDem joins several into one heightAt(lon, lat), sampled with
// Catmull-Rom bicubic on the global post lattice, so the 4 x 4 neighbourhood can straddle a file
// seam. bakeHeights turns that into a tile's 10 m grid; encodeHeights packs it for the tile JSON.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DEM_DIR = path.join(__dirname, '..', 'dem');
const SOURCE = 'FABDEM V1-2';
const STEP = 10;   // meters between posts of a tile's grid
const RING = 1;    // posts outside the tile on each side, for edge normals
// Tiles reach past the town's bbox to the edge of their grid cell, so the DEM covers a kilometer around it.
const DEM_MARGIN = 1000;
const M_LAT = Math.PI / 180 * 6378137; // as normalize_coordinates.js (EARTH_RADIUS_M)

const TIFF_TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8 };

/** Reads a tiled or stripped, little-endian Float32 GeoTIFF (no compression or DEFLATE, predictor 1-3). */
function readCog(buffer) {
  const b = buffer;
  if (b.toString('latin1', 0, 2) !== 'II') throw new Error('only little-endian GeoTIFFs are supported');
  const magic = b.readUInt16LE(2);
  if (magic === 43) throw new Error('BigTIFF is not supported');
  if (magic !== 42) throw new Error('not a TIFF file');
  const ifd = b.readUInt32LE(4);
  const count = b.readUInt16LE(ifd);
  const tags = {};
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    const tag = b.readUInt16LE(e), type = b.readUInt16LE(e + 2), n = b.readUInt32LE(e + 4);
    const size = TIFF_TYPE_SIZE[type];
    if (!size) continue;
    const at = size * n <= 4 ? e + 8 : b.readUInt32LE(e + 8);
    if (type === 2) { tags[tag] = b.toString('latin1', at, at + n).replace(/\0+$/, ''); continue; }
    const values = new Array(n);
    for (let k = 0; k < n; k++) {
      const o = at + k * size;
      values[k] = type === 3 ? b.readUInt16LE(o) : type === 4 ? b.readUInt32LE(o) : type === 12 ? b.readDoubleLE(o)
        : type === 11 ? b.readFloatLE(o) : type === 16 ? Number(b.readBigUInt64LE(o)) : b[o];
    }
    tags[tag] = values;
  }
  const width = tags[256][0], height = tags[257][0];
  const compression = tags[259]?.[0] ?? 1, predictor = tags[317]?.[0] ?? 1;
  if ((tags[258]?.[0] ?? 32) !== 32 || (tags[339]?.[0] ?? 3) !== 3) throw new Error('only Float32 samples are supported');
  if (compression !== 1 && compression !== 8 && compression !== 32946) throw new Error(`unsupported compression ${compression}`);
  const tiled = Boolean(tags[322]);
  const tw = tiled ? tags[322][0] : width;
  const th = tiled ? tags[323][0] : (tags[278]?.[0] ?? height);
  const offsets = tiled ? tags[324] : tags[273], counts = tiled ? tags[325] : tags[279];
  const across = Math.ceil(width / tw);

  const data = new Float32Array(width * height);
  offsets.forEach((offset, t) => {
    let raw = b.subarray(offset, offset + counts[t]);
    if (compression !== 1) raw = zlib.inflateSync(raw);
    const rows = Math.min(th, raw.length / (tw * 4));
    const block = new Float32Array(tw * th);
    const view = new DataView(block.buffer);
    if (predictor === 3) { // floating point: bytes per row are split into planes, high byte first
      const rowBytes = tw * 4, row = new Uint8Array(rowBytes);
      for (let r = 0; r < rows; r++) {
        row.set(raw.subarray(r * rowBytes, (r + 1) * rowBytes));
        for (let i = 1; i < rowBytes; i++) row[i] = (row[i] + row[i - 1]) & 255;
        for (let c = 0; c < tw; c++) for (let k = 0; k < 4; k++) view.setUint8((r * tw + c) * 4 + k, row[(3 - k) * tw + c]);
      }
    } else {
      const words = new Uint32Array(block.buffer);
      const src = Buffer.from(raw.buffer, raw.byteOffset, raw.length);
      for (let k = 0; k < rows * tw; k++) words[k] = src.readUInt32LE(k * 4);
      if (predictor === 2) {
        for (let r = 0; r < rows; r++) for (let c = 1; c < tw; c++) words[r * tw + c] = (words[r * tw + c] + words[r * tw + c - 1]) >>> 0;
      }
    }
    const x0 = (t % across) * tw, y0 = Math.floor(t / across) * th;
    for (let r = 0; r < rows && y0 + r < height; r++) {
      for (let c = 0; c < tw && x0 + c < width; c++) data[(y0 + r) * width + x0 + c] = block[r * tw + c];
    }
  });

  // GeoKey 1025 GTRasterTypeGeoKey: 1 PixelIsArea (the tie point is a pixel corner), 2 PixelIsPoint.
  let rasterType = 1;
  const keys = tags[34735];
  if (keys) {
    for (let k = 4; k + 3 < keys.length; k += 4) if (keys[k] === 1025 && keys[k + 1] === 0) rasterType = keys[k + 3];
  }
  const [dx, dy] = tags[33550];
  const tie = tags[33922];
  const nodata = tags[42113] !== undefined ? Number(tags[42113]) : null;
  return {
    width, height, data, dx, dy, nodata,
    // Center of pixel (0, 0): where its post is.
    lon0: tie[3] - tie[0] * dx + (rasterType === 1 ? dx / 2 : 0),
    lat0: tie[4] + tie[1] * dy - (rasterType === 1 ? dy / 2 : 0),
  };
}

// Catmull-Rom: passes through p1 at t = 0 and p2 at t = 1.
const cr = (p0, p1, p2, p3, t) =>
  p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));

/**
 * Joins rasters that share one post lattice into heightAt(lon, lat), bicubic over posts.
 * Posts outside every raster, NODATA and the sea's -9999 count as 0 m.
 */
function openDem(rasters) {
  if (!rasters.length) throw new Error('no DEM rasters');
  const { dx, dy } = rasters[0];
  const frac = (v) => v - Math.floor(v);
  const fracX = frac(rasters[0].lon0 / dx), fracY = frac(rasters[0].lat0 / dy);
  // Global column of a raster's first post, and global row (northward) of its top post.
  const placed = rasters.map((r) => ({
    ...r,
    col0: Math.round(r.lon0 / dx - fracX),
    rowTop: Math.round(r.lat0 / dy - fracY),
  }));
  function post(gi, gj) {
    for (const r of placed) {
      const c = gi - r.col0, row = r.rowTop - gj;
      if (c < 0 || c >= r.width || row < 0 || row >= r.height) continue;
      const v = r.data[row * r.width + c];
      return !Number.isFinite(v) || v === r.nodata || v <= -1000 ? 0 : v;
    }
    return 0;
  }
  function heightAt(lon, lat) {
    const fx = lon / dx - fracX, fy = lat / dy - fracY;
    const gi = Math.floor(fx), gj = Math.floor(fy), u = fx - gi, v = fy - gj;
    const row = (j) => cr(post(gi - 1, j), post(gi, j), post(gi + 1, j), post(gi + 2, j), u);
    return cr(row(gj - 1), row(gj), row(gj + 1), row(gj + 2), v);
  }
  return { heightAt, post };
}

/** Town meters to lon/lat: the inverse of normalize_coordinates.js (equirectangular around origin). */
function toLonLat(origin, x, y) {
  const mLon = M_LAT * Math.cos(origin.lat * Math.PI / 180);
  return [origin.lon + x / mLon, origin.lat + y / M_LAT];
}

/** Lon/lat to town meters: the exact inverse of toLonLat. */
function toTownMeters(origin, lon, lat) {
  const mLon = M_LAT * Math.cos(origin.lat * Math.PI / 180);
  return [(lon - origin.lon) * mLon, (lat - origin.lat) * M_LAT];
}

/** The 1° cells ("N32E034") covering the town's bbox grown by margin meters. */
function cellsFor(origin, [minX, minY, maxX, maxY], margin) {
  const [lonA, latA] = toLonLat(origin, minX - margin, minY - margin);
  const [lonB, latB] = toLonLat(origin, maxX + margin, maxY + margin);
  const cells = [];
  for (let lat = Math.floor(latA); lat <= Math.floor(latB); lat++) {
    for (let lon = Math.floor(lonA); lon <= Math.floor(lonB); lon++) cells.push(cellName(lat, lon));
  }
  return cells;
}

const pad = (n, width) => String(Math.abs(n)).padStart(width, '0');
const cellName = (lat, lon) => `${lat < 0 ? 'S' : 'N'}${pad(lat, 2)}${lon < 0 ? 'W' : 'E'}${pad(lon, 3)}`;
const cellFile = (cell) => `${cell}_FABDEM_V1-2.tif`;

/** Opens the town's DEM files from data/dem/, or reports which are missing. */
function openTownDem(origin, bbox, margin, dir = DEM_DIR) {
  const files = cellsFor(origin, bbox, margin).map((cell) => path.join(dir, cellFile(cell)));
  // fetch_dem.js leaves `<file>.none` for a cell FABDEM doesn't cover (sea): it counts as 0 m.
  const present = files.filter((file) => fs.existsSync(file));
  const missing = files.filter((file) => !fs.existsSync(file) && !fs.existsSync(`${file}.none`));
  if (missing.length || !present.length) return { dem: null, missing: missing.length ? missing : files };
  return { dem: openDem(present.map((file) => readCog(fs.readFileSync(file)))), missing };
}

/** A tile's posts, (POSTS x POSTS) from one step south-west of its corner, rows south to north. */
function bakeHeights(dem, origin, [minX, minY], size) {
  const posts = Math.round(size / STEP) + 1 + 2 * RING;
  const values = new Float64Array(posts * posts);
  for (let j = 0; j < posts; j++) {
    for (let i = 0; i < posts; i++) {
      // Integer meters, so neighbouring tiles sample their shared posts at exactly the same point.
      values[j * posts + i] = dem.heightAt(...toLonLat(origin, minX + (i - RING) * STEP, minY + (j - RING) * STEP));
    }
  }
  return { posts, values };
}

/**
 * Packs heights as Int16 little-endian centimeters above an integer base, in base64. Each height is
 * rounded to whole centimeters first, so a post two tiles share decodes to the same value in both.
 */
function encodeHeights(posts, values) {
  const cmAbsolute = Array.from(values, (h) => Math.round(h * 100));
  const base = Math.floor(Math.min(...cmAbsolute) / 100);
  const bytes = Buffer.alloc(cmAbsolute.length * 2);
  cmAbsolute.forEach((cm, k) => bytes.writeInt16LE(cm - base * 100, k * 2));
  return { step: STEP, posts, base, cm: bytes.toString('base64') };
}

/** Heights in meters. (base·100 + cm) / 100, so equal centimeters give identical numbers whatever the base. */
function decodeHeights({ posts, base, cm }) {
  const bytes = Buffer.from(cm, 'base64');
  const out = new Float64Array(posts * posts);
  for (let k = 0; k < out.length; k++) out[k] = (base * 100 + bytes.readInt16LE(k * 2)) / 100;
  return out;
}

/** Lowest and highest post inside the tile (the ring excluded). */
function innerRange(posts, values) {
  let min = Infinity, max = -Infinity;
  for (let j = RING; j < posts - RING; j++) {
    for (let i = RING; i < posts - RING; i++) {
      const v = values[j * posts + i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return { min, max };
}

module.exports = {
  DEM_DIR, DEM_MARGIN, SOURCE, STEP, RING, M_LAT,
  readCog, openDem, openTownDem, toLonLat, toTownMeters, cellsFor, cellName, cellFile,
  bakeHeights, encodeHeights, decodeHeights, innerRange, catmullRom: cr,
};
