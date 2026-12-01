import type { Position } from './clip.js';
export type PlaysetAnchor = [x: number, y: number, radius: number, angle: number];
export function playsetAnchor(polygon: Position[][]): PlaysetAnchor | undefined;
export function bestAnchor(geometry: { type: string; coordinates: any }): PlaysetAnchor | undefined;
