// The few design token values code needs (xterm, the native window, charts, provider marks).
// Copied from tokens.css; test/tokens.test.ts keeps both equal.
import type { BuiltinProviderId } from '../../../shared/providers.gen';

export { FOOT_H, HEAD_H, ROW_H, ROW_H_2 } from './sizes.gen';

export const CARD_BG = '#1d1f23';
export const WINDOW_BG = '#131416';

/** The built-in provider ids with a `--provider-<id>` token, in registry order (test/tokens.test.ts keeps it equal to the registry). */
export const PROVIDER_TOKEN_IDS: readonly BuiltinProviderId[] = ['claude', 'codex', 'opencode', 'cursor', 'grok', 'gemini', 'antigravity', 'copilot', 'cline', 'kimi', 'mistral', 'devin', 'pi', 'qwen', 'goose'];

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

/** The provider's colour as hex; custom (`custom-*`), endpoint (`endpoint-*`) and unknown ids get the custom colour. */
export function providerColor(id: string): string {
  return isTokenId(id) ? PROVIDER_COLORS[id] : PROVIDER_COLORS.custom;
}

/** The provider's colour as a CSS variable reference, for inline styles. */
export function providerVar(id: string): string {
  return isTokenId(id) ? `var(--provider-${id})` : 'var(--provider-custom)';
}

export const CHART_SERIES: readonly string[] = Object.freeze(['#e8916b', '#86d4a0', '#8ab4f8', '#a78bfa', '#fcd34d', '#f0abfc', '#6d8dfa', '#a5b8ff']);

/** The tints an agent's face can have (`--face-1` to `--face-8`). */
export const FACE_COLORS: readonly string[] = Object.freeze(['#a9a4f0', '#cba4e6', '#e3a3c4', '#dda68c', '#cdbb95', '#a9c08f', '#6fbfc0', '#8cc0d6']);

/** The colour names Claude Code writes into an agent file, as the nearest tint. */
export const CLAUDE_FACE_COLORS: Readonly<Record<string, string>> = Object.freeze({
  purple: FACE_COLORS[0], pink: FACE_COLORS[2], red: FACE_COLORS[3], orange: FACE_COLORS[3], yellow: FACE_COLORS[4], green: FACE_COLORS[5], cyan: FACE_COLORS[6], blue: FACE_COLORS[7],
});

export const STATUS_COLORS: Readonly<{ ok: string; warning: string; danger: string; info: string; working: string; waiting: string }> = Object.freeze({
  ok: '#86d4a0',
  warning: '#f5d36b',
  danger: '#f28b82',
  info: '#6d8dfa',
  working: '#f5d36b',
  waiting: '#8fb8ff',
});

/** Find in a terminal (xterm decorations): the matches, and the current one with its text. */
export const FIND_COLORS: Readonly<{ match: string; current: string; currentText: string }> = Object.freeze({ match: '#4d4733', current: '#f5d36b', currentText: '#131416' });

/** Native caption (window controls) colours: the chrome background and the 1.2.8 symbol grey. */
export const CAPTION_COLORS: Readonly<{ background: string; symbol: string }> = Object.freeze({ background: WINDOW_BG, symbol: '#8a8a8a' });
