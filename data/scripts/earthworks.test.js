const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildGradeChains, gradeKind } = require('./grade.js');
const { halfWidthOf } = require('./roadRules.js');
const { NEED, ROADS, WATERWAYS, buildEarthworks, earthworkBox, liftString } = require('./earthworks.js');

const close = (a, b, eps = 0.011, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b}`);
const line = (id, coordinates, properties, nodes) => ({ type: 'Feature', id, properties, geometry: { type: 'LineString', coordinates }, osm: { nodes } });

/** Runs grades and earthworks over features. */
function plan(features, groundAt) {
  const ways = features.filter((f) => gradeKind(f.properties))
    .map((f) => ({ id: f.id, kind: gradeKind(f.properties), layer: f.properties.layer, highway: f.properties.highway, half: halfWidthOf(f.properties), coords: f.geometry.coordinates, nodes: f.osm.nodes }));
  const { grades } = buildGradeChains(ways, groundAt);
  return { grades, ...buildEarthworks(features, grades, groundAt) };
}

/** A 30 m bridge from x = 0 to 30 with 100 m approaches, over a way along x = 15. */
const scene = (under, extra = []) => [
  line('bridge', [[0, 0], [30, 0]], { highway: 'tertiary', bridge: 'yes', layer: '1' }, [2, 3]),
  line('west', [[-100, 0], [0, 0]], { highway: 'tertiary' }, [1, 2]),
  line('east', [[30, 0], [130, 0]], { highway: 'tertiary' }, [3, 4]),
  line('under', [[15, -100], [15, 100]], under, [10, 11]),
  ...extra,
];
const of = (works, id) => works.earthworks.find((e) => e.id === id);

test('over a road, half of the shortfall lifts the bridge and half cuts the road, with 6% ramps', () => {
  const works = plan(scene({ highway: 'residential' }), () => 100);
  assert.equal(works.crossings.length, 1);
  const [c] = works.crossings;
  assert.equal(c.separation, 0);
  close(c.lift, 2.9); close(c.cut, 2.9);
  // Plateau: 3.25 + 1 + 2.9 * 1.5 = 8.6 m around the crossing, then 6%: 15 m from it the ends are 6.4 m down the ramp.
  const lift = works.lifts.get('bridge');
  close(lift[0][1], 2.9 - 6.4 * 0.06, 0.02);
  const west = of(works, 'fill:west');
  close(west.dz[west.dz.length - 1], lift[0][1], 0.011, 'the embankment meets the deck');
  close(-west.path[0][0], (2.9 / 0.06) - 6.4, 2.6, 'and runs out at 6%');
  close(west.core, 5);
  assert.equal(west.ends.length, 1);
  const cut = of(works, 'cut:under');
  close(Math.max(...cut.dz), 2.9);
  assert.equal(cut.dz[0], 0);
  assert.equal(cut.dz[cut.dz.length - 1], 0);
});

test('over a path or a stream only the way below moves, and the road behind the bridge keeps its height', () => {
  for (const [tags, need] of [[{ highway: 'footway' }, NEED.path], [{ waterway: 'stream' }, NEED.water]]) {
    const works = plan(scene(tags), () => 100);
    assert.equal(works.lifts.size, 0);
    close(Math.max(...of(works, 'cut:under').dz), need);
  }
  const short = [
    line('bridge', [[0, 0], [8, 0]], { highway: 'tertiary', bridge: 'yes', layer: '1' }, [2, 3]),
    line('west', [[-100, 0], [0, 0]], { highway: 'tertiary' }, [1, 2]),
    line('east', [[8, 0], [100, 0]], { highway: 'tertiary' }, [3, 4]),
    line('under', [[4, -100], [4, 100]], { highway: 'footway' }, [10, 11]),
  ];
  const west = of(plan(short, () => 100), 'fill:west');
  assert.ok(west.dz.every((v) => v === 0) && west.path[0][0] < -4, 'a fill of 0 holds the approach against the cutting');
});

test('no earthwork where there is room, a shared node, the same layer, a tunnel or an undrawn way', () => {
  const valley = (x) => (x > 5 && x < 25 ? 90 : 100);
  const roomy = plan(scene({ highway: 'residential' }), valley);
  assert.equal(roomy.lifts.size, 0);
  assert.ok(roomy.earthworks.length === 2 && roomy.earthworks.every((e) => e.mode === 'fill' && e.dz.every((v) => v === 0)), 'only the approaches level out');
  const flat = () => 100;
  for (const tags of [{ highway: 'residential', layer: '1' }, { highway: 'residential', tunnel: 'yes' }, { highway: 'proposed' }, { waterway: 'stream', layer: '-1' }]) {
    assert.equal(plan(scene(tags), flat).crossings.length, 0, JSON.stringify(tags));
  }
  const joined = [line('bridge', [[0, 0], [15, 0], [30, 0]], { highway: 'tertiary', bridge: 'yes' }, [2, 9, 3]), line('under', [[15, -50], [15, 0], [15, 50]], { highway: 'residential' }, [10, 9, 11])];
  assert.equal(plan(joined, flat).crossings.length, 0);
});

test('a side road joins the ramp at its height, and a path that joins a road does not drag it down', () => {
  const side = line('side', [[-20, 0], [-20, 80]], { highway: 'service' }, [5, 6]);
  const west = line('west', [[-100, 0], [-20, 0], [0, 0]], { highway: 'tertiary' }, [1, 5, 2]);
  const roads = plan([...scene({ highway: 'residential' }).filter((f) => f.id !== 'west'), west, side], () => 100);
  const onWest = of(roads, 'fill:west'), at = onWest.path.findIndex(([x]) => x === -20);
  close(of(roads, 'fill:side').dz[0], at >= 0 ? onWest.dz[at] : 2.9 - (6.4 + 20) * 0.06, 0.02);

  // The path below climbs to a road 20 m from the crossing.
  const features = scene({ highway: 'footway' }).filter((f) => f.id !== 'under');
  const works = plan([...features, line('under', [[15, -100], [15, 25]], { highway: 'footway' }, [10, 11]), line('street', [[-50, 25], [15, 25], [80, 25]], { highway: 'residential' }, [20, 11, 21])], () => 100);
  assert.equal(of(works, 'cut:street'), undefined);
  const cut = of(works, 'cut:under');
  close(cut.dz[cut.dz.length - 1], 0);
  close(Math.max(...cut.dz), 3.8);
});

test('liftString: a piece of a cut way starts counting at its own first point', () => {
  const lift = [[0, 1], [10, 2], [30, 0]];
  assert.equal(liftString(lift), '0 1 10 2 30 0');
  assert.equal(liftString(lift, 5, 10), '0 1.5 5 2 10 1.5');
});

test('widths and layers match the client', async () => {
  const { roadStyle } = await import('../../client/src/town/roadStyles.ts');
  for (const [highway, [width, layer]] of Object.entries(ROADS)) {
    const style = roadStyle({ highway });
    assert.deepEqual([style.width, style.layer], [width, layer], highway);
  }
  const { waterwayWidth } = await import('../../client/src/town/water.ts');
  for (const [waterway, width] of Object.entries(WATERWAYS)) assert.equal(waterwayWidth({ waterway }), width);
});

// The town itself, when it is on this machine: the ground is read from its tiles.
const TOWN = path.join(__dirname, '..', 'town_meters_rosh_haayin.geojson'), TILES = path.join(__dirname, '..', 'tiles', 'rosh_haayin');
test('Rosh HaAyin: every crossing ends up with its clearance', { skip: !fs.existsSync(TOWN) || !fs.existsSync(TILES) }, async () => {
  const { createHeightField } = await import('../../client/src/scene/heightField.ts');
  const field = createHeightField(0, 500);
  field.setEnabled(true);
  for (const file of fs.readdirSync(TILES).filter((n) => n.endsWith('.geojson'))) {
    const { tile, heights } = JSON.parse(fs.readFileSync(path.join(TILES, file)));
    if (heights) field.add(tile.tx, tile.ty, heights);
  }
  const groundAt = (x, y) => field.groundAt(x, -y);
  const works = plan(JSON.parse(fs.readFileSync(TOWN)).features.map((f) => ({ osm: {}, ...f })), groundAt);
  const short = works.crossings.filter((c) => c.cut > 0), count = (kind) => short.filter((c) => c.under.kind === kind).length;
  assert.deepEqual([short.length, count('road'), count('path'), count('water')], [49, 18, 12, 19]);

  const find = (a, b) => works.crossings.find((c) => c.bridge.id === `way/${a}` && c.under.id === `way/${b}`);
  const near = (c, separation, lift, cut) => { close(c.separation, separation, 0.05); close(c.lift, lift, 0.05); close(c.cut, cut, 0.05); };
  near(find(750178918, 448730197), 0, 2.9, 2.9);
  near(find(132212918, 311235416), 1.7, 2.04, 2.04);
  near(find(132212918, 28826883), 0, 2.9, 2.9);
  near(find(794294969, 343472165), 0, 0, 3.8);
  near(find(492574179, 492574754), 0.14, 0, 2.16);
  near(find(397076519, 480351885), 3.03, 0, 0.77);
  const shabazi = works.lifts.get('way/750178918');
  close(shabazi[0][1], 2.82, 0.02); close(shabazi[shabazi.length - 1][1], 2.88, 0.02);

  const moveAt = (way, s) => {
    const points = works.moved.get(way);
    if (!points) return 0;
    const i = Math.max(1, points.findIndex((p) => p.s >= s)), a = points[i - 1], b = points[i];
    return a.dz + (b.dz - a.dz) * (s - a.s) / (b.s - a.s);
  };
  for (const c of short) {
    const now = c.separation + moveAt(c.bridge, c.sA) - moveAt(c.under, c.sB);
    assert.ok(now > NEED[c.under.kind] - 0.02, `${c.bridge.id} over ${c.under.id}: ${now.toFixed(2)} of ${NEED[c.under.kind]}`);
  }
  for (const e of works.earthworks) assert.ok(earthworkBox(e).every(Number.isFinite) && e.path.length === e.h.length && e.h.length === e.dz.length);
});
