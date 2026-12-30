// The turn arrows and small marks as SVG. IBM Plex Sans Hebrew has none of ↖ ↰ ↱ ⤺ ⟲ ⚑ ◀ ▶ ★, so drawing them keeps
// their weight and size the same on every computer.

const stroke = (d: string, w = 17) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linejoin="bevel"/>`;
const fill = (d: string) => `<path d="${d}" fill="currentColor"/>`;
const svg = (body: string, flip = false) =>
  `<svg viewBox="0 0 100 100" aria-hidden="true">${flip ? `<g transform="translate(100 0) scale(-1 1)">${body}</g>` : body}</svg>`;

const LEFT = stroke('M78 100V48Q78 34 64 34H22') + fill('M34 6L4 34L34 62Z');
const SLIGHT = stroke('M68 100V64L35 31') + fill('M12 8L56 14L18 52Z');
const SHARP = stroke('M76 100V22L38 58') + fill('M12 84L16 38L58 80Z');

/** Keyed by the characters navigation already puts in `glyph` (nav/navTurns.ts). */
const BY_GLYPH: Record<string, string> = {
  '↑': svg(stroke('M50 100V32') + fill('M20 38L50 4L80 38Z')),
  '↖': svg(SLIGHT), '↗': svg(SLIGHT, true),
  '↰': svg(LEFT), '↱': svg(LEFT, true),
  '↲': svg(SHARP), '↳': svg(SHARP, true),
  '⤺': svg(stroke('M80 100V44Q80 16 54 16Q28 16 28 44V64') + fill('M0 60H56L28 94Z')),
  '⟲': svg(`<circle cx="50" cy="56" r="20" fill="none" stroke="currentColor" stroke-width="13"/>${stroke('M50 100V76')}${stroke('M50 36V26')}${fill('M26 28L50 2L74 28Z')}`),
  '⚑': svg(stroke('M24 100V6', 12) + fill('M30 8H94L76 30L94 52H30Z')),
  '⟳': svg(stroke('M81 50A31 31 0 1 1 62 21', 13) + fill('M56 0L92 24L54 44Z')),
};

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** The drawn icon for a navigation glyph; a glyph with no drawing stays text. */
export const glyphIcon = (glyph: string): string => BY_GLYPH[glyph] ?? escapeHtml(glyph);

export const CROSS = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M2 2l16 16M18 2L2 18"/></svg>';
export const TRIANGLE_LEFT = '<svg viewBox="0 0 14 16" fill="currentColor" aria-hidden="true"><path d="M13 0v16L1 8z"/></svg>';
export const TRIANGLE_RIGHT = '<svg viewBox="0 0 14 16" fill="currentColor" aria-hidden="true"><path d="M1 0v16l12-8z"/></svg>';
export const TICK = '<svg class="tick" viewBox="0 0 18 14" fill="none" stroke="currentColor" stroke-width="3" aria-label="on the route"><path d="M1.5 7l5 5L16.5 1.5"/></svg>';
