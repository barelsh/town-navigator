// Which OSM areas count as ground surfaces, shared by the normalizer and the tiler.

// First match wins, so a pitch drawn inside a park is a pitch.
const SURFACE_RULES = [
  ['pool', { leisure: ['swimming_pool'] }],
  ['water', { natural: ['water'], water: '*' }],
  ['parking', { amenity: ['parking'] }],
  ['pitch', { leisure: ['pitch'] }],
  ['track', { leisure: ['track'] }],
  ['playground', { leisure: ['playground'] }],
  ['grass', { leisure: ['park', 'garden', 'dog_park'], landuse: ['grass'] }],
  ['forest', { landuse: ['forest'], natural: ['wood'] }],
  ['orchard', { landuse: ['orchard'] }],
  ['scrub', { natural: ['scrub'] }],
  ['meadow', { landuse: ['meadow'] }],
  ['cemetery', { landuse: ['cemetery'] }],
  ['farmland', { landuse: ['farmland'] }],
  ['construction', { landuse: ['construction'] }],
  ['quarry', { landuse: ['quarry'] }],
  ['paved', { landuse: ['industrial', 'commercial', 'retail'], leisure: ['sports_centre'] }],
];

/** The kind of an area's tags, or undefined when it isn't drawn. */
function surfaceKindOf(tags) {
  for (const [kind, match] of SURFACE_RULES) {
    for (const [key, values] of Object.entries(match)) {
      const value = tags?.[key];
      if (value !== undefined && (values === '*' || values.includes(value))) return kind;
    }
  }
  return undefined;
}

const WATERWAY_TYPES = new Set(['river', 'stream', 'canal', 'drain', 'ditch']);
const isTreePoint = (f) => f.geometry?.type === 'Point' && f.properties?.natural === 'tree';

module.exports = { SURFACE_RULES, surfaceKindOf, WATERWAY_TYPES, isTreePoint };
