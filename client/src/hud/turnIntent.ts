// The HUD side of choosing the next turn: a chip at the top edge, on the side of the turn, that names the queued turn,
// and one curved arrow on the road that shows the path the car will take through the next junction.
//
// The arrow is a single mesh, one draw call: a white halo, a half-strength white body, a flowing white core and a head, all
// layers of one geometry, in the glow look of glowRibbon.ts. The geometry is rebuilt only when the arrow's path changes,
// about once per junction; the part the car has driven over is hidden frame by frame. While navigating (TN-40), a queued turn on the route gets a blue rim and a ✓ on the chip.

import type * as THREE from 'three';
import type { Side, TurnArrow } from '../car/roadLock.ts';
import { ROAD_LINE_Y } from '../town/roads.ts';
import type { Height } from '../scene/lift.ts';
import { createGlowMesh, toGeometry, type GlowMaterial } from './glowRibbon.ts';
import { buildArrowArrays, passedAlong } from './turnArrow.ts';
import { TICK, TRIANGLE_LEFT, TRIANGLE_RIGHT } from './icons.ts';

export const ARROW_Y = ROAD_LINE_Y + 0.04; // above the road, the center lines and the debug overlay

export interface TurnIntentOptions {
  /** The queued turn is the route's turn at that junction (TN-40). */
  onRoute?: boolean;
  /** The car: the arrow is hidden up to it. */
  car?: { x: number; z: number };
}

export interface TurnIntent {
  /** Rebuilds the arrow on the next update, when the ground under it changed (Heights on or off). */
  invalidate(): void;
  /**
   * Shows the queued turn on the chip and the arrow on the road (null: none). `seconds` runs the core's flow.
   */
  update(intent: Side | null, arrow: TurnArrow | null, seconds: number, options?: TurnIntentOptions): void;
}

/** `height(offset)` is where the arrow sits: a flat y, or a function that lifts it onto the road (TN-51). */
export function createTurnIntent(scene: THREE.Scene, material: GlowMaterial, height: (offset: number) => Height = offset => offset): TurnIntent {
  const chip = document.getElementById('turn-chip')!;

  const mesh = createGlowMesh(material, 'turnArrow', 11); // over the navigation overlay's blue
  scene.add(mesh);
  let builtFor = -1; // the arrow version on screen
  let passed = { index: 0, along: 0 }; // where the car is on it

  let chipSide: Side | null = null;
  let chipOnRoute = false;
  return {
    invalidate() { builtFor = -1; },
    update(intent, arrow, seconds, { onRoute = false, car } = {}) {
      const routed = intent !== null && onRoute;
      if (intent !== chipSide || routed !== chipOnRoute) {
        chipSide = intent;
        chipOnRoute = routed;
        chip.hidden = intent === null;
        if (intent) chip.innerHTML = (intent === 'left' ? `${TRIANGLE_LEFT}Next left` : `Next right${TRIANGLE_RIGHT}`) + (routed ? TICK : '');
        chip.classList.toggle('left', intent === 'left');
        chip.classList.toggle('right', intent === 'right');
        chip.classList.toggle('on-route', routed);
      }
      material.uniforms.uTime.value = seconds;
      mesh.visible = arrow !== null;
      if (!arrow) return;
      if (arrow.version !== builtFor) {
        builtFor = arrow.version;
        mesh.geometry.dispose();
        mesh.geometry = toGeometry(buildArrowArrays(arrow.path, arrow.heading, height(ARROW_Y)));
        passed = { index: 0, along: 0 };
      }
      if (car) passed = passedAlong(arrow.path, car, passed.index);
      material.uniforms.uFrom.value = passed.along;
    },
  };
}
