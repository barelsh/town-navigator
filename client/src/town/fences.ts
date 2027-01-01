import type { HeightField } from '../scene/heightField.ts';
import { addBar, type BridgeKit } from './bridgeParts.ts';
import { distanceToSegment } from './geometry.ts';
import { deckOf, type BridgeDeck, type StreetSegment } from './roads.ts';
import { Batch, framesOf, type V3 } from './tunnels.ts';
import type * as THREE from 'three';

/** One stretch of a fence, from a to b, with the height of the road's edge it stands on at each end. */
export interface Fence { ax: number; az: number; bx: number; bz: number; ya: number; yb: number; kind: 'parapet' | 'guardrail' }

const STEP = 2;          // meters between samples, and between posts
const INSET = 0.15;      // meters from the road's edge to the fence's middle
// A guardrail stands where the ground this far outside the edge is more than this much lower than the road. The second one is
// for embankments: past the shoulder their slope falls only 0.67 m in the first 2 m, however high they are.
const DROPS = [[2, 1], [3.5, 1.5]];
const BESIDE = 0.6;      // meters outside the edge where another road opens a gap…
const AHEAD = 0.3;       // meters into another road before it counts: one that only meets this road's end is not beside it
const MERGING = 2;       // the same for a road the edge itself runs into: as far as a fence stops a car (collision.ts)
const SAME_LEVEL = 1;    // …if its surface is within this of the road
const MIN_RUN = 4, MIN_GAP = 4;
const MIN_DECK_RUN = 1;  // a bridge keeps its short stretches too, between two gaps beside a merging ramp: there is a drop behind them

interface Edge { x: number; z: number; y: number }
interface Line { points: Edge[]; halfWidth: number; own: Set<StreetSegment>; deck: boolean }

/** Roads that are not bridges, as lines of points on the ground at most 2 m apart: runs of segments that follow each other. */
function groundLines(segments: StreetSegment[]): Line[] {
  const out: Line[] = [];
  let line: Line | null = null, last: StreetSegment | null = null;
  for (const s of segments) {
    if (!s.drivable || s.ya !== undefined || (s.ax === s.bx && s.az === s.bz)) { line = last = null; continue; }
    if (!line || !last || last.bx !== s.ax || last.bz !== s.az || last.halfWidth !== s.halfWidth || last.name !== s.name) {
      out.push(line = { points: [{ x: s.ax, z: s.az, y: 0 }], halfWidth: s.halfWidth, own: new Set(), deck: false });
    }
    line.own.add(s);
    const n = Math.ceil(Math.hypot(s.bx - s.ax, s.bz - s.az) / STEP);
    for (let k = 1; k <= n; k++) line.points.push({ x: s.ax + (s.bx - s.ax) * k / n, z: s.az + (s.bz - s.az) * k / n, y: 0 });
    last = s;
  }
  return out;
}

/** A deck's points at most 2 m apart. */
function deckLine({ points, halfWidth, surface }: BridgeDeck, segments: StreetSegment[]): Line {
  const out: Edge[] = [{ ...points[0], y: points[0].y + surface }];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / STEP - 1e-6));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, z: a.z + (b.z - a.z) * k / n, y: a.y + (b.y - a.y) * k / n + surface });
  }
  // Its own segments lie on its line.
  const own = new Set(segments.filter(s => s.ya !== undefined && s.halfWidth === halfWidth
    && [[s.ax, s.az], [s.bx, s.bz]].every(([x, z]) => points.some(p => Math.hypot(p.x - x, p.z - z) < 0.05))));
  return { points: out, halfWidth, own, deck: true };
}

/**
 * The fences of a tile (TN-55): a parapet along both edges of every bridge deck, and a guardrail along any drivable road's edge
 * with a drop beside it. Both open where another road lies beside or under the edge at about the same height.
 */
export function planFences(segments: StreetSegment[], decks: BridgeDeck[], field: Pick<HeightField, 'heightAt'>): Fence[] {
  const fences: Fence[] = [];
  /** Another road at this height just outside the edge: what kind of gap it opens. */
  const openAt = (x: number, z: number, y: number, own: Set<StreetSegment>, within = SAME_LEVEL): 'road' | 'path' | null => {
    let open: 'road' | 'path' | null = null;
    for (const s of segments) {
      if (own.has(s) || open === 'road') continue;
      if (x < Math.min(s.ax, s.bx) - s.halfWidth || x > Math.max(s.ax, s.bx) + s.halfWidth
        || z < Math.min(s.az, s.bz) - s.halfWidth || z > Math.max(s.az, s.bz) + s.halfWidth) continue;
      if (distanceToSegment(x, z, s.ax, s.az, s.bx, s.bz) > s.halfWidth) continue;
      const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz, along = ((x - s.ax) * dx + (z - s.az) * dz) / (l2 || 1);
      if (Math.abs(along - 0.5) * Math.sqrt(l2) > Math.sqrt(l2) / 2 - AHEAD) continue; // the road this one goes on in
      const t = Math.min(1, Math.max(0, along));
      const level = s.ya !== undefined ? deckOf(s, t) : field.heightAt(x, z);
      if (Math.abs(level - y) <= within) open = s.drivable ? 'road' : open ?? 'path';
    }
    return open;
  };
  for (const { points, halfWidth, own, deck } of [...groundLines(segments), ...decks.map(d => deckLine(d, segments))]) {
    const frames = framesOf(points), n = frames.length;
    for (const side of [1, -1]) {
      const at = (k: number, out: number) => {
        const f = frames[k], u = side * (halfWidth + out);
        return [f.at.x + f.nx * u, f.at.z + f.nz * u];
      };
      const stands: boolean[] = [], keep: boolean[] = [], edges: Edge[] = []; // keep: a drivable road's gap, never closed
      for (let k = 0; k < n; k++) {
        const [x, z] = at(k, -INSET), y = deck ? points[k].y : field.heightAt(x, z);
        edges.push({ x, z, y });
        const wanted = deck || DROPS.some(([out, drop]) => { const [dx, dz] = at(k, out); return field.heightAt(dx, dz) < y - drop; });
        const [bx, bz] = at(k, BESIDE);
        const on = wanted ? openAt(x, z, y, own, MERGING) : null; // the edge itself, where two decks merge
        const open = on === 'road' ? on : wanted ? openAt(bx, bz, y, own) : null;
        stands.push(wanted && !open);
        keep.push(open === 'road');
      }
      const distance = (a: number, b: number) => {
        let sum = 0;
        for (let k = a; k < b; k++) sum += Math.hypot(edges[k + 1].x - edges[k].x, edges[k + 1].z - edges[k].z);
        return sum;
      };
      // Short gaps close, unless a road runs through them; then short runs go, unless they go on past the line's end.
      const runs = (value: boolean) => {
        const found: [number, number][] = [];
        for (let k = 0; k < n; k++) {
          if (stands[k] !== value) continue;
          let e = k;
          while (e + 1 < n && stands[e + 1] === value) e++;
          found.push([k, e]);
          k = e;
        }
        return found;
      };
      for (const [a, b] of runs(false)) {
        if (a === 0 || b === n - 1 || keep.slice(a, b + 1).some(Boolean) || distance(a - 1, b + 1) >= MIN_GAP) continue;
        stands.fill(true, a, b + 1);
      }
      for (const [a, b] of runs(true)) {
        if (a > 0 && b < n - 1 && distance(a, b) < (deck ? MIN_DECK_RUN : MIN_RUN)) continue;
        for (let k = a; k < b; k++) {
          const p = edges[k], q = edges[k + 1];
          if (Math.hypot(q.x - p.x, q.z - p.z) < 1e-3) continue;
          fences.push({ ax: p.x, az: p.z, bx: q.x, bz: q.z, ya: p.y, yb: q.y, kind: deck ? 'parapet' : 'guardrail' });
        }
      }
    }
  }
  return fences;
}

const PARAPET = { half: 0.15, height: 0.5 };
const RAIL = { post: 0.03, top: 1.1, bar: 0.05, half: 0.07, middle: 0.78 };
const BEAM = { low: 0.45, high: 0.75, fold: 0.06 };

/** Draws fences into the tile's concrete, steel and beam batches. */
export function drawFences(fences: Fence[], concrete: Batch, steel: Batch, beam: Batch): void {
  const post = (x: number, y: number, z: number, ux: number, uz: number, low: number, high: number) =>
    addBar(steel, [x - ux * RAIL.post, y, z - uz * RAIL.post], [x + ux * RAIL.post, y, z + uz * RAIL.post], RAIL.post, low, high, true);
  fences.forEach((f, i) => {
    const a: V3 = [f.ax, f.ya, f.az], b: V3 = [f.bx, f.yb, f.bz];
    const l = Math.hypot(f.bx - f.ax, f.bz - f.az), ux = (f.bx - f.ax) / l, uz = (f.bz - f.az) / l;
    const next = fences[i + 1], goesOn = next && next.ax === f.bx && next.az === f.bz, begins = !i || fences[i - 1].bx !== f.ax || fences[i - 1].bz !== f.az;
    const [low, high] = f.kind === 'parapet' ? [PARAPET.height, RAIL.top - RAIL.bar] : [-0.2, BEAM.high];
    post(f.ax, f.ya, f.az, ux, uz, low, high);
    if (!goesOn) post(f.bx, f.yb, f.bz, ux, uz, low, high);
    if (f.kind === 'parapet') {
      addBar(concrete, a, b, PARAPET.half, -0.1, PARAPET.height, begins || !goesOn);
      addBar(steel, a, b, RAIL.half, RAIL.top - RAIL.bar, RAIL.top);
      addBar(steel, a, b, RAIL.post, RAIL.middle - 0.02, RAIL.middle + 0.02);
      return;
    }
    // The beam's W, seen from the end: two folds toward the road's side and back.
    const color = { r: 1, g: 1, b: 1 } as THREE.Color, white: [THREE.Color, THREE.Color, THREE.Color, THREE.Color] = [color, color, color, color];
    const outline = [[0, BEAM.low], [BEAM.fold, 0.52], [0, 0.6], [BEAM.fold, 0.68], [0, BEAM.high]];
    for (const side of [1, -1]) {
      for (let k = 0; k + 1 < outline.length; k++) {
        const at = (e: V3, [out, up]: number[]): V3 => [e[0] + uz * side * (out + 0.04), e[1] + up, e[2] - ux * side * (out + 0.04)];
        const [p, q] = [outline[k], outline[k + 1]], rise = q[1] - p[1], fold = q[0] - p[0], m = Math.hypot(rise, fold);
        const n: V3 = [uz * side * rise / m, -fold / m, -ux * side * rise / m];
        beam.quad([at(a, p), at(b, p), at(b, q), at(a, q)], [n, n, n, n], white);
      }
    }
  });
}

/** Meshes for the batches that hold anything. */
export function bridgeMeshes(concrete: Batch, steel: Batch, beam: Batch, kit: BridgeKit): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  for (const [batch, material, name, receive] of [[concrete, kit.concrete, 'bridge concrete', true], [steel, kit.steel, 'railings', false], [beam, kit.beam, 'guardrails', true]] as const) {
    if (!batch.position.length) continue;
    const mesh = batch.mesh(material);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = receive;
    out.push(mesh);
  }
  return out;
}
