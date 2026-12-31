// What the colours mean (the look of 1.3.0): blue is a link, news, a drop target or work that runs. What is chosen, switched on or
// focused is neutral, so it reads the same in both themes.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, blend, contrastRatio, parseTokens, resolveToken } from '../scripts/tokens-lib.mjs';
import { DB_KIND_COLORS, FILE_TYPE_COLORS, OS_COLORS } from '../src/renderer/src/theme/brandColors';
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
  it('writes no text in the colour of a level', () => {
    expect(rules.filter((r) => /(^|[;{\s])color:[^;]*var\(--level-/.test(r.body)).map((r) => `${r.file} ${r.selector}`)).toEqual([]);
  });
  it('writes in the colour for a coloured ground only on the marks of a state', () => {
    expect(using(/--text-on-accent/)).toEqual(['ui/Chip.css .ui-badge--solid', 'components/statusStyles.css .smark .smark__ink']);
  });
  it('asks for the theme in the tokens alone, and draws the controls of the browser in it', () => {
    expect(files.filter((file) => /prefers-color-scheme/.test(readFileSync(file, 'utf8')))).toEqual([]);
    expect(using(/color-scheme: light dark/)).toEqual(expect.arrayContaining(['styles.css :root', 'resources/update-splash/splash.css :root']));
    expect(using(/color-scheme: dark/)).toEqual([]);
  });
});

describe('what must not disappear in one of the themes', () => {
  const rule = (file: string, selector: string) => rules.find((r) => r.file === file && r.selector === selector)?.body ?? '';
  it('makes the quiet words and the focus line of a row stronger on every fill it gets', () => {
    const row = /row|item|entry|hit|snippet|option|match|commit|transfer|step|\bli\b/;
    const fill = /background(-color)?:[^;]*var\(--surface-(hover|active|selected)\)/;
    const isMade = (body: string) => body.includes('--text-muted: var(--text-secondary)') && body.includes('--focus-line: var(--text-secondary)');
    const filled = rules.filter((r) => fill.test(r.body) && row.test(r.selector) && !r.file.startsWith('ui/gallery'));
    expect(filled.length).toBeGreaterThan(15);
    // Their words are never muted, or the row under them has it already.
    expect(filled.filter((r) => !isMade(r.body)).map((r) => `${r.file} ${r.selector}`).sort()).toEqual([
      'agent/messageList.css .chat-list__row.is-revealed::before',
      'catalog/facePicker.css .face-picker .face-picker__option.is-chosen',
      'components/sftp/sftp.css .sftp-list:focus .sftp-row.on',
      'ui/PictureChoice.css .ui-picture-choice__option.is-chosen, .ui-picture-choice__option.is-chosen:hover:not(:disabled)',
      'ui/PictureChoice.css .ui-picture-choice__option:hover:not(:disabled), .ui-picture-choice__option.is-hover',
      'ui/SegmentedControl.css .ui-segmented__option:active:not(:disabled), .ui-segmented__option.is-active',
      'ui/SegmentedControl.css .ui-segmented__option:hover:not(:disabled), .ui-segmented__option.is-hover',
      'ui/WorkHead.css .ui-work-head__step.is-link:hover, .ui-work-head__step.is-link.is-hover',
    ]);
  });
  it('makes them stronger in the message the user jumped to, whose fill has no words of its own', () => {
    expect(rule('agent/messageList.css', '.chat-list__row.is-revealed')).toContain('--text-muted: var(--text-secondary); --focus-line: var(--text-secondary)');
  });
  it('gives every card a line: in light the page has the same white', () => {
    const cards = rules.filter((r) => /background(-color)?: var\(--surface-card\)/.test(r.body) && /border-radius/.test(r.body) && !/border(-color)?: (?!0|transparent)/.test(r.body));
    // A cell has its line in a frame over it (.cell-frame), and the mark on its picture is no card.
    expect(cards.map((r) => `${r.file} ${r.selector}`)).toEqual(['components/terminalCell.css .cell', 'components/terminalCell.css .terminal-cell .cell-avatar-button .cell-mark']);
    expect(rules.filter((r) => /\.ui-card\b/.test(r.selector) && /border|background/.test(r.body) && r.file !== 'ui/Card.css').map((r) => r.selector)).toEqual([]);
    expect(rule('ui/Card.css', '.ui-card')).toContain('border: 1px solid var(--border-subtle)');
  });
  it('tells the side of the files that the keys act on by a line, not only by the grey of what is chosen', () => {
    expect(rule('components/sftp/sftp.css', ':where(.sftp-panes:not(.single)) .sftp-list:focus')).toContain('outline: 1px solid var(--focus-line)');
    expect(rule('components/sftp/sftp.css', '.sftp-list:focus .sftp-row.on')).toContain('var(--surface-selected)');
  });
  it('has no fill for the host that is open, only for the one that is picked', () => {
    expect(rules.filter((r) => r.selector.includes('aria-current') && /ssh-tree|ui-tree-row/.test(r.selector) && /background/.test(r.body))).toEqual([]);
    expect(rule('ui/TreeRow.css', ".ui-tree-row[aria-current='true'] .ui-tree-row__name")).toContain('font-weight');
  });
  it('shows where a picture is transparent, and a number over a picture', () => {
    expect(rule('components/fileViews.css', '.image-stage')).toMatch(/--surface-page\).*--surface-track\)/);
    expect(rule('agent/cards/mediaCard.css', '.chat-media__more')).toContain('background: var(--veil); color: var(--text-on-veil)');
  });
  it('puts the windows of the desktop on a ground of their own, with a strong edge', () => {
    expect(rule('desk/surface.css', 'svg#shape path')).toContain('fill: var(--surface-desk); stroke: var(--border-strong)');
    expect(using(/--surface-chrome/).filter((name) => name.startsWith('desk/'))).toEqual([]);
    // styles.css paints `:root` too, which is stronger than `html`: the small chat would lie on the shape as a rectangle of its own.
    expect(using(/background: var\(--surface-chrome\)/, /:root$/)).toEqual(['resources/update-splash/splash.css :root', 'styles.css :root']);
    expect(rule('desk/chat.css', 'html:root, html:root body, html:root #root')).toContain('background: transparent');
    const css = readFileSync(TOKENS_CSS, 'utf8');
    expect(['dark', 'light'].map((theme) => resolveToken(parseTokens(css, theme), '--surface-desk'))).toEqual(['#121212', '#ffffff']);
  });
});

describe('a colour of a brand or a user as ink', () => {
  it('draws the icons of the databases in it, but for the white lines in the elephant', () => {
    const source = readFileSync('src/renderer/src/components/db/DbKindIcon.tsx', 'utf8');
    expect(source.match(/(?:fill|stroke)=\{DB_KIND_COLORS[^}]*\}/g)).toEqual(["fill={DB_KIND_COLORS['postgres-lines']}"]);
  });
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
      else for (const colour of [...Object.values(FILE_TYPE_COLORS), ...Object.values(OS_COLORS), ...PICKER_COLORS, ...Object.entries(DB_KIND_COLORS).filter(([kind]) => kind !== 'postgres-lines').map(([, colour]) => colour)].filter((c) => c.startsWith('#'))) {
        for (const ground of ['--surface-page', '--surface-sidebar', '--surface-chrome']) {
          expect(contrastRatio(drawn(colour), t(ground)), `${colour} on ${ground}`).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(drawn(colour), blend(t('--surface-selected'), t(ground))), `${colour} on a chosen row on ${ground}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });
});
