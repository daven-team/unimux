import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, blend, colourDistance, contrastRatio, parseTokens, resolveToken, tokenBlocks } from '../scripts/tokens-lib.mjs';
import { CHART_SERIES, PROVIDER_COLORS, PROVIDER_TOKEN_IDS, STATUS_COLORS, markVar, providerColor, providerVar } from '../src/renderer/src/theme/tokens';
import { themeColors } from '../src/renderer/src/theme/themeColors';
import { FACE_COLORS } from '../src/shared/agentFaces';
import { CELL_GAP, CELL_HEAD_HEIGHT } from '../src/shared/cellBox';
import { BUILTIN_PROVIDER_IDS } from '../src/shared/providers.gen';
import { DEFAULT_SSH_THEME, sshThemeById } from '../src/shared/sshThemes';
import { CELL_COLORS, PICKER_COLORS } from '../src/shared/state';

const css = readFileSync(TOKENS_CSS, 'utf8');
const THEMES = ['dark', 'light'] as const;
type Theme = (typeof THEMES)[number];
const maps: Record<Theme, Record<string, string>> = { dark: parseTokens(css, 'dark'), light: parseTokens(css, 'light') };
const map = maps.dark;
const of = (theme: Theme) => (name: string): string => resolveToken(maps[theme], name).replace(/\s+/g, '');
const v = of('dark');
const CONTRACT = ['surface-page', 'surface-chrome', 'surface-sidebar', 'surface-card', 'surface-field', 'surface-track', 'surface-popover', 'surface-code', 'surface-overlay', 'surface-hover', 'surface-active', 'surface-selected', 'surface-raised', 'surface-desk', 'surface-terminal', 'veil', 'text-on-veil',
  'border-subtle', 'border-strong', 'text-primary', 'text-secondary', 'text-muted', 'text-on-accent', 'text-inverse', 'primary', 'primary-hover', 'primary-active', 'primary-text',
  'accent', 'accent-soft', 'accent-text', 'focus-line', 'focus-ring', 'scroll-thumb', 'scroll-thumb-hover', 'find-match', 'find-current', 'text-on-find', 'ink-share', 'level-ok', 'level-warning', 'level-danger', 'level-track',
  'status-ok', 'status-ok-soft', 'status-warning', 'status-warning-soft', 'status-danger', 'status-danger-soft', 'status-info', 'status-info-soft', 'status-working', 'status-waiting',
  ...PROVIDER_TOKEN_IDS.map((id: string) => `provider-${id}`), 'provider-custom', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `chart-${n}`),
  'radius-xs', 'radius-sm', 'radius-lg', 'radius-xl', 'radius-pill', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `space-${n}`),
  'text-count', 'text-xs', 'text-sm', 'text-md', 'text-lg', 'text-xl', 'text-2xl', 'weight-regular', 'weight-medium', 'weight-semibold', 'font-ui', 'font-mono',
  'control-h-xs', 'control-h-sm', 'control-h-md', 'control-h-lg', 'dur-fast', 'dur-base', 'dur-slow', 'ease-standard', 'shadow-popover', 'shadow-dialog',
  'z-sticky', 'z-dropdown', 'z-popover', 'z-dialog', 'z-toast', 'z-tooltip', 'cell-gap', 'grid-padding', 'cell-head-height', 'cell-tint', 'cell-tint-focus', 'cell-line-share'];

describe('design tokens', () => {
  it('defines every contract token', () => {
    expect(PROVIDER_TOKEN_IDS).toEqual(['claude', 'codex', 'opencode', 'cursor', 'grok', 'gemini', 'antigravity', 'copilot', 'cline', 'kimi', 'mistral', 'devin', 'pi', 'qwen', 'goose']);
    expect(CONTRACT.filter((name) => !(`--${name}` in map))).toEqual([]);
  });
  it('has a token for exactly the built-in providers', () => {
    expect([...PROVIDER_TOKEN_IDS]).toEqual([...BUILTIN_PROVIDER_IDS]);
  });
  it('holds the chosen values', () => {
    const surfaces = ['chrome', 'page', 'sidebar', 'card', 'field', 'track', 'popover', 'code'].map((name) => `--surface-${name}`);
    const rest = ['--border-subtle', '--border-strong', '--text-primary', '--text-secondary', '--text-muted', '--primary', '--primary-text', '--accent', '--accent-text', '--focus-line'];
    expect([...surfaces, ...rest].map(of('dark'))).toEqual(['#0e0e0e', '#161616', '#161616', '#1c1c1c', '#242424', '#333333', '#1f1f1f', '#121212',
      '#2a2a2a', '#4a4a4a', '#f2f2f2', '#a8a8a8', '#8c8c8c', '#ededed', '#171717', '#3b82f6', '#7fb0ff', '#737373']);
    expect([...surfaces, ...rest].map(of('light'))).toEqual(['#f5f5f5', '#ffffff', '#ffffff', '#ffffff', '#f0f0f0', '#dedede', '#ffffff', '#f7f7f7',
      '#e6e6e6', '#b8b8b8', '#1a1a1a', '#5c5c5c', '#6b6b6b', '#1f1f1f', '#ffffff', '#2563eb', '#1d4ed8', '#737373']);
    expect([v('--radius-xs'), v('--radius-sm'), v('--radius-lg'), v('--radius-xl'), v('--radius-pill'), v('--text-md'), v('--cell-gap'), v('--grid-padding'), v('--cell-head-height')])
      .toEqual(['5px', '8px', '12px', '16px', '999px', '13px', '10px', '10px', '34px']);
    // The list, the work and the panel at the right are one sheet on the ground of the frame.
    for (const t of THEMES.map(of)) expect(t('--surface-sidebar')).toBe(t('--surface-page'));
    expect(['ok', 'warning', 'danger', 'track'].map((name) => THEMES.map((theme) => of(theme)(`--level-${name}`)))).toEqual([
      ['#45c07a', '#1f9d57'], ['#f2b33d', '#cf7400'], ['#f0655c', '#dc3a32'], ['rgba(255,255,255,.13)', 'rgba(0,0,0,.1)']]);
    expect(['xs', 'sm', 'md', 'lg'].map((size) => v(`--control-h-${size}`))).toEqual(['22px', '28px', '32px', '36px']);
    expect(['count', 'xs', 'sm', 'md', 'lg'].map((size) => v(`--text-${size}`))).toEqual(['11px', '12px', '12px', '13px', '14px']);
    expect([v('--dur-fast'), v('--dur-base'), v('--dur-slow'), v('--ease-standard')]).toEqual(['100ms', '160ms', '200ms', 'cubic-bezier(.2,.8,.2,1)']);
  });
  it('gives every colour a light value, and the light block nothing else', () => {
    const { base, light } = tokenBlocks(css) as { base: Record<string, string>; light: Record<string, string> };
    const themed = Object.keys(base).filter((name) => (/#[0-9a-f]{3,8}\b|rgba?\(/i.test(base[name]) && !/^--(veil$|text-on-veil$)/.test(name)) || name === '--ink-share');
    expect(Object.keys(light).sort()).toEqual(themed.sort());
  });
  it('is compact by one block of heights and gaps, and leaves alone what virtual lists count with', () => {
    const clean = css.replace(/\/\*[^]*?\*\//g, '');
    const blocks = [...clean.matchAll(/\[data-density='compact'\] \{([^}]*)\}/g)];
    expect(blocks).toHaveLength(1);
    const compact = Object.fromEntries([...blocks[0][1].matchAll(/(--[\w-]+): ([^;]+);/g)].map((m) => [m[1], m[2]]));
    const both = Object.fromEntries(Object.entries(compact).map(([name, value]) => [name, [v(name), resolveToken({ ...map, [name]: value }, name)]]));
    expect(both).toEqual({
      '--control-h-sm': ['28px', '24px'], '--control-h-md': ['32px', '28px'], '--control-h-lg': ['36px', '32px'],
      '--item-h-two': ['56px', '44px'], '--list-face': ['40px', '30px'], '--item-h-setting': ['52px', '40px'], '--item-h-sub': ['26px', '22px'],
      '--item-h-row': ['40px', '34px'], '--item-h-card': ['76px', '64px'], '--item-pad': ['6px', '4px'],
      '--tab-strip-h': ['34px', '30px'], '--cell-head-height': ['34px', '28px'], '--text-lg': ['14px', '13px'], '--chat-gap': ['12px', '8px'], '--chat-field': ['48px', '44px'],
    });
    for (const name of ['--row-h', '--row-h-2', '--head-h', '--foot-h']) expect(name in compact, name).toBe(false);
    // One block, no component that asks: a rule of its own somewhere else would be a second place.
    const asking = globSync('src/renderer/src/**/*.css').filter((file) => /data-density/.test(readFileSync(file, 'utf8').replace(/\/\*[^]*?\*\//g, '')));
    expect(asking.map((file) => file.replaceAll('\\', '/'))).toEqual(['src/renderer/src/theme/tokens.css']);
  });
  it('reads neither the compact sizes nor the flow of a theme as tokens of a theme', () => {
    expect(css).toMatch(/@property --flow-r \{ syntax: '<length>'; inherits: true; initial-value: 0px; \}/);
    expect(css).toContain('.is-theme-flowing::view-transition-new(root)');
    for (const theme of THEMES) {
      expect([maps[theme]['--control-h-md'], maps[theme]['--item-pad'], maps[theme]['--text-lg']], theme).toEqual(['32px', 'var(--space-3)', '14px']);
      expect(['--flow-r', '--flow-at', 'initial-value'].filter((name) => name in maps[theme])).toEqual([]);
    }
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
    for (const id of [...PROVIDER_TOKEN_IDS, 'custom'] as const) expect(PROVIDER_COLORS[id]).toBe(v(`--provider-${id}`));
    expect(CHART_SERIES).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--chart-${n})`));
    for (const theme of THEMES) {
      const t = of(theme);
      expect(themeColors(theme)).toEqual({
        terminalBg: t('--surface-terminal'), windowBg: t('--surface-chrome'),
        // Campbell and the glyphs of 1.1.4 in dark, the text of the app in light.
        terminalText: theme === 'dark' ? '#cccccc' : t('--text-primary'),
        caption: { symbol: theme === 'dark' ? '#8a8a8a' : t('--text-secondary'), shade: theme === 'dark' ? [255, 255, 255] : [0, 0, 0] },
        find: { match: t('--find-match'), current: t('--find-current'), currentText: t('--text-on-find') },
      });
    }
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
  it('has faces of agents that look like no state', () => {
    for (const face of FACE_COLORS) {
      const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
      for (const state of Object.values(STATUS_COLORS)) {
        expect(Math.hypot(...rgb(face).map((part, i) => part - rgb(state)[i])), `${face} ${state}`).toBeGreaterThan(35);
      }
    }
  });
  describe.each(THEMES)('contrast in %s', (theme) => {
    const t = of(theme);
    const GROUNDS = ['chrome', 'page', 'sidebar', 'card', 'field', 'popover', 'code', 'desk', 'terminal'].map((name) => `--surface-${name}`);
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
      for (const ink of inks) reads(ink, '--accent-soft', 4.5, '--surface-card');
    });
    it('of focus, marks and chart series', () => {
      for (const ground of GROUNDS) for (const mark of ['--focus-line', '--accent', '--primary']) reads(mark, ground, 3);
      for (let n = 1; n <= 8; n++) for (const ground of ['--surface-page', '--surface-card']) reads(`--chart-${n}`, ground, 3);
      reads('--text-secondary', '--surface-track', 3);
    });
    // Drawn, never written: a text takes --status-*.
    it('of the levels on the ground, the sheet and a card', () => {
      for (const level of ['ok', 'warning', 'danger']) for (const ground of ['--surface-chrome', '--surface-page', '--surface-sidebar', '--surface-card']) reads(`--level-${level}`, ground, 3);
    });
    it('between chart series that lie side by side, for colour blind people too', () => {
      for (let n = 1; n < 8; n++) {
        const [a, b] = [t(`--chart-${n}`), t(`--chart-${n + 1}`)];
        expect(colourDistance(a, b), `${n}`).toBeGreaterThanOrEqual(15);
        for (const eye of ['protan', 'deutan', 'tritan']) expect(colourDistance(a, b, eye), `${n} ${eye}`).toBeGreaterThanOrEqual(7.5);
      }
    });
  });
  it('keeps grey terminal text readable on the ground of a cell', () => {
    expect(contrastRatio(sshThemeById(DEFAULT_SSH_THEME).colors.brightBlack, v('--surface-terminal'))).toBeGreaterThanOrEqual(3);
  });
  it('has a darker ground for terminals than the sheet they lie on, white in light', () => {
    expect(THEMES.map((theme) => of(theme)('--surface-terminal'))).toEqual(['#121212', '#ffffff']);
  });
  describe.each(THEMES)('the colour of a cell in %s', (theme) => {
    const t = of(theme);
    const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    const mix = (a: string, b: string, share: string) => `#${rgb(a).map((x, i) => Math.round(x * parseFloat(share) / 100 + rgb(b)[i] * (1 - parseFloat(share) / 100)).toString(16).padStart(2, '0')).join('')}`;
    const colours = [...new Set([...CELL_COLORS, ...PICKER_COLORS])];
    it('leaves every word of the head readable, at rest and in use', () => {
      for (const colour of colours) for (const share of ['--cell-tint', '--cell-tint-focus']) {
        const head = mix(colour, t('--surface-terminal'), t(share));
        for (const ink of ['--text-primary', '--text-secondary', '--status-waiting', '--status-danger', '--status-warning']) expect(contrastRatio(t(ink), head), `${ink} on ${colour} ${share}`).toBeGreaterThanOrEqual(4.5);
      }
    });
    it('shows the frame of the cell in use on the sheet, also of a pale one', () => {
      for (const colour of colours) expect(contrastRatio(mix(colour, t('--text-primary'), t('--ink-share')), t('--surface-page')), colour).toBeGreaterThanOrEqual(3);
    });
  });
});
