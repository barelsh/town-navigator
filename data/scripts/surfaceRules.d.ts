// Types for surfaceRules.js, so TypeScript code can import the plain-JS rules.

export const SURFACE_RULES: [kind: string, match: Record<string, string[] | '*'>][];
export function surfaceKindOf(tags: Record<string, string | undefined> | null | undefined): string | undefined;
export const WATERWAY_TYPES: Set<string>;
export function isTreePoint(feature: { geometry?: { type?: string } | null; properties?: Record<string, string | undefined> | null }): boolean;
