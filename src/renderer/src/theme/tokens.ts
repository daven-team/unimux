// The few design token values code needs for colours that are saved, and the names of those it hands to CSS. Copied from tokens.css;
// test/tokens.test.ts keeps both equal. Where CSS or SVG paints, a `var(--...)` follows the theme by itself; a canvas asks
// `themeColors(currentTheme())` (themeColors.ts) and again after a change (theme.ts).
import type { BuiltinProviderId } from '../../../shared/providers.gen';

export { CONTROL_H, FOOT_H, HEAD_H, ROW_H, ROW_H_2 } from './sizes.gen';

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

/** A colour of a brand or a user as ink (a letter, a glyph): the light theme mixes the colour of the text in, so it can be read. */
export const ink = (color: string): string => `color-mix(in srgb, ${color} var(--ink-share), var(--text-primary))`;

export const STATUS_COLORS: Readonly<{ ok: string; warning: string; danger: string; info: string; working: string; waiting: string }> = Object.freeze({
  ok: '#86d4a0',
  warning: '#f5d36b',
  danger: '#f28b82',
  info: '#7fb0ff',
  working: '#f5d36b',
  waiting: '#7fb0ff',
});
