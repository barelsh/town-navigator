export type Position = number[];
export type Rect = [minX: number, minY: number, maxX: number, maxY: number];
export function ringArea(ring: Position[]): number;
export function clipRing(ring: Position[], rect: Rect): Position[] | null;
export function clipPolygon(rings: Position[][], rect: Rect): Position[][] | null;
export function clipLine(coords: Position[], rect: Rect): Position[][];
export function boundsOf(ring: Position[]): Rect;
