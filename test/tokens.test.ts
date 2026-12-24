import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, contrastRatio, parseTokens, resolveToken } from '../scripts/tokens-lib.mjs';
import { CAPTION_COLORS, CARD_BG, CHART_SERIES, FACE_COLORS, FIND_COLORS, PROVIDER_COLORS, PROVIDER_TOKEN_IDS, STATUS_COLORS, WINDOW_BG, providerColor, providerVar } from '../src/renderer/src/theme/tokens';
import { CELL_GAP, CELL_HEAD_HEIGHT } from '../src/shared/cellBox';
import { BUILTIN_PROVIDER_IDS } from '../src/shared/providers.gen';
import { DEFAULT_SSH_THEME, sshThemeById } from '../src/shared/sshThemes';

const map: Record<string, string> = parseTokens(readFileSync(TOKENS_CSS, 'utf8'));
const v = (name: string): string => resolveToken(map, name).replace(/\s+/g, '');
const CONTRACT = ['surface-page', 'surface-chrome', 'surface-sidebar', 'surface-card', 'surface-field', 'surface-track', 'surface-popover', 'surface-overlay', 'surface-hover', 'surface-active',
  'border-subtle', 'text-primary', 'text-secondary', 'text-muted', 'accent', 'accent-soft', 'accent-text', 'focus-ring',
  'status-ok', 'status-ok-soft', 'status-warning', 'status-warning-soft', 'status-danger', 'status-danger-soft', 'status-info', 'status-info-soft', 'status-working', 'status-waiting',
  ...PROVIDER_TOKEN_IDS.map((id: string) => `provider-${id}`), 'provider-custom', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `chart-${n}`),
  'radius-xs', 'radius-sm', 'radius-lg', 'radius-pill', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `space-${n}`),
  'text-xs', 'text-sm', 'text-md', 'text-lg', 'text-xl', 'text-2xl', 'weight-regular', 'weight-medium', 'weight-semibold', 'font-ui', 'font-mono',
  'control-h-sm', 'control-h-md', 'control-h-lg', 'dur-fast', 'dur-base', 'ease-standard', 'shadow-popover',
  'z-sticky', 'z-dropdown', 'z-popover', 'z-dialog', 'z-toast', 'z-tooltip', 'cell-gap', 'grid-padding', 'cell-head-height'];

describe('design tokens', () => {
  it('defines every contract token', () => {
    expect(PROVIDER_TOKEN_IDS).toEqual(['claude', 'codex', 'opencode', 'cursor', 'grok', 'gemini', 'antigravity', 'copilot', 'cline', 'kimi', 'mistral', 'devin', 'pi', 'qwen', 'goose']);
    expect(CONTRACT.filter((name) => !(`--${name}` in map))).toEqual([]);
  });
  it('has a token for exactly the built-in providers', () => {
    expect([...PROVIDER_TOKEN_IDS]).toEqual([...BUILTIN_PROVIDER_IDS]);
  });
  it('holds the given values of variant A', () => {
    expect([v('--surface-page'), v('--surface-chrome'), v('--surface-sidebar'), v('--surface-card'), v('--surface-field'), v('--border-subtle'), v('--surface-track')])
      .toEqual(['#17181b', '#131416', '#151619', '#1d1f23', '#25272c', '#2a2c31', '#2c2f35']);
    expect([v('--text-primary'), v('--text-secondary'), v('--text-muted')]).toEqual(['#e4e4e7', '#a1a1aa', '#71717a']);
    expect([v('--accent'), v('--accent-soft'), v('--accent-text'), v('--focus-ring')]).toEqual(['#6d8dfa', 'rgba(109,141,250,.16)', '#a5b8ff', '0003pxrgba(109,141,250,.15)']);
    expect([v('--status-ok'), v('--status-warning'), v('--status-warning-soft'), v('--provider-claude'), v('--provider-codex')]).toEqual(['#86d4a0', '#f5d36b', 'rgba(250,204,21,.12)', '#e8916b', '#86d4a0']);
    expect([v('--radius-xs'), v('--radius-sm'), v('--radius-lg'), v('--radius-pill'), v('--text-md'), v('--cell-gap'), v('--grid-padding'), v('--cell-head-height')])
      .toEqual(['5px', '8px', '11px', '999px', '13px', '10px', '10px', '34px']);
    expect([v('--dur-fast'), v('--dur-base'), v('--ease-standard')]).toEqual(['100ms', '160ms', 'cubic-bezier(.2,.8,.2,1)']);
  });
  it('every var() inside tokens.css points at a token', () => {
    for (const name of Object.keys(map)) expect(() => resolveToken(map, name)).not.toThrow();
  });
  it('tokens.ts mirrors tokens.css', () => {
    expect(CARD_BG).toBe(v('--surface-card'));
    expect(WINDOW_BG).toBe(v('--surface-chrome'));
    expect(CAPTION_COLORS.background).toBe(WINDOW_BG);
    expect([FIND_COLORS.match, FIND_COLORS.current, FIND_COLORS.currentText]).toEqual([v('--find-match'), v('--status-warning'), v('--text-on-accent')]);
    for (const id of [...PROVIDER_TOKEN_IDS, 'custom'] as const) expect(PROVIDER_COLORS[id]).toBe(v(`--provider-${id}`));
    expect(CHART_SERIES.map((_, i) => v(`--chart-${i + 1}`))).toEqual([...CHART_SERIES]);
    expect(FACE_COLORS.map((_, i) => v(`--face-${i + 1}`))).toEqual([...FACE_COLORS]);
    for (const [k, hex] of Object.entries(STATUS_COLORS)) expect(hex).toBe(v(`--status-${k}`));
    expect([providerColor('gemini'), providerColor('custom-foo'), providerColor('endpoint-x'), providerColor('nope')]).toEqual([PROVIDER_COLORS.gemini, PROVIDER_COLORS.custom, PROVIDER_COLORS.custom, PROVIDER_COLORS.custom]);
    expect([providerVar('claude'), providerVar('custom-foo')]).toEqual(['var(--provider-claude)', 'var(--provider-custom)']);
  });
  it('keeps the cell header height of code and CSS equal', () => {
    expect(`${CELL_HEAD_HEIGHT}px`).toBe(v('--cell-head-height'));
  });
  it('keeps the cell gap of code and CSS equal', () => {
    expect(`${CELL_GAP}px`).toBe(v('--cell-gap'));
  });
  it('has faces of agents that are readable and look like no state', () => {
    for (const face of FACE_COLORS) {
      for (const bg of ['--surface-page', '--surface-sidebar', '--surface-card', '--surface-popover']) expect(contrastRatio(face, v(bg)), face).toBeGreaterThanOrEqual(6);
      const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
      for (const state of Object.values(STATUS_COLORS)) {
        expect(Math.hypot(...rgb(face).map((part, i) => part - rgb(state)[i])), `${face} ${state}`).toBeGreaterThan(35);
      }
    }
  });
  it('keeps readable contrast', () => {
    for (const bg of ['--surface-page', '--surface-card', '--surface-sidebar', '--surface-field', '--surface-popover']) {
      expect(contrastRatio(v('--text-primary'), v(bg))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(v('--text-secondary'), v(bg))).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio(v('--text-primary'), v('--find-match'))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(v('--text-on-accent'), v('--status-warning'))).toBeGreaterThanOrEqual(4.5);
    for (const bg of ['--surface-page', '--surface-card']) expect(contrastRatio(v('--text-muted'), v(bg))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(v('--text-on-accent'), v('--accent'))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(sshThemeById(DEFAULT_SSH_THEME).colors.brightBlack, CARD_BG)).toBeGreaterThanOrEqual(3);
  });
});
