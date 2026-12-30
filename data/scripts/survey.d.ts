import type { Dem, Origin } from './dem.js';

export interface SurveyLayer {
  id: string;
  resource: string;
  cls: string;
  filter?: string;
  z: 'ELEVATION' | 'METER_CM';
  older?: boolean;
}

export interface SurveyConfig {
  source: string;
  agent: string;
  layers: SurveyLayer[];
  shift: [east: number, north: number];
}

export interface SurveyRow { x: number; y: number; z: number; layer: string }

export interface Survey {
  source: string;
  nearestDistance(x: number, y: number): number;
  nearestResidual(x: number, y: number): number;
  regionalAt(x: number, y: number): number;
  localResidual(x: number, y: number, radius: number, keep?: (index: number) => boolean): number;
  zoneAt(x: number, y: number): 'survey' | 'blend' | 'fabdem';
  points: { xs: number[]; ys: number[]; zs: number[]; residuals: Float64Array };
  stats: { rows: number; good: number; olderDropped: number; points: number; median: number };
}

export const SURVEY_DIR: string;
export const TOWN_SURVEYS: Record<string, SurveyConfig>;
export const NEAR: number;
export const FAR: number;
export const OLDER_KEEP_OUT: number;
export const SIGMA: number;
export const PRIOR: number;
export function parseCsv(text: string): SurveyRow[];
export function loadSurvey(rows: SurveyRow[], options: { config: SurveyConfig; origin: Origin; bbox: number[]; dem: Dem }): Survey;
/** A segment between two survey points a cliff apart, town meters. */
export type CliffSegment = [x1: number, y1: number, x2: number, y2: number];
export function findCliffs(survey: Survey): CliffSegment[][];
export function cliffCells(cliffs: CliffSegment[][]): Set<string>;
export function openMergedDem(dem: Dem, survey: Survey, origin: Origin, cliffs?: CliffSegment[][],
  roads?: { coords: number[][]; halfWidth: number }[]): Dem & { stats: Survey['stats'] };
export function openTownSurvey(town: string, options: { origin: Origin; bbox: number[]; dem: Dem }, dir?: string): Survey | null;
