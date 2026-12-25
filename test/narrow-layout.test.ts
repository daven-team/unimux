// Rules of the style sheets for low and narrow windows. jsdom has no layout, so these read the sheets.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const sheet = (path: string) => readFileSync(`src/renderer/src/${path}`, 'utf8');
/** The declarations of the first rule of `selector`. */
const rule = (css: string, selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split('}')[0];

it('the names on a commit leave its subject the room it needs, up to a share of the row, and take the rest', () => {
  const css = sheet('components/gitPanel.css');
  // The automatic minimum is the lesser of `width` and the text, and it is 0 as soon as the box can scroll (`hidden`).
  const subject = rule(css, '.git-subject-text');
  for (const part of ['flex: 1 0 0;', 'width: 43%;', 'min-width: auto;', 'overflow: clip;']) expect(subject).toContain(part);
  const names = rule(css, '.git-chips');
  expect(names).toContain('flex: 0 1 auto;');
  expect(names).toContain('min-width: 0;');
  expect(names).not.toContain('max-width');
});

it('a low chat takes height from the requests, then from the queue, and never from the buttons of the composer', () => {
  const composer = sheet('agent/composer.css');
  const shrink = (declarations: string) => Number(/flex: \d+ (\d+) auto/.exec(declarations)![1]);
  const dock = rule(composer, '.chat-dock');
  const box = rule(composer, '.chat-composer');
  expect(dock).toContain('min-height: 0');
  expect(box).toContain('min-height: 0');
  expect(shrink(dock)).toBe(1);
  expect(shrink(rule(sheet('agent/cards/requests.css'), '.chat-pending'))).toBeGreaterThanOrEqual(1000);
  expect(shrink(rule(sheet('agent/agentMode.css'), '.chat-view__blank'))).toBeGreaterThanOrEqual(1000);
  expect(shrink(rule(composer, '.chat-queue'))).toBeGreaterThanOrEqual(1000 * shrink(box));
});

it('the finished entries of the board fit a section that is narrower than their column', () => {
  expect(sheet('agent/threadsBoard.css')).toContain('minmax(min(260px, 100%), 1fr)');
});

it('the button and the search field above the providers go to two lines before one of them is cut', () => {
  const css = sheet('providers/providers.css');
  expect(rule(css, '.providers-actions.providers-tools')).not.toContain('nowrap');
  expect(rule(css, '.providers-actions.providers-tools')).toContain('min-width: min-content');
});

it('a choice in Settings keeps one row while the text beside it can wrap', () => {
  const css = sheet('settings/settings.css');
  const wide = css.slice(css.indexOf('@container (min-width: 431px)')).split('\n}')[0];
  expect(wide).toMatch(/\.setting-control:has\(> \.ui-segmented--wrap\) \{ flex-shrink: 0; max-width: 60%; \}/);
});

it('the first-run screen leaves room for a notice under its card in a low window', () => {
  const css = sheet('components/languageSetup.css');
  expect(css.slice(css.indexOf('@media (max-height: 640px)')).split('\n}')[0]).toMatch(/:root:has\(\.ui-toast--sticky\) \.language-setup \{ padding-block: [^;]+ 120px; \}/);
});
