const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildGradeChains, gradeKind } = require('./grade.js');
const { buildEarthworks, insetPortals, styleOf } = require('./earthworks.js');

const line = (id, coordinates, properties, nodes) => ({ type: 'Feature', id, properties, geometry: { type: 'LineString', coordinates }, osm: { nodes } });
function plan(features, groundAt) {
  const ways = features.filter((f) => gradeKind(f.properties))
    .map((f) => ({ id: f.id, kind: gradeKind(f.properties), layer: f.properties.layer, coords: f.geometry.coordinates, nodes: f.osm.nodes }));
  const { grades } = buildGradeChains(ways, groundAt);
  return { grades, ...buildEarthworks(features, grades, groundAt) };
}
/** A 24 m footway tunnel along y under a secondary road along x, with a footway on each side. */
const scene = (extra = []) => [
  line('tunnel', [[0, -12], [0, 12]], { highway: 'footway', tunnel: 'yes', layer: '-1' }, [2, 3]),
  line('south', [[0, -100], [0, -12]], { highway: 'footway' }, [1, 2]),
  line('north', [[0, 12], [0, 100]], { highway: 'footway' }, [3, 4]),
  line('road', [[-100, 0], [100, 0]], { highway: 'secondary' }, [10, 11]),
  ...extra,
];
const of = (works, id) => works.earthworks.find((e) => e.id === id);

test('a path tunnel under a road goes down until its slab is under the road, and its paths ramp down at 12%', () => {
  const works = plan(scene(), () => 100), [u] = works.underpasses;
  // The road's edge is 7.5 m from each portal, where the 10% dip has already won 0.75 m.
  assert.ok(Math.abs(u.drop - (3.8 - 0.75)) < 0.1, String(u.drop));
  assert.ok(Math.abs(works.grades.get('tunnel').h0 - (100 - u.drop)) < 1e-9);
  assert.equal(of(works, 'cut:road'), undefined);
  const north = of(works, 'cut:north');
  assert.ok(Math.abs(north.dz[0] - u.drop) < 0.011);
  assert.equal(north.ends.length, 1);
  assert.deepEqual(north.ends[0].slice(0, 4), [0, 12, 0, 1]);
  const length = north.path.at(-1)[1] - 12;
  assert.ok(Math.abs(length - (u.drop / 0.12 + 1.5)) < 2.6, String(length));
});

test('the ramp is steeper where a road is close, and level with it there', () => {
  const works = plan([...scene().filter((f) => f.id !== 'north'),
    line('north', [[0, 12], [0, 30]], { highway: 'footway' }, [3, 4]),
    line('street', [[-50, 30], [0, 30], [50, 30]], { highway: 'residential' }, [20, 4, 21])], () => 100);
  assert.equal(of(works, 'cut:street'), undefined);
  assert.equal(of(works, 'cut:north').dz.at(-1), 0);
});

test('nothing moves without a way on top, or where the tunnel is deep enough', () => {
  assert.equal(plan(scene().filter((f) => f.id !== 'road'), () => 100).underpasses.length, 0);
  assert.equal(plan(scene(), (x, y) => (Math.abs(y) < 11 ? 105 : 100)).underpasses.length, 0);
});

test('a portal that nothing leads into gets a ramp of its own', () => {
  const works = plan(scene().filter((f) => f.id !== 'south'), () => 100);
  assert.equal(works.earthworks.filter((e) => e.id.startsWith('cut:tunnel@')).length, 1);
});

test('a path across the portal moves it inward by its half width, but never to the road', () => {
  const features = scene([line('cycle', [[-50, 12], [0, 12], [50, 12]], { highway: 'cycleway' }, [30, 3, 31])]);
  const [open] = insetPortals(features);
  assert.equal(open.id, 'tunnel@open1');
  assert.deepEqual(open.geometry.coordinates, [[0, 12], [0, 10.5]]);
  assert.deepEqual(features[0].geometry.coordinates[1], [0, 10.5]);
  assert.equal(open.properties.tunnel, undefined);
  const works = plan(features, () => 100);
  assert.equal(works.underpasses.length, 1);
});

const TOWN = path.join(__dirname, '..', 'town_meters_rosh_haayin.geojson'), TILES = path.join(__dirname, '..', 'tiles', 'rosh_haayin');
/** The app's height field over the whole town, with every tunnel's cover and every earthwork. */
async function loadField() {
  const { createHeightField } = await import('../../client/src/scene/heightField.ts');
  const { coverOf, planBores } = await import('../../client/src/town/tunnels.ts');
  const index = JSON.parse(fs.readFileSync(path.join(TILES, 'rosh_haayin_index.json')));
  const field = createHeightField(index.heights.min, 500);
  field.setEnabled(true);
  const tiles = index.tiles.map((t) => JSON.parse(fs.readFileSync(path.join(TILES, t.file))));
  for (const { tile, heights } of tiles) if (heights) field.add(tile.tx, tile.ty, heights);
  for (const { tile, features, earthworks } of tiles) {
    field.setCovers(tile.tx, tile.ty, planBores(features, field).bores.map(coverOf));
    field.setEarthworks(tile.tx, tile.ty, earthworks ?? []);
  }
  return field;
}

test('Rosh HaAyin: no road or path over a path tunnel is lifted by it', { skip: !fs.existsSync(TOWN) || !fs.existsSync(TILES) }, async () => {
  const field = await loadField();
  const { features } = JSON.parse(fs.readFileSync(TOWN));
  const over = { 'way/750066022': ['way/512333368', 'way/510386705'], 'way/998175246': ['way/449123700', 'way/449123701', 'way/750178928', 'way/750047804', 'way/1198102383'],
    'way/531914257': ['way/61836639', 'way/311235407'], 'way/998677370': ['way/662563836'] };
  for (const [tunnel, ids] of Object.entries(over)) {
    const [ax, ay] = features.find((f) => f.id === tunnel).geometry.coordinates[0];
    for (const id of ids) {
      const f = features.find((g) => g.id === id), c = f.geometry.coordinates, half = styleOf(f.properties).width / 2;
      for (let i = 1; i < c.length; i++) {
        const dx = c[i][0] - c[i - 1][0], dy = c[i][1] - c[i - 1][1], l = Math.hypot(dx, dy);
        for (let d = 0; d < l; d += 0.5) for (const o of [-half, 0, half]) {
          const x = c[i - 1][0] + (dx * d - dy * o) / l, y = c[i - 1][1] + (dy * d + dx * o) / l;
          if (Math.hypot(x - ax, y - ay) > 80) continue;
          const up = field.heightAt(x, -y) - field.groundAt(x, -y);
          assert.ok(up < 0.06, `${id} is ${up.toFixed(2)} m up at ${x.toFixed(0)}, ${y.toFixed(0)}`);
        }
      }
    }
  }
});

test('Rosh HaAyin: the earth over a tunnel and the cutting beside it meet without a crack', { skip: !fs.existsSync(TOWN) || !fs.existsSync(TILES) }, async () => {
  const field = await loadField();
  // Along the lines of the 2.5 m mesh between the link road and way/998677370's east portal, read from both sides.
  for (let x = -1480; x <= -1467.5; x += 2.5) for (let y = -1530; y <= -1517.5; y += 2.5) for (const t of [0.625, 1.25, 1.875]) {
    const portal = field.coversIn(x, -y, x, -y).flatMap((c) => c.portals).some((p) => Math.abs((x - p.x) * p.dx + (-y - p.z) * p.dz) < 4);
    if (portal) continue; // the ground steps there, behind the headwall
    for (const [px, py, dx, dy] of [[x, y + t, 1e-4, 0], [x + t, y, 0, 1e-4]]) {
      const gap = Math.abs(field.heightAt(px + dx, -(py + dy)) - field.heightAt(px - dx, -(py - dy)));
      assert.ok(gap < 0.01, `${gap.toFixed(3)} m at ${px}, ${py}`);
    }
  }
});
