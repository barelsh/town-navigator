import type { Earthwork } from '@town-navigator/shared';
import type { Cover, Portal } from './heightField.ts';

const SLOPE_RUN = 1.5;   // the slopes fall or rise 1 m per 1.5 m
const LEVEL_FROM = 1;    // from this many meters up or down the core is level across; below it, it eases into the ground's own slope
const LEVEL_BEHIND = 10; // meters behind a bridge over which the road turns from the ground's slope across to the deck's level
const END_DEPTH = 5;     // meters around a bridge's end where the side asked for decides whether the fill is there
const HOLD_INSET = 0.75;  // the part of the core that holds against a cut ends 25 cm from the road's edge
const FADE = 10;         // meters over which a hold lets go where it ends inside a road
const JOINT = 1;         // meters a fill's core reaches past its last point, so the next one's meets it on the outside of a bend
const BANK_INSET = 2;     // meters from the end of a portal line where the bank begins: a mesh cell across the end is then the same from both sides

type XZ = { x: number; z: number };

/**
 * An earthwork as the height field sees it (TN-55): a fill raises the ground, a cut lowers it, both on a finer mesh.
 * A fill stops at the bridges' ends in a vertical face and its core (`holds`) keeps its height against every cut.
 */
export function earthworkCover(e: Earthwork, datum: number, groundAt: (x: number, z: number) => number): Cover {
  const xs = e.path.map(p => p[0]), zs = e.path.map(p => -p[1]), last = xs.length - 1;
  const fill = e.mode === 'fill';
  // (dx, dz) points away from the bridge, into the fill.
  const portals: Portal[] = (e.ends ?? []).map(([x, y, dx, dy, reach]) => ({ x, z: -y, dx, dz: -dy, reach, abutment: true }));
  /** On the bridge's side of its end, where the fill has stopped. A hint decides it near the line, so both sides can be asked on it. */
  const stopped = (x: number, z: number, side?: XZ) => portals.some(p => {
    const along = (x - p.x) * p.dx + (z - p.z) * p.dz;
    if (Math.abs((x - p.x) * p.dz - (z - p.z) * p.dx) > p.reach) return false;
    if (Math.abs(along) > END_DEPTH) return along < 0 && along > -2 * p.reach;
    return side ? (side.x - p.x) * p.dx + (side.z - p.z) * p.dz < 0 : along < -0.05;
  });

  /** On the tunnel's side of a portal a cutting's level rises 1 m per 1.5 m from the ends of the portal line inward, so the earth closes around the headwall. */
  const banked = (x: number, z: number, side?: XZ) => portals.reduce((most, p) => {
    const along = (x - p.x) * p.dx + (z - p.z) * p.dz, across = Math.abs((x - p.x) * p.dz - (z - p.z) * p.dx);
    if (across > p.reach) return most;
    const inside = Math.abs(along) > END_DEPTH ? along < 0 && along > -2 * p.reach
      : side ? (side.x - p.x) * p.dx + (side.z - p.z) * p.dz < 0 : along < -0.05;
    return inside ? Math.max(most, (p.reach - BANK_INSET - across) / SLOPE_RUN) : most;
  }, 0);

  /** How close behind a bridge's end a point is: 1 at it, 0 from LEVEL_BEHIND on. */
  const behind = (x: number, z: number) => portals.reduce((most, p) => {
    const along = (x - p.x) * p.dx + (z - p.z) * p.dz;
    if (Math.abs((x - p.x) * p.dz - (z - p.z) * p.dx) > p.reach || along < -END_DEPTH) return most;
    return Math.max(most, Math.min(1, 1 - along / LEVEL_BEHIND));
  }, 0);

  // The axis at the last point asked for: how far off it is, and its height and move there. A fill is asked twice in a row, by `lid` and `at`.
  let lastX = NaN, lastZ = NaN, r2 = Infinity, h = 0, move = 0;
  function nearestOnAxis(x: number, z: number): void {
    if (x === lastX && z === lastZ) return;
    lastX = x; lastZ = z;
    r2 = Infinity; h = 0; move = 0;
    for (let i = 0; i < last; i++) {
      const dx = xs[i + 1] - xs[i], dz = zs[i + 1] - zs[i], l2 = dx * dx + dz * dz;
      const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - xs[i]) * dx + (z - zs[i]) * dz) / l2));
      const ox = x - xs[i] - t * dx, oz = z - zs[i] - t * dz, d2 = ox * ox + oz * oz;
      if (d2 >= r2) continue;
      r2 = d2;
      h = e.h[i] + (e.h[i + 1] - e.h[i]) * t;
      move = e.dz[i] + (e.dz[i + 1] - e.dz[i]) * t;
    }
  }

  /** The level the axis asks for at a point, and how far up or down the slopes have run there. Null where nothing changes. */
  function wanted(x: number, z: number, side?: XZ): { level: number; off: number } | null {
    nearestOnAxis(x, z);
    const r = Math.sqrt(r2);
    if (r > e.reach) return null;
    const flat = Math.max(Math.min(1, move / LEVEL_FROM), fill && portals.length ? behind(x, z) : 0);
    if (flat <= 0 || (fill && stopped(x, z, side))) return null;
    // The axis's level over the core, easing into the ground's own across the slope: it always meets the ground within reach.
    const past = Math.max(0, r - e.core), axis = flat * (1 - past / (e.reach - e.core));
    const ground = groundAt(x, z), level = ground + (h - datum - ground) * axis;
    return { level: fill ? level + move : level - move, off: past / SLOPE_RUN };
  }
  const at = (x: number, z: number, side?: XZ) => {
    const w = wanted(x, z, side);
    return !w ? (fill ? -Infinity : Infinity) : fill ? w.level - w.off : w.level + w.off + banked(x, z, side);
  };
  /** Ground that rises beside an embankment or an approach is taken down to its level. */
  const lid = (x: number, z: number, side?: XZ) => {
    const w = wanted(x, z, side);
    return w ? w.level + w.off : Infinity;
  };

  const along = [0];
  for (let i = 0; i < last; i++) along.push(along[i] + Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]));
  const fade = Math.min(FADE, along[last] / 2) || 1;
  /** How firmly the core holds at a point, 0 to 1. */
  function grip(x: number, z: number): number {
    if (!e.fade?.[0] && !e.fade?.[1]) return 1;
    let best = Infinity, s = 0;
    for (let i = 0; i < last; i++) {
      const dx = xs[i + 1] - xs[i], dz = zs[i + 1] - zs[i], l2 = dx * dx + dz * dz;
      const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - xs[i]) * dx + (z - zs[i]) * dz) / l2));
      const r = Math.hypot(x - xs[i] - t * dx, z - zs[i] - t * dz);
      if (r < best) { best = r; s = along[i] + (along[i + 1] - along[i]) * t; }
    }
    return Math.min(1, e.fade[0] ? s / fade : 1, e.fade[1] ? (along[last] - s) / fade : 1);
  }

  // The core as one quad per stretch, its ends mitred, and cut along the bridge's end where the fill stops at one.
  const holds: [number, number][][] = [];
  if (fill) {
    const half = e.core - HOLD_INSET;
    const line = xs.map((x, i): [number, number] => [x, zs[i]]).filter((p, i, all) => i === 0 || Math.hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) > 0.01);
    const corners = line.map((p, i) => {
      const from = line[Math.max(0, i - 1)], to = line[Math.min(line.length - 1, i + 1)];
      const unit = (a: [number, number], b: [number, number]) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
      const u = i === 0 ? unit(p, to) : unit(from, p), v = i === line.length - 1 ? u : unit(p, to);
      let nx = u[1] + v[1], nz = -(u[0] + v[0]);
      const l = Math.hypot(nx, nz) || 1, mitre = Math.min(2, 2 / l) * half;
      nx = nx / l * mitre; nz = nz / l * mitre;
      let [x, z] = p;
      if (i === 0 || i === line.length - 1) {
        const end = portals.find(q => Math.hypot(q.x - x, q.z - z) < 0.1);
        const sign = i === 0 ? -1 : 1, dir = i === 0 ? v : u;
        if (end) { // along the bridge's end, on the same side
          const flip = end.dz * nx - end.dx * nz < 0 ? -1 : 1;
          nx = end.dz * half * flip; nz = -end.dx * half * flip;
        } else { x += dir[0] * sign * JOINT; z += dir[1] * sign * JOINT; }
      }
      return { left: [x + nx, z + nz] as [number, number], right: [x - nx, z - nz] as [number, number] };
    });
    for (let i = 0; i + 1 < corners.length; i++) holds.push([corners[i].left, corners[i].right, corners[i + 1].right, corners[i + 1].left]);
  }

  return {
    bbox: [Math.min(...xs) - e.reach, Math.min(...zs) - e.reach, Math.max(...xs) + e.reach, Math.max(...zs) + e.reach],
    portals, at, ...(fill ? { lid } : {}), ramps: [], cut: !fill, fine: true, holds, grip,
    touches(minX, minZ, maxX, maxZ) {
      const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2, near = e.reach + Math.hypot(maxX - minX, maxZ - minZ) / 2 + JOINT;
      for (let i = 0; i < last; i++) {
        const dx = xs[i + 1] - xs[i], dz = zs[i + 1] - zs[i], l2 = dx * dx + dz * dz;
        const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((cx - xs[i]) * dx + (cz - zs[i]) * dz) / l2));
        if (Math.hypot(cx - xs[i] - t * dx, cz - zs[i] - t * dz) <= near) return true;
      }
      return false;
    },
  };
}
