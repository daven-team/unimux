// What the colours mean (the look of 1.3.0): blue is a link, news, a drop target or work that runs. What is chosen, switched on or
// focused is neutral, so it reads the same in both themes.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, blend, contrastRatio, parseTokens, resolveToken } from '../scripts/tokens-lib.mjs';
import { FILE_TYPE_COLORS, OS_COLORS } from '../src/renderer/src/theme/brandColors';
import { ink } from '../src/renderer/src/theme/tokens';
import { PICKER_COLORS } from '../src/shared/state';

const files = globSync(['src/renderer/src/**/*.css', 'resources/update-splash/splash.css']).map((file) => file.replaceAll('\\', '/')).filter((file) => !file.includes('/theme/'));
const rules = files
  .flatMap((file) => [...readFileSync(file, 'utf8').replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ file: file.replace('src/renderer/src/', ''), selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] })));
const using = (value: RegExp, selector = /./) => rules.filter((r) => value.test(r.body) && selector.test(r.selector)).map((r) => `${r.file} ${r.selector}`);

describe('the meaning of the colours', () => {
  it('reads the stylesheets', () => {
    expect(rules.length).toBeGreaterThan(1000);
  });
  it('marks what is chosen, on, pressed or focused in neutral colours', () => {
    const state = /selected|chosen|checked|pressed|is-on\b|\.on\b|is-picked|\.current\b|\.focused\b|focus|\.sel\b/;
    expect(using(/var\(--accent/, state)).toEqual([]);
  });
  it('has neutral main buttons, switches and progress of a value', () => {
    expect(using(/background(-color)?: var\(--primary\)/, /ui-button--primary|ui-switch\.is-on|ui-checkbox__box\.is-checked|is-allow|\.actions \.primary/)).toHaveLength(5);
    expect(using(/--ui-tone: var\(--primary\)/)).toEqual(['ui/Meter.css .ui-meter', 'ui/Meter.css .ui-meter--neutral', 'ui/Ring.css .ui-ring--neutral']);
  });
  it('writes in the colour for a coloured ground only on the marks of a state', () => {
    expect(using(/--text-on-accent/)).toEqual(['components/statusStyles.css .smark .smark__ink', expect.stringMatching(/^components\/waitingPanel\.css /)]);
  });
  it('asks for the theme in the tokens alone, and draws the controls of the browser in it', () => {
    expect(files.filter((file) => /prefers-color-scheme/.test(readFileSync(file, 'utf8')))).toEqual([]);
    expect(using(/color-scheme: light dark/)).toEqual(expect.arrayContaining(['styles.css :root', 'resources/update-splash/splash.css :root']));
    expect(using(/color-scheme: dark/)).toEqual([]);
  });
});

describe('a colour of a brand or a user as ink', () => {
  it('keeps its own colour on dark and takes some of the text on light', () => {
    expect(ink('#e6cf4f')).toBe('color-mix(in srgb, #e6cf4f var(--ink-share), var(--text-primary))');
    const css = readFileSync(TOKENS_CSS, 'utf8');
    for (const theme of ['dark', 'light']) {
      const tokens = parseTokens(css, theme);
      const t = (name: string): string => resolveToken(tokens, name);
      const share = parseFloat(t('--ink-share')) / 100;
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(t('--text-primary').slice(i, i + 2), 16));
      const drawn = (colour: string): string => blend(`rgba(${r}, ${g}, ${b}, ${1 - share})`, colour);
      if (theme === 'dark') expect(drawn('#e6cf4f')).toBe('#e6cf4f');
      // The light theme is what the share is for; the brand colours were picked on dark.
      else for (const colour of [...Object.values(FILE_TYPE_COLORS), ...Object.values(OS_COLORS), ...PICKER_COLORS].filter((c) => c.startsWith('#'))) {
        for (const ground of ['--surface-page', '--surface-sidebar', '--surface-chrome']) expect(contrastRatio(drawn(colour), t(ground)), `${colour} on ${ground}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
