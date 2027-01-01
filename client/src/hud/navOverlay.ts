// The route on the road while navigating (TN-40): a thin blue line in the car's lane for the next 500 m, and blue turn
// arrows in TN-37's style at the next 2 junctions where the route turns. Two meshes, one draw call each, with the
// glow look and clock of the magenta arrow.
//
// The line is rebuilt when the car has moved 25 m along the route, or when the route, the road graph or the arrowed
// zones change; the arrows only when the set of arrowed junctions (or the queued turn riding on one) changes. Between
// rebuilds the shader hides what the car has passed, frame by frame, so nothing is left behind it to vanish in one go.

import * as THREE from 'three';
import { ROAD_LINE_Y } from '../town/roads.ts';
import type { RoadGraph } from '../town/roadGraph.ts';
import { lineSpans, ringPath, turnArrays, upcomingTurns, LINE_AHEAD, type NavTurn, type OnRoute } from '../nav/navTurns.ts';
import type { WorldRoute } from '../nav/routeProgress.ts';
import type { Height } from '../scene/lift.ts';
import { createGlowMaterial, createGlowMesh, toGeometry, type GlowMaterial } from './glowRibbon.ts';
import { ARROW_Y } from './turnIntent.ts';
import { buildRibbonArrays, LINE_LAYERS } from './turnArrow.ts';

const LINE_Y = ROAD_LINE_Y + 0.03;
const LINE_REBUILD = 25; // m along the route between line rebuilds
const RING_RADIUS = 1.5; // m: the 3 m ring at the destination

export interface NavOverlay {
  /** Rebuilds the line and arrows on the next update, when the ground under them changed (Heights on or off). */
  invalidate(): void;
  /** The next 2 arrowed junctions ahead of `along`. Cached per route and graph. */
  turnsAhead(route: WorldRoute, along: number, graph: RoadGraph): NavTurn[];
  /** Draws the route (null: clears it). `onRoute` is the junction where the driver's queued turn is the route's. */
  update(route: WorldRoute | null, along: number, graph: RoadGraph, onRoute: OnRoute | null): void;
}

/** `height(offset)` is where the overlay sits: a flat y, or a function that lifts it onto the road (TN-51). */
export function createNavOverlay(scene: THREE.Scene, material: GlowMaterial, height: (offset: number) => Height = offset => offset): NavOverlay {
  const passed = createGlowMaterial(material.uniforms.uTime); // its own `uFrom`: the car's place on the route
  const line = createGlowMesh(passed, 'navLine', 9);
  const arrows = createGlowMesh(passed, 'navArrows', 10);
  scene.add(line, arrows);

  let cacheFor: { route: WorldRoute; graph: RoadGraph } | null = null;
  let cache = new Map<number, NavTurn | null>();
  let lineKey = '', lineAlong = -Infinity, lineRoute: WorldRoute | null = null;
  let arrowKey = '';

  const replace = (mesh: THREE.Mesh, geometry: THREE.BufferGeometry | null) => {
    mesh.geometry.dispose();
    mesh.geometry = geometry ?? new THREE.BufferGeometry();
    mesh.visible = geometry !== null;
  };

  function turnsAhead(route: WorldRoute, along: number, graph: RoadGraph): NavTurn[] {
    if (!cacheFor || cacheFor.route !== route || cacheFor.graph !== graph) {
      cacheFor = { route, graph };
      cache = new Map();
    }
    return upcomingTurns(graph, route, along, undefined, cache);
  }

  function clear(): void {
    if (!lineRoute && !arrowKey) return; // already clear
    replace(line, null);
    replace(arrows, null);
    lineKey = arrowKey = '';
    lineRoute = null;
    lineAlong = -Infinity;
    cacheFor = null;
    cache = new Map();
  }

  // Ids that change whenever the route or graph objects do, for the rebuild keys.
  const ids = new WeakMap<object, number>();
  let nextId = 1;
  const idOf = (o: object) => ids.get(o) ?? (ids.set(o, nextId), nextId++);

  return {
    turnsAhead,
    invalidate() {
      arrowKey = lineKey = '';
      lineAlong = -Infinity;
    },
    update(route, along, graph, onRoute) {
      if (!route) { clear(); return; }
      passed.uniforms.uFrom.value = along;
      const turns = turnsAhead(route, along, graph);
      const zones = turns.map(t => `${t.index}-${t.last}`).join(',');

      const aKey = `${idOf(route)}|${idOf(graph)}|${zones}|${onRoute ? `${idOf(onRoute.zone)}:${idOf(onRoute.path)}` : ''}`;
      if (aKey !== arrowKey) {
        arrowKey = aKey;
        replace(arrows, turns.length ? toGeometry(turnArrays(turns, onRoute, height(ARROW_Y))) : null);
      }

      const lKey = `${idOf(route)}|${idOf(graph)}|${zones}`;
      if (lKey !== lineKey || route !== lineRoute || Math.abs(along - lineAlong) >= LINE_REBUILD) {
        lineKey = lKey;
        lineRoute = route;
        lineAlong = along;
        // From a rebuild's length behind the car, hidden until it reverses.
        const from = Math.max(0, along - LINE_REBUILD), end = route.cum[route.cum.length - 1];
        const pieces = lineSpans(route, from, along - from + LINE_AHEAD, turns.map(t => t.zone));
        if (along + LINE_AHEAD >= end) pieces.push(ringPath(route.destination, RING_RADIUS, end));
        replace(line, pieces.length ? toGeometry(buildRibbonArrays(pieces, LINE_LAYERS, height(LINE_Y))) : null);
      }
    },
  };
}
