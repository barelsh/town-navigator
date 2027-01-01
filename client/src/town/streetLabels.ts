import * as THREE from 'three';
import { pointAlong, type Point2 } from './geometry.ts';

// Street labels are painted on the road surface and run along it, like map labels.
const LABEL_SPACING = 120;         // meters along a road
const LABEL_MIN_SEPARATION = 100;  // meters between labels of the same street
const LABEL_ROAD_RATIO = 0.55;     // text height as a share of the road width
const LABEL_MAX_HEIGHT = 5;        // meters
const LABEL_FONT_SIZE = 64;        // pixels
const LABEL_CANVAS_HEIGHT = 96;    // pixels
const LABEL_CANVAS_PADDING = 16;   // pixels
const LABEL_OUTLINE = 10;          // pixels; hides center line dashes behind the text
const LABEL_FLIP_MARGIN = Math.sin((25 * Math.PI) / 180); // how far past sideways a label must be to flip

const ATLAS_WIDTH = 2048;          // pixels
const ATLAS_GUTTER = 8;            // pixels; stops neighbors bleeding into each other in mipmaps
const LABEL_FONT = `600 ${LABEL_FONT_SIZE}px system-ui, sans-serif`;

/** Built once: the renderer and a context for measuring names. Atlases belong to the chunks. */
export interface LabelKit {
  renderer: THREE.WebGLRenderer;
  measure: CanvasRenderingContext2D;
}

export function createLabelKit(renderer: THREE.WebGLRenderer): LabelKit {
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = LABEL_FONT;
  return { renderer, measure };
}

/** Lays flat triangles (x, 0, z triples) on the road: cut wherever it bends, each corner at the road's height. */
export type Lay = (flat: number[]) => number[];

export interface StreetLabels {
  /** Records labels along one road, spaced out and skipping nearby repeats of the name. `lay` puts them on a road that isn't flat. */
  add(name: string, points: Point2[], length: number, roadWidth: number, lay?: Lay): void;
  setHeight(y: number): void;
  /** Draws the recorded names onto atlases and builds the label meshes. Call once, after every add. */
  finish(): void;
  /** Flips labels so they read upright for a car with this heading. */
  update(heading: number): void;
  /** Removes the labels and frees their geometries, atlas textures and materials. */
  dispose(): void;
}

/** Where a label lies: centered on x, z, running along dir. */
export interface LabelSpot {
  x: number; z: number;
  dirX: number; dirZ: number;
  length: number; height: number;
}

interface Placement extends LabelSpot {
  name: string;
  lay?: Lay;
  flipped: boolean;
  page: number;  // which atlas it uses, set by finish
  first: number; // its first vertex in that atlas's mesh
  positions: number[];
}

interface Cell { x: number; y: number; w: number; h: number; page: number }

interface Page {
  uvs: Float32Array;
  mesh: THREE.Mesh;
  texture: THREE.CanvasTexture;
  material: THREE.MeshBasicMaterial;
}

// The label's two triangles as [along, across] fractions, facing up. Across +0.5 is the bottom of the text.
const TRIANGLES = [[-0.5, 0.5], [0.5, 0.5], [-0.5, -0.5], [-0.5, -0.5], [0.5, 0.5], [0.5, -0.5]];

/** The label's triangles on the road, x, y, z per vertex. A flat label would sink into a road that bends under it. */
export function labelTriangles(l: LabelSpot, lay?: Lay): number[] {
  const flat = TRIANGLES.flatMap(([a, b]) => {
    const along = a * l.length, across = b * l.height;
    return [l.x + l.dirX * along - l.dirZ * across, 0, l.z + l.dirZ * along + l.dirX * across];
  });
  return lay ? lay(flat) : flat; // the group's y (setHeight) lifts it off the road
}

/** Where the text is under each vertex, u and v from 0 to 1. Flipped, the text is turned 180 degrees on the same spot. */
export function labelUvs(l: LabelSpot, positions: ArrayLike<number>, flipped: boolean): number[] {
  const s = flipped ? -1 : 1;
  const out: number[] = [];
  for (let k = 0; k < positions.length; k += 3) {
    const dx = positions[k] - l.x, dz = positions[k + 2] - l.z;
    out.push(0.5 + s * (dx * l.dirX + dz * l.dirZ) / l.length, 0.5 - s * (dz * l.dirX - dx * l.dirZ) / l.height);
  }
  return out;
}

/** Points the label's vertices at its name in the atlas, the way it is turned now. */
function writeUvs(uvs: Float32Array, l: Placement, cell: Cell, atlasHeight: number): void {
  const at = labelUvs(l, l.positions, l.flipped);
  for (let k = 0; k < at.length; k += 2) {
    uvs[l.first * 2 + k] = (cell.x + cell.w * at[k]) / ATLAS_WIDTH;
    uvs[l.first * 2 + k + 1] = 1 - (cell.y + cell.h * (1 - at[k + 1])) / atlasHeight;
  }
}

/** Rows of cells, widest name first. Starts a new page when one would be taller than the GPU allows. */
function pack(widths: Map<string, number>, maxHeight: number): { cells: Map<string, Cell>; pageHeights: number[] } {
  const cells = new Map<string, Cell>();
  const pageHeights: number[] = [];
  let x = 0, y = 0, page = 0;
  for (const [name, w] of [...widths].sort((a, b) => b[1] - a[1])) {
    if (x > 0 && x + w > ATLAS_WIDTH) { x = 0; y += LABEL_CANVAS_HEIGHT + ATLAS_GUTTER; }
    if (y + LABEL_CANVAS_HEIGHT > maxHeight) { pageHeights.push(y - ATLAS_GUTTER); page++; x = 0; y = 0; }
    cells.set(name, { x, y, w, h: LABEL_CANVAS_HEIGHT, page });
    x += w + ATLAS_GUTTER;
  }
  pageHeights.push(y + LABEL_CANVAS_HEIGHT);
  return { cells, pageHeights };
}

function drawName(context: CanvasRenderingContext2D, name: string, cell: Cell): void {
  const cx = cell.x + cell.w / 2, cy = cell.y + cell.h / 2;
  context.font = LABEL_FONT;
  context.direction = 'rtl';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  context.lineWidth = LABEL_OUTLINE;
  context.strokeStyle = '#3b3f46';
  context.strokeText(name, cx, cy);
  context.fillStyle = '#f5f1d0';
  context.fillText(name, cx, cy);
}

/** Whether a label along (dirX, dirZ) should be drawn turned around for a car with this heading; near sideways it stays as it `was`. */
export function labelFlipped(dirX: number, dirZ: number, heading: number, was: boolean): boolean {
  const toRight = -dirX * Math.cos(heading) + dirZ * Math.sin(heading); // 1: the text runs toward the car's right
  return Math.abs(toRight) < LABEL_FLIP_MARGIN ? was : toRight < 0;
}

/** The labels of one chunk. Labels of the same street are kept apart within the chunk. */
export function createStreetLabels(parent: THREE.Object3D, kit: LabelKit): StreetLabels {
  const group = new THREE.Group();
  parent.add(group);

  const placedLabels = new Map<string, Point2[]>();
  const placements: Placement[] = [];
  const widths = new Map<string, number>(); // atlas cell width per name
  let pages: Page[] = [];
  let cells = new Map<string, Cell>();
  let pageHeights: number[] = [];

  const widthOf = (name: string): number => {
    let width = widths.get(name);
    if (width === undefined) {
      width = Math.ceil(kit.measure.measureText(name).width) + LABEL_CANVAS_PADDING * 2;
      widths.set(name, width);
    }
    return width;
  };

  return {
    add(name, points, length, roadWidth, lay) {
      const count = Math.max(1, Math.floor(length / LABEL_SPACING));
      const placed = placedLabels.get(name) ?? [];
      placedLabels.set(name, placed);
      const aspect = widthOf(name) / LABEL_CANVAS_HEIGHT;

      // Short roads shrink the text so it stays on the road.
      const fullHeight = Math.min(roadWidth * LABEL_ROAD_RATIO, LABEL_MAX_HEIGHT);
      const fit = Math.min(1, length / (fullHeight * aspect));
      const textHeight = fullHeight * fit;
      const textLength = textHeight * aspect;

      for (let i = 0; i < count; i++) {
        const center = THREE.MathUtils.clamp((i + 0.5) * length / count, textLength / 2, length - textLength / 2);
        const [x, z] = pointAlong(points, center);
        // Streets are split into many segments, and divided roads repeat the name.
        if (placed.some(([px, pz]) => Math.hypot(px - x, pz - z) < LABEL_MIN_SEPARATION)) continue;

        // Align with the stretch of road under the text, which also evens out curves.
        const [ax, az] = pointAlong(points, center - textLength / 2);
        const [bx, bz] = pointAlong(points, center + textLength / 2);
        const chord = Math.hypot(bx - ax, bz - az);
        if (chord === 0) continue;
        placed.push([x, z]);

        placements.push({
          name, x, z, dirX: (bx - ax) / chord, dirZ: (bz - az) / chord,
          length: textLength, height: textHeight, lay, flipped: false, page: 0, first: 0, positions: [],
        });
      }
    },

    finish() {
      if (pages.length || !placements.length) return;
      const maxHeight = kit.renderer.capabilities.maxTextureSize;
      ({ cells, pageHeights } = pack(widths, maxHeight));

      const canvases = pageHeights.map(height => {
        const canvas = document.createElement('canvas');
        canvas.width = ATLAS_WIDTH;
        canvas.height = height;
        return canvas;
      });
      for (const [name, cell] of cells) drawName(canvases[cell.page].getContext('2d')!, name, cell);

      pages = canvases.map((canvas, page) => {
        const positions: number[] = [];
        const here = placements.filter(l => cells.get(l.name)!.page === page);
        for (const l of here) {
          l.page = page;
          l.first = positions.length / 3;
          l.positions = labelTriangles(l, l.lay);
          for (const v of l.positions) positions.push(v);
        }
        const uvs = new Float32Array(positions.length / 3 * 2);
        for (const l of here) writeUvs(uvs, l, cells.get(l.name)!, canvas.height);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = kit.renderer.capabilities.getMaxAnisotropy(); // stays sharp at low view angles
        const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false });
        const mesh = new THREE.Mesh(geometry, material);
        group.add(mesh);
        return { uvs, mesh, texture, material };
      });
    },

    setHeight(y) {
      group.position.y = y;
    },

    dispose() {
      group.removeFromParent();
      for (const { mesh, texture, material } of pages) {
        mesh.geometry.dispose();
        texture.dispose();
        material.dispose();
      }
      group.clear();
      pages = [];
      placements.length = 0;
    },

    // Both cameras look along the car, so text reads upright when it runs toward the car's right. The text on the car's
    // own street runs along the car, right at the turning point, so it flips only when well past it: else it flickers.
    update(heading) {
      const changed = new Set<Page>();
      for (const l of placements) {
        const flipped = labelFlipped(l.dirX, l.dirZ, heading, l.flipped);
        if (flipped === l.flipped) continue;
        l.flipped = flipped;
        const page = pages[l.page];
        if (!page) continue; // not finished yet
        writeUvs(page.uvs, l, cells.get(l.name)!, pageHeights[l.page]);
        changed.add(page);
      }
      for (const page of changed) page.mesh.geometry.attributes.uv.needsUpdate = true;
    },
  };
}
