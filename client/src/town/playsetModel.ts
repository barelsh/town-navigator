import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const WOOD = 0xa8703c, WOOD_LIGHT = 0xc48c52, WOOD_DARK = 0x7a4f2b, ROOF = 0x8d8680, TUBE = 0xd2c5a4;
const SLIDE = 0x6f7452, STEEL = 0xa7acb0, SAIL = 0xb9b68c, NET = 0x4a3a2b, RED = 0xa83b2a;

/** Meters from the model's center to its farthest corner (a shade-sail pole). Placement scales the model to fit. */
export const PLAYSET_RADIUS = 7.3;

/** Tower roof peak, and the lowest vertex of the shade sails above it, in meters. */
export const ROOF_PEAK = 5.3;

/** A non-indexed copy with a vertex color on every vertex; uvs are kept only for nets. */
function paint(geometry: THREE.BufferGeometry, hex: number, keepUv = false): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (!keepUv) g.deleteAttribute('uv');
  g.deleteAttribute('normal'); // merge() recomputes flat normals
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) colors.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const m = mergeGeometries(parts, false);
  m.computeVertexNormals(); // non-indexed: flat faces
  return m;
}

const box = (w: number, h: number, d: number, hex: number) => paint(new THREE.BoxGeometry(w, h, d), hex);
const at = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
/** A round log or steel pole standing on y0. */
const post = (x: number, z: number, height: number, radius: number, hex: number, y0 = 0, sides = 5) =>
  paint(new THREE.CylinderGeometry(radius, radius, height, sides, 1, true).translate(x, y0 + height / 2, z), hex);

/** A box from point a to point b (a plank, rail or slide bed), `w` wide and `t` thick. */
function beam(a: THREE.Vector3, b: THREE.Vector3, w: number, t: number, hex: number) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const g = new THREE.BoxGeometry(w, t, dir.length());
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.clone().normalize()));
  return paint(g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), hex);
}
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** A net panel: a plane whose uvs count 0.25 m mesh cells, bent by `shape(t, s) -> [x, y, z]`. */
function net(width: number, height: number, segments: number, shape: (t: number, s: number) => [number, number, number]) {
  const g = new THREE.PlaneGeometry(1, 1, segments, 1);
  const p = g.getAttribute('position'), uv = g.getAttribute('uv');
  for (let i = 0; i < p.count; i++) {
    const t = uv.getX(i), s = uv.getY(i);
    p.setXYZ(i, ...shape(t, s));
    uv.setXY(i, t * width * 4, s * height * 4);
  }
  return paint(g, NET, true);
}
const sag = (t: number, depth: number) => depth * Math.sin(Math.PI * t);

function solidParts(): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  // Tower: 2.2 m deck at 1.6 m on four logs, boarded back wall, planked lower band, pyramid roof.
  const TX = -3;
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) parts.push(post(TX + dx, dz, 4.4, 0.13, WOOD_DARK));
  parts.push(at(box(2.2, 0.12, 2.2, WOOD), TX, 1.6, 0));
  parts.push(at(box(2.1, 4.1, 0.08, WOOD_LIGHT), TX, 2.05, -1.04));  // boarded back wall
  parts.push(at(box(2.1, 0.8, 0.06, WOOD), TX, 2.05, 1.04));         // front band under the net
  parts.push(at(box(0.06, 0.8, 2.1, WOOD), TX + 1.04, 2.05, 0));     // bridge side band (net above)
  parts.push(paint(new THREE.ConeGeometry(1.7, 0.9, 4, 1).rotateY(Math.PI / 4).translate(TX, 4.85, 0), ROOF));
  // Step ladder up to the tower front.
  const foot = v(TX, 0.05, 2.9), top = v(TX, 1.6, 1.1);
  parts.push(beam(v(TX - 0.36, 0.05, 2.9), v(TX - 0.36, 1.6, 1.1), 0.08, 0.1, WOOD_DARK));
  parts.push(beam(v(TX + 0.36, 0.05, 2.9), v(TX + 0.36, 1.6, 1.1), 0.08, 0.1, WOOD_DARK));
  for (let i = 1; i <= 6; i++) {
    const p = foot.clone().lerp(top, i / 7);
    parts.push(at(box(0.72, 0.05, 0.16, WOOD_LIGHT), p.x, p.y, p.z));
  }
  // Spiral tube slide off the tower's west side, around a steel center pole.
  const SX = -5.25, SZ = 0.35;
  const helix: THREE.Vector3[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16, a = t * Math.PI * 2.5;
    helix.push(v(SX + Math.cos(a) * 1.05, 1.95 - t * 1.5, SZ - Math.sin(a) * 1.05));
  }
  helix.push(v(SX - 0.2, 0.42, SZ + 1.9)); // straight run-out
  parts.push(paint(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(helix), 30, 0.42, 6, false), TUBE));
  parts.push(post(SX, SZ, 2.2, 0.08, STEEL));
  // Rope bridge deck from the tower (1.6 m) to the second deck (1.3 m), sagging 0.25 m.
  const deck = new THREE.PlaneGeometry(1, 1, 7, 1).rotateX(-Math.PI / 2);
  const dp = deck.getAttribute('position');
  for (let i = 0; i < dp.count; i++) {
    const t = dp.getX(i) + 0.5;
    dp.setXYZ(i, -1.9 + t * 3.5, 1.6 - 0.3 * t - sag(t, 0.25), dp.getZ(i) * 0.8);
  }
  parts.push(paint(deck, WOOD_LIGHT));
  // Second deck: 3.2 x 2 m at 1.3 m, slatted walls on both long sides, corner logs.
  const PX = 3.2;
  parts.push(at(box(3.2, 0.12, 2.0, WOOD), PX, 1.3, 0));
  for (const [dx, dz] of [[-1.6, -1], [1.6, -1], [-1.6, 1], [1.6, 1]]) parts.push(post(PX + dx, dz, 2.7, 0.12, WOOD_DARK));
  for (const z of [-1, 1]) {
    for (let i = 0; i < 8; i++) parts.push(at(box(0.16, 1.25, 0.05, i % 2 ? WOOD : WOOD_LIGHT), PX - 1.4 + i * 0.4, 1.95, z));
    parts.push(at(box(3.2, 0.08, 0.1, WOOD_DARK), PX, 2.6, z));
  }
  // Straight slide south off the second deck, with side rails.
  const s0 = v(PX + 0.6, 1.3, -1.05), s1 = v(PX + 0.6, 0.25, -3.4);
  parts.push(beam(s0, s1, 0.62, 0.05, SLIDE));
  for (const dx of [-0.33, 0.33]) parts.push(beam(s0.clone().add(v(dx, 0.15, 0)), s1.clone().add(v(dx, 0.15, 0)), 0.06, 0.3, SLIDE));
  // Climbing wall leaning on the east end, with red side rails.
  const w0 = v(PX + 1.7, 1.4, 0), w1 = v(PX + 2.9, 0.0, 0);
  parts.push(beam(w0.clone().add(v(0, 0, -0.55)), w1.clone().add(v(0, 0, -0.55)), 0.1, 0.1, RED));
  parts.push(beam(w0.clone().add(v(0, 0, 0.55)), w1.clone().add(v(0, 0, 0.55)), 0.1, 0.1, RED));
  const wall = new THREE.BoxGeometry(1.1, 0.06, w0.distanceTo(w1)).rotateY(Math.PI / 2);
  parts.push(paint(wall.rotateZ(-Math.atan2(1.4, 1.2)).translate((w0.x + w1.x) / 2, 0.7, 0), WOOD));
  // Hammock posts north of the second deck, red-banded.
  for (const x of [1.6, 5.0]) {
    parts.push(post(x, 2.1, 1.0, 0.13, WOOD_DARK));
    parts.push(post(x, 2.1, 0.12, 0.14, RED, 0.75));
  }
  // Stepping logs.
  for (const [x, z, h] of [[-1.2, -2.3, 0.3], [-0.6, -2.6, 0.45], [0, -2.3, 0.35], [0.6, -2.6, 0.5], [1.2, -2.3, 0.3]]) {
    parts.push(paint(new THREE.CylinderGeometry(0.17, 0.17, h, 6).translate(x, h / 2, z), WOOD));
  }
  // Shade sails: six steel poles, alternately high and low, and two tensioned sails sagging to the middle.
  // High enough that a sail's sagging middle clears the tower roof's 5.3 m peak by 0.6 m.
  const poleTop = (ix: number, iz: number) => 5.9 + ((ix + iz) % 2) * 1.0;
  const xs = [-6.2, 0, 6.2], zs = [-3.6, 3.6];
  xs.forEach((x, ix) => zs.forEach((z, iz) => parts.push(post(x, z, poleTop(ix, iz), 0.1, STEEL, 0, 6))));
  for (let s = 0; s < 2; s++) {
    const c = [[s, 0], [s + 1, 0], [s + 1, 1], [s, 1]].map(([ix, iz]) => v(xs[ix], poleTop(ix, iz) - 0.15, zs[iz]));
    const mid = c.reduce((m, p) => m.add(p), v(0, 0, 0)).multiplyScalar(0.25).add(v(0, -0.35, 0));
    const fan: number[] = [];
    for (let i = 0; i < 4; i++) fan.push(...c[i].toArray(), ...c[(i + 1) % 4].toArray(), ...mid.toArray());
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(fan, 3));
    parts.push(paint(g, SAIL));
  }
  return parts;
}

function netParts(): THREE.BufferGeometry[] {
  const TX = -3;
  return [
    // Tower net walls, 2.45-4.25 m, on the three open sides.
    net(2.1, 1.8, 1, (t, s) => [TX - 1.05 + t * 2.1, 2.45 + s * 1.8, 1.05]),
    net(2.1, 1.8, 1, (t, s) => [TX - 1.05, 2.45 + s * 1.8, -1.05 + t * 2.1]),
    net(2.1, 1.8, 1, (t, s) => [TX + 1.05, 2.45 + s * 1.8, -1.05 + t * 2.1]),
    // Bridge side nets, following the deck's sag.
    ...[-0.4, 0.4].map(z => net(3.5, 0.85, 7, (t, s) => [-1.9 + t * 3.5, 1.6 - 0.3 * t - sag(t, 0.25) + s * (0.85 + sag(t, 0.12)), z])),
    // Hammock net between the red-banded posts.
    net(3.4, 0.9, 6, (t, s) => [1.6 + t * 3.4, 0.75 - sag(t, 0.3), 1.65 + s * 0.9]),
  ];
}

/** Built once: the playset's solid parts and its nets, and their materials. Chunks never dispose them. */
export interface PlaysetKit {
  solid: THREE.BufferGeometry;
  nets: THREE.BufferGeometry;
  material: THREE.Material;
  netMaterial: THREE.Material;
}

/** A 32 px texture of one 0.25 m mesh cell: rope on two sides, open in between. Only where a DOM exists. */
function netAlphaMap(): THREE.Texture | undefined {
  if (typeof document === 'undefined') return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const c = canvas.getContext('2d');
  if (!c) return undefined;
  c.fillStyle = '#000'; c.fillRect(0, 0, 32, 32);
  c.fillStyle = '#fff'; c.fillRect(0, 0, 32, 4); c.fillRect(0, 0, 4, 32);
  const alphaMap = new THREE.CanvasTexture(canvas);
  alphaMap.wrapS = alphaMap.wrapT = THREE.RepeatWrapping;
  return alphaMap;
}

export function createPlaysetKit(): PlaysetKit {
  const alphaMap = netAlphaMap();
  return {
    solid: merge(solidParts()),
    nets: merge(netParts()),
    material: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    netMaterial: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, alphaMap, alphaTest: 0.5 }),
  };
}
