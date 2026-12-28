import * as THREE from 'three';
import type { BuildingFeature, Junction, TileHeights, TownFeature } from '@town-navigator/shared';
import { createApartmentFacadeKit, type ApartmentFacadeKit } from './apartmentFacade.ts';
import { createBuildingMaterialKit, type BuildingMaterialKit } from './buildingMaterials.ts';
import { addBuildings, type Appearance } from './buildings.ts';
import type { Obstacle } from './collision.ts';
import type { HeightField } from '../scene/heightField.ts';
import { buildTerrain, createTerrainMaterial } from '../scene/terrain.ts';
import { toWorldJunctions, type WorldJunction } from './roadGraph.ts';
import { addRoads, createRoadKit, type RoadKit, type StreetSegment } from './roads.ts';
import { addPlaysets, placePlaysets } from './playgrounds.ts';
import { createPlaysetKit, type PlaysetKit } from './playsetModel.ts';
import { createSchoolFacadeKit, type SchoolFacadeKit } from './schoolFacade.ts';
import { createLabelKit, type LabelKit } from './streetLabels.ts';
import { addSurfaces, createSurfaceKit, type SurfaceKit } from './surfaces.ts';
import { createTreeKit, type TreeKit } from './treeModels.ts';
import { addTrees, plantTrees } from './trees.ts';
import { addTunnels, coverOf, createTunnelKit, planBores, type Bore, type TunnelKit } from './tunnels.ts';
import { addWater, createWaterKit, type WaterKit } from './water.ts';

/** Textures and materials that every chunk reuses. Built once. */
export interface TownKit {
  renderer: THREE.WebGLRenderer;
  apartments: ApartmentFacadeKit;
  schools: SchoolFacadeKit;
  buildings: BuildingMaterialKit; // vertex-colored materials shared by all merged buildings
  roads: RoadKit;   // surface material per color, center line material
  labels: LabelKit; // renderer and a measuring context; each chunk draws its own label atlas
  surfaces: SurfaceKit; // detail materials for the ground surfaces
  water: WaterKit;      // water, bank and shore materials and the shared shimmer clock
  trees: TreeKit;       // the six tree geometries and their material
  playsets: PlaysetKit; // the playground playset's geometries and materials
  ground: HeightField;  // the loaded tiles' heights; heightAt is flat 0 while Heights is off
  tunnels: TunnelKit;   // concrete, arch and light strip materials
  terrain: THREE.Material; // dry earth for the terrain meshes
}

/** Where a tile sits, so its chunk can register its heights and build its terrain. */
export interface TileSpot { tx: number; ty: number; size: number }

/** Detailed draws the surfaces, water and trees; Plain leaves only the earth. */
export type GroundDetail = 'detailed' | 'plain';

/** A set of features built into one group, with the data the game reads from it. Can be disposed. */
export interface TownChunk {
  group: THREE.Group;
  obstacles: Obstacle[];
  segments: StreetSegment[];
  junctions: WorldJunction[]; // from the tile's junctions list; none in whole-town mode
  pickTargets: Map<THREE.Object3D, BuildingFeature>;
  occluders: THREE.Mesh[]; // building meshes and tunnel interiors, for camera collision
  bores: Bore[]; // the tile's tunnels, with Heights on
  tallestBuilding: number;
  setAppearance(appearance: Appearance): void;
  setGround(ground: GroundDetail): void;
  updateLabels(heading: number): void;
  /** Removes the group from its parent and frees the chunk's geometries. Safe to call twice. */
  dispose(): void;
}

export function createTownKit(renderer: THREE.WebGLRenderer, ground: HeightField): TownKit {
  return {
    renderer,
    apartments: createApartmentFacadeKit(),
    schools: createSchoolFacadeKit(),
    buildings: createBuildingMaterialKit(),
    roads: createRoadKit(),
    labels: createLabelKit(renderer),
    surfaces: createSurfaceKit(renderer.capabilities.getMaxAnisotropy()),
    water: createWaterKit(renderer.capabilities.getMaxAnisotropy()),
    trees: createTreeKit(),
    playsets: createPlaysetKit(),
    ground,
    tunnels: createTunnelKit(),
    terrain: createTerrainMaterial(renderer.capabilities.getMaxAnisotropy()),
  };
}

export function buildChunk(
  kit: TownKit, features: TownFeature[], appearance: Appearance, ground: GroundDetail, junctions: Junction[] = [],
  heights?: TileHeights, spot?: TileSpot,
): TownChunk {
  const group = new THREE.Group();
  // The heights join heightAt whether or not Heights is on; only the mesh depends on it.
  if (heights && spot) kit.ground.add(spot.tx, spot.ty, heights);
  // The covers join it before anything is laid on it. Bores need their tile's own heights.
  const plan = planBores(heights && spot ? features : [], kit.ground);
  if (spot) kit.ground.setCovers(spot.tx, spot.ty, plan.bores.map(coverOf));
  const terrain = heights && spot && kit.ground.enabled ? buildTerrain(kit.ground, spot.tx, spot.ty, spot.size, kit.terrain) : undefined;
  if (terrain) group.add(terrain);
  const buildings = addBuildings(group, features, kit, appearance, kit.ground);
  const roads = addRoads(group, features, kit, plan);
  const tunnels = addTunnels(group, plan.bores, kit.tunnels, kit.ground);
  const groundDetail = new THREE.Group(); // the surfaces, water, trees and playsets
  group.add(groundDetail);
  const surfaces = addSurfaces(groundDetail, features, kit.surfaces, kit.ground);
  const water = addWater(groundDetail, features, kit.water, kit.ground);
  const trees = addTrees(groundDetail, plantTrees(features, roads.segments, buildings.obstacles), kit.trees, kit.ground);
  const playsets = addPlaysets(groundDetail, placePlaysets(features), kit.playsets, kit.ground);
  groundDetail.visible = ground === 'detailed';
  let disposed = false;
  return {
    group,
    obstacles: buildings.obstacles,
    segments: roads.segments,
    junctions: toWorldJunctions(junctions),
    pickTargets: buildings.pickTargets,
    occluders: [...[...buildings.pickTargets.keys()].filter(object => object instanceof THREE.Mesh), ...tunnels.occluders],
    bores: plan.bores,
    tallestBuilding: buildings.tallestBuilding,
    setAppearance: buildings.setAppearance,
    setGround: next => { groundDetail.visible = next === 'detailed'; },
    updateLabels: heading => roads.labels.update(heading),
    dispose() {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      if (heights && spot) kit.ground.remove(spot.tx, spot.ty);
      terrain?.geometry.dispose();
      tunnels.dispose();
      buildings.dispose();
      roads.dispose();
      surfaces.dispose();
      water.dispose();
      trees.dispose();
      playsets.dispose();
    },
  };
}
