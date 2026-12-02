import * as THREE from 'three';
import type { Position } from 'geojson';
import type { TownFeature, TownProperties } from '@town-navigator/shared';
import { addGroundPatches, GROUND_TILE, surfaceDetailTexture } from '../scene/groundTextures.ts';
import type { Point2 } from './geometry.ts';
import { addDisc, addQuad, flatMesh } from './roads.ts';
import { pushPolygons } from './surfaces.ts';
import type { HeightField } from '../scene/heightField.ts';
import { drapeTriangles } from './drape.ts';
import { offsetGroundLayer, SURFACE_STYLES, SURFACE_Y, surfaceOrder } from './surfaceStyles.ts';

const WATERWAY_WIDTHS: Record<string, number> = { river: 8, canal: 4, stream: 3, drain: 1.5, ditch: 1.2 };
const BANK_WIDTH = 2.5;  // meters of vegetation past the water's edge, per side
const SHORE_WIDTH = 1.2; // meters of dark shore around lakes and ponds
const BANK_COLOR = 0x5d8f3a;
const SHORE_COLOR = 0x6f6a4a;
/** Shore bands are skipped along tile borders, so a lake cut by the tiler gets no stripe on the cut. */
const BORDER_GRID = 250;

/** Water width of a waterway line, or null when it isn't drawn (culverts, unknown types). */
export function waterwayWidth(tags: TownProperties): number | null {
  const base = Object.hasOwn(WATERWAY_WIDTHS, tags.waterway ?? '') ? WATERWAY_WIDTHS[tags.waterway!] : undefined;
  const underground = (tags.tunnel !== undefined && tags.tunnel !== 'no') || Number(tags.layer) < 0;
  if (!base || underground) return null;
  const tagged = parseFloat(tags.width ?? '');
  return Number.isFinite(tagged) ? THREE.MathUtils.clamp(tagged, 0.5, 30) : base;
}

export interface WaterKit {
  water: THREE.Material;
  pool: THREE.Material;
  bank: THREE.Material;
  shore: THREE.Material;
  /** Sets the shimmer clock, in seconds. Called once per frame. */
  tick(seconds: number): void;
}

/** Built once: the materials every chunk's water uses, and the time uniform they share. */
export function createWaterKit(anisotropy: number): WaterKit {
  const time = { value: 0 };
  const water = (color: number) => {
    const material = new THREE.MeshPhongMaterial({ color, shininess: 80, specular: 0x9fd3ff, depthWrite: false });
    material.onBeforeCompile = shader => {
      shader.uniforms.uTime = time;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying highp vec2 vWaterXZ;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWaterXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying highp vec2 vWaterXZ;\nuniform float uTime;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          highp vec2 q = vWaterXZ * 0.35;
          float ripple = sin(q.x * 1.7 + uTime * 0.9) * sin(q.y * 1.3 - uTime * 0.7)
            + 0.5 * sin((q.x + q.y) * 3.1 + uTime * 1.6);
          diffuseColor.rgb *= 1.0 + ripple * 0.06;`);
    };
    material.customProgramCacheKey = () => 'water-shimmer';
    return offsetGroundLayer(material);
  };
  const bank = offsetGroundLayer(new THREE.MeshLambertMaterial({ color: BANK_COLOR, map: surfaceDetailTexture('natural', anisotropy), depthWrite: false }));
  addGroundPatches(bank, 0.1, 25); // a patchy reed line
  return {
    water: water(SURFACE_STYLES.water.color),
    pool: water(SURFACE_STYLES.pool.color),
    bank,
    shore: offsetGroundLayer(new THREE.MeshLambertMaterial({ color: SHORE_COLOR, depthWrite: false })),
    tick(seconds) { time.value = seconds; },
  };
}

export interface ChunkWater {
  meshes: THREE.Mesh[];
  /** Removes the meshes and frees their geometries. Kit materials stay. */
  dispose(): void;
}

/** A ribbon along a line: a quad per segment plus a disc per vertex, like a road. */
function ribbon(out: number[], coords: Position[], halfWidth: number, skip?: (a: Position, b: Position) => boolean): void {
  const points = coords.map(([x, y]): Point2 => [x, -y]);
  points.forEach(([x, z]) => addDisc(out, x, z, halfWidth));
  for (let i = 0; i < points.length - 1; i++) {
    if (skip?.(coords[i], coords[i + 1])) continue;
    const [ax, az] = points[i], [bx, bz] = points[i + 1];
    if (ax === bx && az === bz) continue;
    addQuad(out, ax, az, bx, bz, halfWidth);
  }
}

const onBorder = (a: Position, b: Position) =>
  (a[0] === b[0] && a[0] % BORDER_GRID === 0) || (a[1] === b[1] && a[1] % BORDER_GRID === 0);

/**
 * Builds a chunk's water: lakes, ponds and pools from `@surface` water and pool areas (a lake also
 * gets a shore band), and every drawn waterway as a ribbon of water over a wider green bank band.
 * At most 4 meshes: banks, shore, water, pool. All are ground layers in TN-42's draw order: flat at SURFACE_Y,
 * or, with Heights on (`field.enabled`), cut along the terrain's cells and laid on it.
 */
export function addWater(parent: THREE.Object3D, features: TownFeature[], kit: WaterKit, field?: HeightField): ChunkWater {
  const draped = field?.enabled === true;
  const parts = { bank: [] as number[], shore: [] as number[], water: [] as number[], pool: [] as number[] };
  for (const f of features) {
    const kind = f.properties['@surface'];
    const g = f.geometry;
    if (kind === 'water' || kind === 'pool') {
      if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') continue;
      pushPolygons(g, parts[kind]);
      if (kind === 'water') {
        const outers = g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map(polygon => polygon[0]);
        const cut = f.properties.part !== undefined;
        for (const outer of outers) ribbon(parts.shore, outer, SHORE_WIDTH, cut ? onBorder : undefined);
      }
      continue;
    }
    if (g.type !== 'LineString' && g.type !== 'MultiLineString') continue;
    const width = f.properties.waterway ? waterwayWidth(f.properties) : null;
    if (width === null) continue;
    for (const line of g.type === 'LineString' ? [g.coordinates] : g.coordinates) {
      ribbon(parts.bank, line, width / 2 + BANK_WIDTH);
      ribbon(parts.water, line, width / 2);
    }
  }

  const order = {
    bank: surfaceOrder(5, 'natural'), shore: surfaceOrder(5, 'paved'),
    water: surfaceOrder(6, 'natural'), pool: surfaceOrder(7, 'natural'),
  } as const;
  const meshes: THREE.Mesh[] = [];
  for (const part of ['bank', 'shore', 'water', 'pool'] as const) {
    if (!parts[part].length) continue;
    let positions = parts[part], mesh: THREE.Mesh;
    if (draped) {
      const laid = drapeTriangles(positions, field);
      positions = laid.position;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(laid.position, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(laid.normal, 3));
      mesh = new THREE.Mesh(geometry, kit[part]); // heights are in the positions
    } else {
      mesh = flatMesh(positions, kit[part]);
      mesh.position.y = SURFACE_Y;
    }
    mesh.renderOrder = order[part];
    mesh.receiveShadow = true;
    if (part === 'bank') { // world UVs for the detail texture
      const uv: number[] = [];
      for (let i = 0; i < positions.length; i += 3) uv.push(positions[i] / GROUND_TILE, -positions[i + 2] / GROUND_TILE);
      mesh.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    }
    parent.add(mesh);
    meshes.push(mesh);
  }
  return {
    meshes,
    dispose() {
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
      meshes.length = 0;
    },
  };
}
