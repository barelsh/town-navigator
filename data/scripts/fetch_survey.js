// Downloads a town's municipal survey points into data/survey/<town>.csv: npm run survey -- <town>
//
// The municipality's GIS (Autodesk MapGuide) answers anonymous SELECTFEATURES requests, one per layer,
// as XML. Coordinates are ITM (EPSG:2039). The file is written whole or not at all.

const fs = require('fs');
const path = require('path');
const { SURVEY_DIR, TOWN_SURVEYS } = require('./survey.js');

const HEADERS = { 'User-Agent': 'town-navigator' };
const VALID_TOWN_ID = /^[A-Za-z0-9_-]+$/;

const layerUrl = (agent, layer) => `${agent}?${new URLSearchParams({
  USERNAME: 'Anonymous',
  OPERATION: 'SELECTFEATURES',
  VERSION: '1.0.0',
  FORMAT: 'text/xml',
  CLASSNAME: layer.cls,
  RESOURCEID: layer.resource,
  ...(layer.filter ? { FILTER: layer.filter } : {}),
})}`;

/** CSV rows `x,y,z,layer` for every feature with a point. A missing height is left empty. */
function toRows(xml, layer) {
  const rows = [];
  for (const feature of xml.split('<Feature>').slice(1)) {
    const value = (name) => feature.match(new RegExp(`<Name>${name}</Name><Value>([^<]*)</Value>`))?.[1].trim();
    const point = feature.match(/POINT \(\s*(\S+) ([^\s)]+)/);
    if (!point) continue;
    let z = '';
    if (layer.z === 'METER_CM') {
      const meter = value('METER'), centimeter = value('CENTIMETER');
      if (meter && centimeter) z = (Number(meter) + Number(centimeter) / 100).toFixed(2);
    } else {
      const height = value(layer.z);
      if (height) z = String(Number(height));
    }
    rows.push(`${Number(point[1])},${Number(point[2])},${z},${layer.id}`);
  }
  return rows;
}

async function fetchLayer(agent, layer) {
  const fail = (reason) => new Error(`layer ${layer.id}: ${reason}`);
  let response, xml;
  try {
    response = await fetch(layerUrl(agent, layer), { headers: HEADERS });
    xml = await response.text();
  } catch (error) {
    throw fail(`${response ? `HTTP ${response.status}, ` : ''}${error.cause?.code ?? error.message}`);
  }
  if (!response.ok) throw fail(`HTTP ${response.status}`);
  if (!xml.trimEnd().endsWith('</FeatureSet>')) throw fail(`HTTP ${response.status}, incomplete response`);
  const rows = toRows(xml, layer);
  if (!rows.length) throw fail(`HTTP ${response.status}, no points`);
  return rows;
}

async function main() {
  const [town] = process.argv.slice(2);
  if (!town) throw new Error('Usage: npm run survey -- <town>');
  if (!VALID_TOWN_ID.test(town)) throw new Error(`Invalid town id "${town}". Use letters, digits, _ and -.`);
  if (!Object.hasOwn(TOWN_SURVEYS, town)) throw new Error(`No survey is configured for "${town}" (see TOWN_SURVEYS in survey.js).`);
  const { agent, layers, source } = TOWN_SURVEYS[town];

  fs.mkdirSync(SURVEY_DIR, { recursive: true });
  const target = path.join(SURVEY_DIR, `${town}.csv`);
  const part = `${target}.part`;
  let total = 0;
  console.log(`Fetching ${source} from ${new URL(agent).host}`);
  try {
    fs.writeFileSync(part, 'x_itm,y_itm,z,layer\n');
    for (const layer of layers) {
      const rows = await fetchLayer(agent, layer);
      fs.appendFileSync(part, `${rows.join('\n')}\n`);
      console.log(`Layer ${layer.id}: ${rows.length} points`);
      total += rows.length;
    }
    fs.renameSync(part, target);
  } finally {
    fs.rmSync(part, { force: true });
  }
  console.log(`Wrote data/survey/${town}.csv (${total} rows, ${(fs.statSync(target).size / 1048576).toFixed(1)} MB)`);
}

main().catch((error) => {
  console.error(`fetch_survey: ${error.message}`);
  process.exitCode = 1;
});
