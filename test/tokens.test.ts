import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, blend, colourDistance, contrastRatio, parseTokens, resolveToken, tokenBlocks } from '../scripts/tokens-lib.mjs';
import {
  CAPTION_COLORS, CARD_BG, CHART_SERIES, FACE_COLORS, FIND_COLORS, PROVIDER_COLORS, PROVIDER_TOKEN_IDS, STATUS_COLORS, WINDOW_BG, markVar, providerColor, providerVar, themeColors,
} from '../src/renderer/src/theme/tokens';
import { CELL_GAP, CELL_HEAD_HEIGHT } from '../src/shared/cellBox';
import { BUILTIN_PROVIDER_IDS } from '../src/shared/providers.gen';
import { DEFAULT_SSH_THEME, sshThemeById } from '../src/shared/sshThemes';

const css = readFileSync(TOKENS_CSS, 'utf8');
const THEMES = ['dark', 'light'] as const;
type Theme = (typeof THEMES)[number];
const maps: Record<Theme, Record<string, string>> = { dark: parseTokens(css, 'dark'), light: parseTokens(css, 'light') };
const map = maps.dark;
const of = (theme: Theme) => (name: string): string => resolveToken(maps[theme], name).replace(/\s+/g, '');
const v = of('dark');
const CONTRACT = ['surface-page', 'surface-chrome', 'surface-sidebar', 'surface-card', 'surface-field', 'surface-track', 'surface-popover', 'surface-code', 'surface-overlay', 'surface-hover', 'surface-active', 'surface-selected', 'surface-raised', 'surface-desk', 'veil', 'text-on-veil',
  'border-subtle', 'border-strong', 'text-primary', 'text-secondary', 'text-muted', 'text-on-accent', 'text-inverse', 'primary', 'primary-hover', 'primary-active', 'primary-text',
  'accent', 'accent-soft', 'accent-text', 'focus-line', 'focus-ring', 'scroll-thumb', 'scroll-thumb-hover', 'find-match', 'find-current', 'text-on-find', 'ink-share',
  'status-ok', 'status-ok-soft', 'status-warning', 'status-warning-soft', 'status-danger', 'status-danger-soft', 'status-info', 'status-info-soft', 'status-working', 'status-waiting',
  ...PROVIDER_TOKEN_IDS.map((id: string) => `provider-${id}`), 'provider-custom', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `chart-${n}`),
  'radius-xs', 'radius-sm', 'radius-lg', 'radius-xl', 'radius-pill', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `space-${n}`),
  'text-count', 'text-xs', 'text-sm', 'text-md', 'text-lg', 'text-xl', 'text-2xl', 'weight-regular', 'weight-medium', 'weight-semibold', 'font-ui', 'font-mono',
  'control-h-xs', 'control-h-sm', 'control-h-md', 'control-h-lg', 'dur-fast', 'dur-base', 'dur-slow', 'ease-standard', 'shadow-popover', 'shadow-dialog',
  'z-sticky', 'z-dropdown', 'z-popover', 'z-dialog', 'z-toast', 'z-tooltip', 'cell-gap', 'grid-padding', 'cell-head-height'];

describe('design tokens', () => {
  it('defines every contract token', () => {
    expect(PROVIDER_TOKEN_IDS).toEqual(['claude', 'codex', 'opencode', 'cursor', 'grok', 'gemini', 'antigravity', 'copilot', 'cline', 'kimi', 'mistral', 'devin', 'pi', 'qwen', 'goose']);
    expect(CONTRACT.filter((name) => !(`--${name}` in map))).toEqual([]);
  });
  it('has a token for exactly the built-in providers', () => {
    expect([...PROVIDER_TOKEN_IDS]).toEqual([...BUILTIN_PROVIDER_IDS]);
  });
  it('holds the values the owner chose', () => {
    const surfaces = ['chrome', 'page', 'sidebar', 'card', 'field', 'track', 'popover', 'code'].map((name) => `--surface-${name}`);
    const rest = ['--border-subtle', '--border-strong', '--text-primary', '--text-secondary', '--text-muted', '--primary', '--primary-text', '--accent', '--accent-text', '--focus-line'];
    expect([...surfaces, ...rest].map(of('dark'))).toEqual(['#121212', '#161616', '#121212', '#1c1c1c', '#242424', '#333333', '#1f1f1f', '#121212',
      '#2a2a2a', '#4a4a4a', '#f2f2f2', '#a8a8a8', '#8c8c8c', '#ededed', '#171717', '#3b82f6', '#7fb0ff', '#737373']);
    expect([...surfaces, ...rest].map(of('light'))).toEqual(['#f7f7f7', '#ffffff', '#f7f7f7', '#ffffff', '#f0f0f0', '#dedede', '#ffffff', '#f7f7f7',
      '#e6e6e6', '#b8b8b8', '#1a1a1a', '#5c5c5c', '#6b6b6b', '#1f1f1f', '#ffffff', '#2563eb', '#1d4ed8', '#737373']);
    expect([v('--radius-xs'), v('--radius-sm'), v('--radius-lg'), v('--radius-xl'), v('--radius-pill'), v('--text-md'), v('--cell-gap'), v('--grid-padding'), v('--cell-head-height')])
      .toEqual(['5px', '8px', '12px', '16px', '999px', '13px', '10px', '10px', '34px']);
    // The frame is one surface: title bar, tabs, rail and lists have no line between them.
    for (const t of THEMES.map(of)) expect(t('--surface-sidebar')).toBe(t('--surface-chrome'));
    expect(['xs', 'sm', 'md', 'lg'].map((size) => v(`--control-h-${size}`))).toEqual(['22px', '28px', '32px', '36px']);
    expect(['count', 'xs', 'sm', 'md', 'lg'].map((size) => v(`--text-${size}`))).toEqual(['11px', '12px', '12px', '13px', '14px']);
    expect([v('--dur-fast'), v('--dur-base'), v('--dur-slow'), v('--ease-standard')]).toEqual(['100ms', '160ms', '200ms', 'cubic-bezier(.2,.8,.2,1)']);
  });
  it('gives every colour a light value, and the light block nothing else', () => {
    const { base, light } = tokenBlocks(css) as { base: Record<string, string>; light: Record<string, string> };
    const themed = Object.keys(base).filter((name) => (/#[0-9a-f]{3,8}\b|rgba?\(/i.test(base[name]) && !/^--(face-|veil$|text-on-veil$)/.test(name)) || name === '--ink-share');
    expect(Object.keys(light).sort()).toEqual(themed.sort());
  });
  it('has greys without a hue', () => {
    for (const theme of THEMES) {
      for (const [name, value] of Object.entries(maps[theme])) {
        if (!/^--(surface|border|text|primary|focus-line)/.test(name)) continue;
        const hex = /^#(..)(..)(..)$/.exec(value);
        if (hex) expect(new Set(hex.slice(1)).size, `${theme} ${name}`).toBe(1);
      }
    }
  });
  it('every var() inside tokens.css points at a token', () => {
    for (const theme of THEMES) for (const name of Object.keys(maps[theme])) expect(() => resolveToken(maps[theme], name)).not.toThrow();
  });
  it('tokens.ts mirrors tokens.css', () => {
    expect(CARD_BG).toBe(v('--surface-card'));
    expect(WINDOW_BG).toBe(v('--surface-chrome'));
    expect(CAPTION_COLORS.background).toBe(WINDOW_BG);
    expect([FIND_COLORS.match, FIND_COLORS.current, FIND_COLORS.currentText]).toEqual([v('--find-match'), v('--find-current'), v('--text-on-find')]);
    for (const id of [...PROVIDER_TOKEN_IDS, 'custom'] as const) expect(PROVIDER_COLORS[id]).toBe(v(`--provider-${id}`));
    expect(CHART_SERIES).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--chart-${n})`));
    for (const theme of THEMES) {
      const t = of(theme);
      expect(themeColors(theme)).toEqual({
        cardBg: t('--surface-card'), windowBg: t('--surface-chrome'), caption: { background: t('--surface-chrome'), symbol: theme === 'dark' ? '#8a8a8a' : t('--text-secondary') },
        find: { match: t('--find-match'), current: t('--find-current'), currentText: t('--text-on-find') },
      });
    }
    expect([CARD_BG, WINDOW_BG, CAPTION_COLORS, FIND_COLORS]).toEqual([themeColors('dark').cardBg, themeColors('dark').windowBg, themeColors('dark').caption, themeColors('dark').find]);
    expect(FACE_COLORS.map((_, i) => v(`--face-${i + 1}`))).toEqual([...FACE_COLORS]);
    for (const [k, hex] of Object.entries(STATUS_COLORS)) expect(hex).toBe(v(`--status-${k}`));
    expect([providerColor('gemini'), providerColor('custom-foo'), providerColor('endpoint-x'), providerColor('nope')]).toEqual([PROVIDER_COLORS.gemini, PROVIDER_COLORS.custom, PROVIDER_COLORS.custom, PROVIDER_COLORS.custom]);
    expect([providerVar('claude'), providerVar('custom-foo')]).toEqual(['var(--provider-claude)', 'var(--provider-custom)']);
    // A mark of one colour is ink; one with a colour of its own keeps it.
    expect(['codex', 'opencode', 'grok', 'cursor', 'gemini', 'custom-foo'].map(markVar)).toEqual([...Array(4).fill('var(--text-primary)'), 'var(--provider-gemini)', 'var(--provider-custom)']);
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
  describe.each(THEMES)('contrast in %s', (theme) => {
    const t = of(theme);
    const GROUNDS = ['chrome', 'page', 'sidebar', 'card', 'field', 'popover', 'code', 'desk'].map((name) => `--surface-${name}`);
    const reads = (ink: string, ground: string, least: number, on?: string) => {
      const colour = on ? blend(t(ground), t(on)) : t(ground);
      expect(contrastRatio(t(ink), colour), `${ink} on ${ground}${on ? ` over ${on}` : ''}`).toBeGreaterThanOrEqual(least);
    };
    it('of text on every surface', () => {
      const inks = ['--text-primary', '--text-secondary', '--text-muted', '--accent-text', '--status-ok', '--status-warning', '--status-danger', '--status-info', '--status-waiting',
        ...[...PROVIDER_TOKEN_IDS, 'custom'].map((id) => `--provider-${id}`)];
      for (const ink of inks) for (const ground of GROUNDS) reads(ink, ground, 4.5);
    });
    // --text-muted and --focus-line are not among them: a row with a fill makes both --text-secondary (test/token-meaning.test.ts).
    it('of text on a chosen row and one under the pointer', () => {
      for (const under of ['--surface-chrome', '--surface-sidebar', '--surface-page', '--surface-card', '--surface-popover']) {
        for (const ink of ['--text-primary', '--text-secondary', '--accent-text', '--status-ok', '--status-warning', '--status-danger', '--status-waiting']) {
          for (const fill of ['--surface-hover', '--surface-active', '--surface-selected']) reads(ink, fill, 4.5, under);
        }
      }
    });
    it('of a number on the veil over the lightest and the darkest picture', () => {
      for (const picture of ['#ffffff', '#808080', '#000000']) expect(contrastRatio(t('--text-on-veil'), blend(t('--veil'), picture)), picture).toBeGreaterThanOrEqual(4.5);
    });
    it('of text on the soft fill of its own colour', () => {
      for (const under of ['--surface-page', '--surface-sidebar', '--surface-card', '--surface-field', '--surface-chrome']) {
        reads('--accent-text', '--accent-soft', 4.5, under);
        for (const state of ['ok', 'warning', 'danger', 'info']) reads(`--status-${state}`, `--status-${state}-soft`, 4.5, under);
        for (const soft of ['--accent-soft', '--status-ok-soft', '--status-danger-soft']) reads('--text-primary', soft, 4.5, under);
      }
    });
    it('of text on a filled ground', () => {
      for (const ground of ['--primary', '--primary-hover', '--primary-active']) reads('--primary-text', ground, 4.5);
      for (const ink of ['--text-primary', '--accent-text']) reads(ink, '--surface-raised', 4.5);
      for (const ground of ['--text-primary', '--text-secondary']) reads('--text-inverse', ground, 4.5);
      for (const ground of ['--accent', '--status-waiting', '--status-ok', '--status-danger', '--text-secondary']) reads('--text-on-accent', ground, 4.5);
      reads('--text-on-find', '--find-current', 4.5);
      reads('--text-primary', '--find-match', 4.5);
    });
    it('of code', () => {
      const inks = Object.keys(map).filter((name) => name.startsWith('--syntax-'));
      expect(inks).toHaveLength(10);
      for (const ink of inks) for (const ground of ['--surface-code', '--surface-page', '--surface-card', '--surface-field']) reads(ink, ground, 4.5);
    });
    it('of focus, marks and chart series', () => {
      for (const ground of GROUNDS) for (const mark of ['--focus-line', '--accent', '--primary']) reads(mark, ground, 3);
      for (let n = 1; n <= 8; n++) for (const ground of ['--surface-page', '--surface-card']) reads(`--chart-${n}`, ground, 3);
      reads('--text-secondary', '--surface-track', 3);
    });
    it('between chart series that lie side by side, for colour blind people too', () => {
      for (let n = 1; n < 8; n++) {
        const [a, b] = [t(`--chart-${n}`), t(`--chart-${n + 1}`)];
        expect(colourDistance(a, b), `${n}`).toBeGreaterThanOrEqual(15);
        for (const eye of ['protan', 'deutan', 'tritan']) expect(colourDistance(a, b, eye), `${n} ${eye}`).toBeGreaterThanOrEqual(7.5);
      }
    });
  });
  it('keeps grey terminal text readable on the card', () => {
    expect(contrastRatio(sshThemeById(DEFAULT_SSH_THEME).colors.brightBlack, CARD_BG)).toBeGreaterThanOrEqual(3);
  });
});
