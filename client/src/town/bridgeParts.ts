import * as THREE from 'three';
import type { TownFeature } from '@town-navigator/shared';
import type { HeightField } from '../scene/heightField.ts';
import { distanceToSegment } from './geometry.ts';
import { BRIDGE_SIDE, type BridgeDeck, type StreetSegment } from './roads.ts';
import { Batch, type V3 } from './tunnels.ts';
import { waterwayWidth } from './water.ts';

export const PARAPET_COLOR = 0xa9adb2;
const PIER_SPACING = 25;    // meters between piers at most
const PIER_LENGTH = 1;      // along the deck
const PIER_SHARE = 0.6;     // of the deck's width
const PIER_FROM = 1;        // meters of room under the deck from which a pier is worth it
const PIER_CLEARANCE = 1.5; // meters past the shoulder of whatever runs under the bridge
const SHOULDER = 1;         // as in data/scripts/earthworks.js
const FOOT = 0.5;           // meters a pier or a wall reaches into the ground
const SLIDE = 12;           // meters a pier may move along the deck to stand clear
const WALL_STEP = 0.5;
const MIN_WALL = 0.02;

export interface Pier { x: number; z: number; /** Unit vector along the deck. */ dx: number; dz: number; halfWidth: number; top: number; bottom: number }

interface Line { ax: number; az: number; bx: number; bz: number; halfWidth: number }

/** What runs under bridges in these features: the drawn waterways, next to the roads' segments. */
export function waterLines(features: TownFeature[]): Line[] {
  const out: Line[] = [];
  for (const { geometry, properties } of features) {
    const width = geometry.type === 'LineString' && properties.waterway ? waterwayWidth(properties) : null;
    if (width === null || geometry.type !== 'LineString') continue;
    const c = geometry.coordinates;
    for (let i = 0; i + 1 < c.length; i++) out.push({ ax: c[i][0], az: -c[i][1], bx: c[i + 1][0], bz: -c[i + 1][1], halfWidth: width / 2 });
  }
  return out;
}

/** Piers under a deck: 25 m apart or less, only where there is room under it, each slid clear of the ways below. */
export function planPiers(deck: BridgeDeck, below: Line[], field: Pick<HeightField, 'heightAt'>): Pier[] {
  const { points, halfWidth, surface } = deck;
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  const length = at[at.length - 1], spans = Math.ceil(length / PIER_SPACING), half = halfWidth * PIER_SHARE;
  const pierAt = (s: number): Pier | null => {
    let i = 1;
    while (i < at.length - 1 && at[i] < s) i++;
    const a = points[i - 1], b = points[i], l = at[i] - at[i - 1], t = (s - at[i - 1]) / l;
    const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t, dx = (b.x - a.x) / l, dz = (b.z - a.z) / l;
    const top = a.y + (b.y - a.y) * t + surface - BRIDGE_SIDE;
    const across = [-1, -0.5, 0, 0.5, 1].map(u => [x + dz * half * u, z - dx * half * u]);
    const ground = Math.min(...across.map(([px, pz]) => field.heightAt(px, pz)));
    if (top - ground <= PIER_FROM) return null;
    const clear = across.every(([px, pz]) => below.every(w =>
      distanceToSegment(px, pz, w.ax, w.az, w.bx, w.bz) >= w.halfWidth + SHOULDER + PIER_CLEARANCE + PIER_LENGTH / 2));
    return clear ? { x, z, dx, dz, halfWidth: half, top, bottom: ground - FOOT } : null;
  };
  const piers: Pier[] = [];
  for (let k = 1; k < spans; k++) {
    for (let slide = 0; slide <= SLIDE; slide++) {
      const s = (length * k) / spans;
      const pier = [s + slide, s - slide].filter(v => v > 2 && v < length - 2).map(pierAt).find(p => p !== null);
      if (pier) { piers.push(pier); break; }
    }
  }
  return piers;
}

export interface BridgeKit {
  /** Piers, abutments and parapets, colored per vertex. */
  concrete: THREE.MeshLambertMaterial;
  /** Railings and the posts of guardrails. */
  steel: THREE.MeshLambertMaterial;
  /** The guardrails' beams. */
  beam: THREE.MeshLambertMaterial;
}

export function createBridgeKit(): BridgeKit {
  return {
    concrete: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    steel: new THREE.MeshLambertMaterial({ color: 0x5b636c }),
    beam: new THREE.MeshLambertMaterial({ color: 0xc9ced3, side: THREE.DoubleSide }),
  };
}

const gray = new THREE.Color(PARAPET_COLOR);
const grays: [THREE.Color, THREE.Color, THREE.Color, THREE.Color] = [gray, gray, gray, gray];

/** A box around a line from a to b, `half` to each side, from `low` to `high` above the line. Ends are closed with `caps`. */
export function addBar(out: Batch, a: V3, b: V3, half: number, low: number, high: number, caps = false): void {
  const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1, sx = (b[2] - a[2]) / l, sz = -(b[0] - a[0]) / l;
  const p = (e: V3, side: number, y: number): V3 => [e[0] + sx * half * side, e[1] + y, e[2] + sz * half * side];
  const face = (n: V3, ...c: [V3, V3, V3, V3]) => out.quad(c, [n, n, n, n], grays);
  for (const side of [1, -1]) face([sx * side, 0, sz * side], p(a, side, low), p(b, side, low), p(b, side, high), p(a, side, high));
  face([0, 1, 0], p(a, 1, high), p(b, 1, high), p(b, -1, high), p(a, -1, high));
  face([0, -1, 0], p(a, 1, low), p(b, 1, low), p(b, -1, low), p(a, -1, low));
  if (!caps) return;
  const ux = (b[0] - a[0]) / l, uz = (b[2] - a[2]) / l;
  face([-ux, 0, -uz], p(a, 1, low), p(a, -1, low), p(a, -1, high), p(a, 1, high));
  face([ux, 0, uz], p(b, 1, low), p(b, -1, low), p(b, -1, high), p(b, 1, high));
}

/** A concrete face along a line of points, each with its low and high end. Nothing where the two meet. */
function addWall(out: Batch, line: { x: number; z: number; low: number; high: number }[], n: V3): void {
  for (let i = 0; i + 1 < line.length; i++) {
    const p = line[i], q = line[i + 1];
    if (p.high - p.low < MIN_WALL && q.high - q.low < MIN_WALL) continue;
    out.quad([[p.x, p.low - 0.1, p.z], [q.x, q.low - 0.1, q.z], [q.x, q.high, q.z], [p.x, p.high, p.z]], [n, n, n, n], grays);
  }
}

/** The faces where the bridges meet the ground behind them: from the deck, or the embankment beside it, down to the ground under it. */
function addAbutments(out: Batch, deck: BridgeDeck, field: HeightField): void {
  const { points, halfWidth, surface } = deck, last = points.length - 1;
  for (const [end, i, j] of [[deck.ends[0], 0, 1], [deck.ends[1], last, last - 1]] as const) {
    if (!end) continue;
    const { x, z, y } = points[i], l = Math.hypot(x - points[j].x, z - points[j].z);
    const dx = (x - points[j].x) / l, dz = (z - points[j].z) / l; // away from the bridge
    const portal = field.coversIn(x, z, x, z).flatMap(c => c.portals).find(p => p.abutment && Math.hypot(p.x - x, p.z - z) < 0.1);
    const reach = Math.max(halfWidth, portal?.reach ?? 0), n = Math.ceil(reach / WALL_STEP);
    const at = (u: number) => {
      const px = x + dz * u, pz = z - dx * u;
      const behind = field.heightAt(px, pz, { x: px + dx * 0.02, z: pz + dz * 0.02 }), under = field.heightAt(px, pz, { x: px - dx * 0.02, z: pz - dz * 0.02 });
      const carries = Math.abs(u) <= halfWidth; // under the deck it reaches into the ground
      return { u, x: px, z: pz, high: carries ? y + surface - 0.02 : Math.max(behind, under), low: carries ? Math.min(behind, under, y + surface - BRIDGE_SIDE) - FOOT : under };
    };
    // Halves every step the wall takes down to a few millimeters: it jumps at the deck's edge and at the held strip's.
    const line = [at(-reach)];
    const upTo = (q: ReturnType<typeof at>) => {
      const p = line[line.length - 1];
      if (q.u - p.u > 0.004 && Math.abs((q.high - q.low) - (p.high - p.low)) > 0.6) { upTo(at((p.u + q.u) / 2)); upTo(q); } else line.push(q);
    };
    for (let k = 1; k <= 2 * n; k++) upTo(at((k - n) / n * reach));
    addWall(out, line, [-dx, 0, -dz]);
  }
}

/** Walls beside a road that keeps its height next to a cutting. Of the earthworks in a rectangle, the stretches that start in it. */
function addHoldingWalls(out: Batch, field: HeightField, [minX, minZ, maxX, maxZ]: [number, number, number, number]): void {
  for (const { holds } of field.coversIn(minX, minZ, maxX, maxZ)) {
    for (const [a, b, c, d] of holds ?? []) {
      for (const [p, q, other] of [[a, d, b], [b, c, a]]) {
        if (p[0] < minX || p[0] >= maxX || p[1] < minZ || p[1] >= maxZ) continue;
        if (!field.coversIn(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])).some(e => e.cut)) continue;
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (l < 1e-6) continue;
        let ox = (q[1] - p[1]) / l, oz = -(q[0] - p[0]) / l;
        if (ox * (other[0] - p[0]) + oz * (other[1] - p[1]) > 0) { ox = -ox; oz = -oz; }
        const n = Math.ceil(l / WALL_STEP);
        addWall(out, Array.from({ length: n + 1 }, (_, k) => {
          const x = p[0] + (q[0] - p[0]) * k / n, z = p[1] + (q[1] - p[1]) * k / n;
          // Read from inside the stretch: its ends lie on the line where the bridge begins.
          const t = Math.min(Math.max(k / n, 0.02), 0.98), ix = p[0] + (q[0] - p[0]) * t, iz = p[1] + (q[1] - p[1]) * t;
          return { x, z, high: field.heightAt(x, z, { x: ix - ox * 0.01, z: iz - oz * 0.01 }), low: field.heightAt(x, z, { x: ix + ox * 0.01, z: iz + oz * 0.01 }) };
        }), [ox, 0, oz]);
      }
    }
  }
}

/** Collects the concrete of a tile's bridges: piers, abutments and the walls that hold roads up beside cuttings. */
export function addBridgeConcrete(
  out: Batch, decks: BridgeDeck[], segments: StreetSegment[], features: TownFeature[], field: HeightField, area: [number, number, number, number],
): void {
  const below = [...segments.filter(s => s.ya === undefined), ...waterLines(features)];
  for (const deck of decks) {
    for (const p of planPiers(deck, below, field)) {
      const across = [p.dz * p.halfWidth, -p.dx * p.halfWidth];
      addBar(out, [p.x - across[0], 0, p.z - across[1]], [p.x + across[0], 0, p.z + across[1]], PIER_LENGTH / 2, p.bottom, p.top, true);
    }
    addAbutments(out, deck, field);
  }
  addHoldingWalls(out, field, area);
}

/** The deck's height at a point on it, undefined beside it and past the bridge's ends. Read from the center line, so a car
 *  doesn't hop between two stretches at a bend. `off` says how much the point belongs to another deck that is there too: 0 on
 *  the center line to 1 at the edge, and 1 more past the end of a piece that goes on in another. */
export function deckFloor({ points, halfWidth, ends }: BridgeDeck, x: number, z: number): { y: number; off: number } | undefined {
  let closest = Infinity, y = 0, past = 0, end = false;
  const last = points.length - 2;
  for (let i = 0; i <= last; i++) {
    const a = points[i], b = points[i + 1], dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz);
    if (l === 0) continue;
    const raw = ((x - a.x) * dx + (z - a.z) * dz) / (l * l), t = Math.min(1, Math.max(0, raw));
    const r = Math.hypot(x - a.x - t * dx, z - a.z - t * dz);
    if (r >= closest) continue;
    closest = r;
    y = a.y + (b.y - a.y) * t;
    past = i === 0 && raw < 0 ? -raw * l : i === last && raw > 1 ? (raw - 1) * l : 0;
    end = raw < 0 ? ends[0] : ends[1];
  }
  return closest > halfWidth || (past > 0 && end) ? undefined : { y, off: closest / halfWidth + (past > 0 ? 1 : 0) };
}

const FORK = 1.5; // meters of height that being off a deck's center counts for, where decks fork: they part faster sideways than in height

/** The deck a car at height y is on or could step onto at a point: the closest in height, and at a fork the one it follows. */
export function deckUnder(decks: BridgeDeck[], x: number, z: number, y: number): number | undefined {
  let best: number | undefined, least = Infinity;
  for (const deck of decks) {
    const floor = deckFloor(deck, x, z);
    if (!floor) continue;
    const cost = Math.abs(floor.y - y) + floor.off * FORK;
    if (cost < least) { least = cost; best = floor.y; }
  }
  return best;
}

/** The arch-like limit for the chase camera under a bridge (TN-55): the deck's underside, rising away from its edges so the camera
 *  glides down to it. For a car at height y that drives under the deck; undefined elsewhere. World height. */
export function underDeck(decks: BridgeDeck[], x: number, z: number, y: number): number | undefined {
  let lowest: number | undefined;
  for (const { points, halfWidth, surface } of decks) {
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i], b = points[i + 1], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
      const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / l2));
      const past = Math.max(0, Math.hypot(x - a.x - t * dx, z - a.z - t * dz) - halfWidth);
      const underside = a.y + (b.y - a.y) * t + surface - BRIDGE_SIDE;
      if (past > DECK_ZONE || underside - y < DECK_MIN_ROOM) continue;
      const limit = underside + past * DECK_RISE;
      if (lowest === undefined || limit < lowest) lowest = limit;
    }
  }
  return lowest;
}
const DECK_ZONE = 20, DECK_RISE = 0.5; // as in front of a tunnel (tunnels.ts)
const DECK_MIN_ROOM = 2.5;             // meters a car needs under a deck: with less, it is beside the bridge, not under it

