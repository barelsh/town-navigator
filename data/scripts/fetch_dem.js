// Downloads the FABDEM V1-2 tiles a town needs into data/dem/: npm run dem -- <town>
//
// FABDEM is published as 10° x 10° zips of about 1.6 GB. This reads each zip's central directory
// with HTTP range requests and pulls out only the 1° .tif entries the town touches.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { DEM_DIR, DEM_MARGIN, cellFile, cellsFor } = require('./dem.js');

const DATA_DIR = path.join(__dirname, '..');
const DATASET = 'https://data.bris.ac.uk/datasets/s5hqmjcdj8yo2ibzi9b4ew3sn';
const HEADERS = { 'User-Agent': 'town-navigator' };
const VALID_TOWN_ID = /^[A-Za-z0-9_-]+$/;

const townFileName = (id) => (id === 'raw' ? 'town_meters.geojson' : `town_meters_${id}.geojson`);
const ns = (lat) => `${lat < 0 ? 'S' : 'N'}${String(Math.abs(lat)).padStart(2, '0')}`;
const ew = (lon) => `${lon < 0 ? 'W' : 'E'}${String(Math.abs(lon)).padStart(3, '0')}`;

/** The 10° zip holding a 1° cell such as "N32E034". */
function zipUrl(cell) {
  const lat = (cell[0] === 'S' ? -1 : 1) * Number(cell.slice(1, 3));
  const lon = (cell[3] === 'W' ? -1 : 1) * Number(cell.slice(4, 7));
  const lat10 = Math.floor(lat / 10) * 10, lon10 = Math.floor(lon / 10) * 10;
  return `${DATASET}/${ns(lat10)}${ew(lon10)}-${ns(lat10 + 10)}${ew(lon10 + 10)}_FABDEM_V1-2.zip`;
}

async function range(url, from, to) {
  const response = await fetch(url, { headers: { ...HEADERS, Range: `bytes=${from}-${to}` } });
  if (response.status !== 206) throw new Error(`HTTP ${response.status} for bytes ${from}-${to} of ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

/** Entries of a remote zip: name -> { method, size, compressed, offset }. */
async function centralDirectory(url) {
  const head = await fetch(url, { method: 'HEAD', headers: HEADERS });
  if (!head.ok) throw new Error(`HTTP ${head.status} for ${url}`);
  const size = Number(head.headers.get('content-length'));
  const tail = await range(url, Math.max(0, size - 65536), size - 1);
  const end = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error(`no zip end record in ${url}`);
  let cdSize = tail.readUInt32LE(end + 12), cdOffset = tail.readUInt32LE(end + 16);
  if (cdOffset === 0xffffffff) { // Zip64: the end-of-directory locator sits just before the end record
    const locator = tail.lastIndexOf(Buffer.from('PK\x06\x07', 'latin1'), end);
    const zip64End = Number(tail.readBigUInt64LE(locator + 8));
    const record = await range(url, zip64End, zip64End + 55);
    cdSize = Number(record.readBigUInt64LE(40));
    cdOffset = Number(record.readBigUInt64LE(48));
  }
  const cd = await range(url, cdOffset, cdOffset + cdSize - 1);
  const entries = new Map();
  for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
    const method = cd.readUInt16LE(p + 10);
    let compressed = cd.readUInt32LE(p + 20), uncompressed = cd.readUInt32LE(p + 24);
    const nameLength = cd.readUInt16LE(p + 28), extraLength = cd.readUInt16LE(p + 30), commentLength = cd.readUInt16LE(p + 32);
    let offset = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLength);
    // Zip64 extra field (id 1): the 0xffffffff fields follow in order.
    for (let e = p + 46 + nameLength; e + 4 <= p + 46 + nameLength + extraLength;) {
      const id = cd.readUInt16LE(e), length = cd.readUInt16LE(e + 2);
      if (id === 1) {
        let q = e + 4;
        if (uncompressed === 0xffffffff) { uncompressed = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (compressed === 0xffffffff) { compressed = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (offset === 0xffffffff) offset = Number(cd.readBigUInt64LE(q));
      }
      e += 4 + length;
    }
    entries.set(path.posix.basename(name), { method, compressed, size: uncompressed, offset });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function extract(url, entry, target) {
  const local = await range(url, entry.offset, entry.offset + 29);
  const dataStart = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  let data = await range(url, dataStart, dataStart + entry.compressed - 1);
  if (entry.method === 8) data = zlib.inflateRawSync(data);
  else if (entry.method !== 0) throw new Error(`unsupported zip method ${entry.method}`);
  const part = `${target}.part`;
  fs.writeFileSync(part, data);
  fs.renameSync(part, target);
  return data.length;
}

async function main() {
  const [town] = process.argv.slice(2);
  if (!town) throw new Error('Usage: npm run dem -- <town>');
  if (!VALID_TOWN_ID.test(town)) throw new Error(`Invalid town id "${town}". Use letters, digits, _ and -.`);
  const file = path.join(DATA_DIR, townFileName(town));
  if (!fs.existsSync(file)) throw new Error(`No data/${townFileName(town)}. Run npm run normalize first.`);
  const { origin, bbox } = JSON.parse(fs.readFileSync(file, 'utf8'));

  fs.mkdirSync(DEM_DIR, { recursive: true });
  const cells = cellsFor(origin, bbox, DEM_MARGIN);
  const have = (cell) => ['', '.none'].some((suffix) => fs.existsSync(path.join(DEM_DIR, cellFile(cell) + suffix)));
  const wanted = cells.filter((cell) => !have(cell));
  if (!wanted.length) {
    console.log(`DEM up to date: ${cells.map(cellFile).join(', ')}`);
    return;
  }
  const byZip = new Map();
  for (const cell of wanted) {
    const url = zipUrl(cell);
    if (!byZip.has(url)) byZip.set(url, []);
    byZip.get(url).push(cell);
  }
  for (const [url, zipCells] of byZip) {
    console.log(`Reading ${url}`);
    const entries = await centralDirectory(url);
    for (const cell of zipCells) {
      const entry = entries.get(cellFile(cell));
      if (!entry) {
        console.warn(`Warning: ${cellFile(cell)} is not in FABDEM (sea or outside coverage); the tiler uses 0 m there.`);
        fs.writeFileSync(path.join(DEM_DIR, `${cellFile(cell)}.none`), '');
        continue;
      }
      const bytes = await extract(url, entry, path.join(DEM_DIR, cellFile(cell)));
      console.log(`Wrote data/dem/${cellFile(cell)} (${(bytes / 1048576).toFixed(1)} MB)`);
    }
  }
}

main().catch((error) => {
  console.error(`fetch_dem: ${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}`);
  process.exitCode = 1;
});
