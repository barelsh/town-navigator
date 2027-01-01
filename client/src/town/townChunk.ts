import * as THREE from 'three';
import type { BuildingFeature, Earthwork, Junction, TileHeights, TownFeature } from '@town-navigator/shared';
import { createApartmentFacadeKit, type ApartmentFacadeKit } from './apartmentFacade.ts';
import { createBuildingMaterialKit, type BuildingMaterialKit } from './buildingMaterials.ts';
import { addBuildings, type Appearance } from './buildings.ts';
import type { Obstacle } from './collision.ts';
import { addPassages, type Passage } from './passages.ts';
import type { HeightField } from '../scene/heightField.ts';
import { buildTerrain, createTerrainMaterial } from '../scene/terrain.ts';
import { buildRock, createRockMaterial, decodeRock, rockAt } from '../scene/rock.ts';
import { toWorldJunctions, type WorldJunction } from './roadGraph.ts';
import { addBridgeConcrete, createBridgeKit, type BridgeKit } from './bridgeParts.ts';
import { bridgeMeshes, drawFences, planFences, type Fence } from './fences.ts';
import { addRoads, createRoadKit, type BridgeDeck, type RoadKit, type StreetSegment } from './roads.ts';
import { addPlaysets, placePlaysets } from './playgrounds.ts';
import { createPlaysetKit, type PlaysetKit } from './playsetModel.ts';
import { createSchoolFacadeKit, type SchoolFacadeKit } from './schoolFacade.ts';
import { createLabelKit, type LabelKit } from './streetLabels.ts';
import { addSurfaces, createSurfaceKit, type SurfaceKit } from './surfaces.ts';
import { createTreeKit, type TreeKit } from './treeModels.ts';
import { addTrees, plantTrees } from './trees.ts';
import { addTunnels, Batch, coverOf, createTunnelKit, planBores, type Bore, type TunnelKit } from './tunnels.ts';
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
  bridges: BridgeKit;   // concrete, railing and guardrail materials
  terrain: THREE.Material; // dry earth for the terrain meshes
  rock: THREE.Material;    // the limestone of the cliff faces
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
  passages: Passage[]; // the openings through its buildings (TN-60)
  decks: BridgeDeck[]; // its bridges, and the fences on them and on raised roads, with Heights on
  fences: Fence[];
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
    bridges: createBridgeKit(),
    terrain: createTerrainMaterial(renderer.capabilities.getMaxAnisotropy()),
    rock: createRockMaterial(),
  };
}

export function buildChunk(
  kit: TownKit, features: TownFeature[], appearance: Appearance, ground: GroundDetail, junctions: Junction[] = [],
  heights?: TileHeights, spot?: TileSpot, earthworks: Earthwork[] = [],
): TownChunk {
  const group = new THREE.Group();
  // The heights join heightAt whether or not Heights is on; only the mesh depends on it.
  if (heights && spot) kit.ground.add(spot.tx, spot.ty, heights);
  // The covers join it before anything is laid on it. Bores need their tile's own heights.
  const plan = planBores(heights && spot ? features : [], kit.ground);
  if (spot) kit.ground.setCovers(spot.tx, spot.ty, plan.bores.map(coverOf));
  if (heights && spot) kit.ground.setEarthworks(spot.tx, spot.ty, earthworks);
  const terrain = heights && spot && kit.ground.enabled ? buildTerrain(kit.ground, spot.tx, spot.ty, spot.size, kit.terrain) : undefined;
  if (terrain) group.add(terrain);
  const buildings = addBuildings(group, features, kit, appearance, kit.ground);
  const roads = addRoads(group, features, kit, plan);
  const tunnels = addTunnels(group, plan.bores, kit.tunnels, kit.ground);
  const passages = addPassages(group, buildings.passages, kit.buildings.blockWall, kit.tunnels);
  // Piers, abutments, railings and guardrails (TN-55): three meshes at most. They need the tile's own heights.
  const raised = heights && spot && kit.ground.enabled;
  const fences = raised ? planFences(roads.segments, roads.decks, kit.ground) : [];
  const concrete = new Batch(), steel = new Batch(), beam = new Batch();
  if (raised) {
    const { tx, ty, size } = spot;
    addBridgeConcrete(concrete, roads.decks, roads.segments, features, kit.ground, [tx * size, -(ty + 1) * size, (tx + 1) * size, -ty * size]);
    drawFences(fences, concrete, steel, beam);
  }
  const bridges = bridgeMeshes(concrete, steel, beam, kit.bridges);
  if (bridges.length) group.add(...bridges);
  const groundDetail = new THREE.Group(); // the surfaces, water, trees and playsets
  group.add(groundDetail);
  // Rock faces over the cliff cells (TN-58), cut away under the roads.
  const cliffs = raised && heights?.rock ? decodeRock(heights.rock) : undefined;
  const rock = cliffs && spot ? buildRock(kit.ground, spot.tx, spot.ty, spot.size, cliffs, roads.segments, kit.rock) : undefined;
  if (rock) group.add(rock);
  const surfaces = addSurfaces(groundDetail, features, kit.surfaces, kit.ground);
  const water = addWater(groundDetail, features, kit.water, kit.ground);
  const onRock = cliffs && spot ? rockAt(cliffs, spot.tx, spot.ty, spot.size) : undefined;
  const planted = plantTrees(features, roads.segments, buildings.obstacles, undefined, onRock);
  const trees = addTrees(groundDetail, planted, kit.trees, kit.ground);
  const playsets = addPlaysets(groundDetail, placePlaysets(features), kit.playsets, kit.ground);
  groundDetail.visible = ground === 'detailed';
  kit.ground.trim();
  let disposed = false;
  return {
    group,
    obstacles: buildings.obstacles,
    segments: roads.segments,
    junctions: toWorldJunctions(junctions),
    pickTargets: buildings.pickTargets,
    occluders: [...[...buildings.pickTargets.keys()].filter(object => object instanceof THREE.Mesh), ...tunnels.occluders],
    bores: plan.bores,
    passages: buildings.passages,
    decks: roads.decks,
    fences,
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
      rock?.geometry.dispose();
      tunnels.dispose();
      passages.dispose();
      for (const mesh of bridges) mesh.geometry.dispose();
      buildings.dispose();
      roads.dispose();
      surfaces.dispose();
      water.dispose();
      trees.dispose();
      playsets.dispose();
    },
  };
}
