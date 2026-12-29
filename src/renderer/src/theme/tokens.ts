// The few design token values code needs (xterm, the native window, saved colours), and the names of those it hands to CSS.
// Copied from tokens.css; test/tokens.test.ts keeps both equal. Where CSS or SVG paints, a `var(--...)` follows the theme by itself;
// a canvas asks `themeColors(currentTheme())` and again after a change (theme.ts).
import type { ThemeName } from '../../../shared/appearance';
import type { BuiltinProviderId } from '../../../shared/providers.gen';

export { CONTROL_H, FOOT_H, HEAD_H, ROW_H, ROW_H_2 } from './sizes.gen';

/** The values of the dark theme; `themeColors` has those of both. */
export const CARD_BG = '#1c1c1c';
export const WINDOW_BG = '#121212';

/** The built-in provider ids with a `--provider-<id>` token, in registry order (test/tokens.test.ts keeps it equal to the registry). */
export const PROVIDER_TOKEN_IDS: readonly BuiltinProviderId[] = ['claude', 'codex', 'opencode', 'cursor', 'grok', 'gemini', 'antigravity', 'copilot', 'cline', 'kimi', 'mistral', 'devin', 'pi', 'qwen', 'goose'];

/** The dark values: what a colour that is saved (a cell profile) starts from. What is painted takes `providerVar`. */
export const PROVIDER_COLORS: Readonly<Record<BuiltinProviderId | 'custom', string>> = Object.freeze({
  claude: '#e8916b',
  codex: '#86d4a0',
  opencode: '#c7c7cc',
  cursor: '#b4b4f0',
  grok: '#d4d4d8',
  gemini: '#8ab4f8',
  antigravity: '#bef264',
  copilot: '#a78bfa',
  cline: '#7dd3fc',
  kimi: '#f0abfc',
  mistral: '#fdba74',
  devin: '#5eead4',
  pi: '#fca5a5',
  qwen: '#c4b5fd',
  goose: '#fcd34d',
  custom: '#a1a1aa',
});

function isTokenId(id: string): id is BuiltinProviderId {
  return (PROVIDER_TOKEN_IDS as readonly string[]).includes(id);
}

/** The provider's dark colour as hex, for a colour that is saved; custom (`custom-*`), endpoint (`endpoint-*`) and unknown ids get the custom colour. */
export function providerColor(id: string): string {
  return isTokenId(id) ? PROVIDER_COLORS[id] : PROVIDER_COLORS.custom;
}

/** The provider's colour as a CSS variable reference, for inline styles. */
export function providerVar(id: string): string {
  return isTokenId(id) ? `var(--provider-${id})` : 'var(--provider-custom)';
}

/** Providers whose mark has no colour of its own: it is drawn in the colour of the text. */
const PLAIN_MARKS: ReadonlySet<string> = new Set<BuiltinProviderId>(['codex', 'opencode', 'cursor', 'grok', 'copilot', 'cline', 'pi', 'goose']);

/** The colour of a provider's mark as a CSS variable reference. */
export const markVar = (id: string): string => (PLAIN_MARKS.has(id) ? 'var(--text-primary)' : providerVar(id));

/** The chart series in order, as CSS variable references. */
export const CHART_SERIES: readonly string[] = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--chart-${n})`));

/** The tints an agent's face can have (`--face-1` to `--face-8`). */
export const FACE_COLORS: readonly string[] = Object.freeze(['#a9a4f0', '#cba4e6', '#e3a3c4', '#dda68c', '#cdbb95', '#a9c08f', '#6fbfc0', '#8cc0d6']);

/** A colour of a brand or a user as ink (a letter, a glyph): the light theme mixes the colour of the text in, so it can be read. */
export const ink = (color: string): string => `color-mix(in srgb, ${color} var(--ink-share), var(--text-primary))`;

/** The ground a colour from a file is made readable on, the same here and in `desk/faces.rs` (`BACK`): test/golden/agent-looks.jsonl holds both. */
export const FACE_GROUND = '#131416';

/** The colour names Claude Code writes into an agent file, as the nearest tint. */
export const CLAUDE_FACE_COLORS: Readonly<Record<string, string>> = Object.freeze({
  purple: FACE_COLORS[0], pink: FACE_COLORS[2], red: FACE_COLORS[3], orange: FACE_COLORS[3], yellow: FACE_COLORS[4], green: FACE_COLORS[5], cyan: FACE_COLORS[6], blue: FACE_COLORS[7],
});

export const STATUS_COLORS: Readonly<{ ok: string; warning: string; danger: string; info: string; working: string; waiting: string }> = Object.freeze({
  ok: '#86d4a0',
  warning: '#f5d36b',
  danger: '#f28b82',
  info: '#7fb0ff',
  working: '#f5d36b',
  waiting: '#7fb0ff',
});

/** Find in a terminal (xterm decorations): the matches, and the current one with its text. */
export const FIND_COLORS: Readonly<{ match: string; current: string; currentText: string }> = Object.freeze({ match: '#4d4733', current: '#f5d36b', currentText: '#171717' });

/** Native caption (window controls) colours: the chrome background and the 1.2.8 symbol grey. */
export const CAPTION_COLORS: Readonly<{ background: string; symbol: string }> = Object.freeze({ background: WINDOW_BG, symbol: '#8a8a8a' });

export interface ThemeColors {
  cardBg: string;
  windowBg: string;
  caption: typeof CAPTION_COLORS;
  find: typeof FIND_COLORS;
}

const THEME_COLORS: Readonly<Record<ThemeName, ThemeColors>> = Object.freeze({
  dark: { cardBg: CARD_BG, windowBg: WINDOW_BG, caption: CAPTION_COLORS, find: FIND_COLORS },
  light: { cardBg: '#ffffff', windowBg: '#f7f7f7', caption: { background: '#f7f7f7', symbol: '#5c5c5c' }, find: { match: '#fbe7a1', current: '#f0a92e', currentText: '#171717' } },
});

/** The colours of a theme for what is painted by code: terminals, the window buttons, find in a terminal. */
export const themeColors = (theme: ThemeName): ThemeColors => THEME_COLORS[theme];
