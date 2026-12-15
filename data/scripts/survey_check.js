// Dev-only hold-out test behind NEAR and FAR in survey.js: node data/scripts/survey_check.js <town>
//
// Around 200 random spots on the survey, hides every point within a radius and predicts some of the
// hidden ones twice: from the local plane fit and from the regional offset. NEAR is the largest radius
// where the local fit still wins clearly; FAR is where the two cross.

const fs = require('fs');
const path = require('path');
const { DEM_MARGIN, openTownDem, toLonLat } = require('./dem.js');
const { NEAR, SIGMA, PRIOR, openTownSurvey } = require('./survey.js');

const RADII = [10, 20, 40, 60, 80, 120];
const CENTERS = 200;
const TARGETS = 5; // hidden points predicted per center and radius

let seed = 57;
const random = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;

function main() {
  const [town = 'rosh_haayin'] = process.argv.slice(2);
  const source = JSON.parse(fs.readFileSync(path.join(__dirname, '..', `town_meters_${town}.geojson`), 'utf8'));
  const { origin, bbox } = source;
  const { dem } = openTownDem(origin, bbox, DEM_MARGIN);
  const survey = dem && openTownSurvey(town, { origin, bbox, dem });
  if (!survey) throw new Error(`needs both npm run dem -- ${town} and npm run survey -- ${town}`);
  const { xs, ys, zs, residuals } = survey.points;

  const centers = [];
  while (centers.length < CENTERS) {
    const x = bbox[0] + random() * (bbox[2] - bbox[0]), y = bbox[1] + random() * (bbox[3] - bbox[1]);
    if (survey.nearestDistance(x, y) <= NEAR) centers.push([x, y]);
  }

  /** The regional offset at (x, y) as it would be without the hidden points. */
  function regionalWithout(x, y, keep) {
    let sum = PRIOR * survey.stats.median, weight = PRIOR;
    for (let k = 0; k < xs.length; k++) {
      const d2 = (xs[k] - x) ** 2 + (ys[k] - y) ** 2;
      if (d2 > 16 * SIGMA * SIGMA || !keep(k)) continue;
      const w = Math.exp(-d2 / (2 * SIGMA * SIGMA));
      sum += w * residuals[k];
      weight += w;
    }
    return sum / weight;
  }

  console.log(`radius m | targets | local fit RMS m | FABDEM + offset RMS m`);
  for (const radius of RADII) {
    let n = 0, localSum = 0, regionalSum = 0;
    for (const [cx, cy] of centers) {
      const hidden = [];
      for (let k = 0; k < xs.length; k++) if (Math.hypot(xs[k] - cx, ys[k] - cy) <= radius) hidden.push(k);
      const out = new Set(hidden);
      const keep = (k) => !out.has(k);
      for (let t = 0; t < TARGETS && hidden.length; t++) {
        const k = hidden.splice(Math.floor(random() * hidden.length), 1)[0];
        const x = xs[k], y = ys[k];
        // As openMergedDem would: the radius of the fit follows the nearest point left.
        let nearest = Infinity;
        for (let j = 0; j < xs.length; j++) {
          const d = Math.hypot(xs[j] - x, ys[j] - y);
          if (d < nearest && keep(j)) nearest = d;
        }
        const fab = dem.heightAt(...toLonLat(origin, x, y));
        localSum += (fab + survey.localResidual(x, y, nearest + NEAR, keep) - zs[k]) ** 2;
        regionalSum += (fab + regionalWithout(x, y, keep) - zs[k]) ** 2;
        n++;
      }
    }
    console.log(`${String(radius).padStart(8)} | ${String(n).padStart(7)} | ${Math.sqrt(localSum / n).toFixed(2).padStart(15)} | ${Math.sqrt(regionalSum / n).toFixed(2).padStart(21)}`);
  }
}

main();
