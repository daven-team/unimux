// Rules of the style sheets for low and narrow windows. jsdom has no layout, so these read the sheets.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const sheet = (path: string) => readFileSync(`src/renderer/src/${path}`, 'utf8');
/** The declarations of the first rule of `selector`. */
const rule = (css: string, selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split('}')[0];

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

it('one waiting message has no empty strip under it: only a reason takes the room of a second line', () => {
  const css = sheet('agent/composer.css');
  expect(rule(css, '.chat-queue')).toContain('min-height: 61px');
  expect(css.match(/^.*min-height: 92px.*$/gm)).toEqual(['.chat-queue:has(.chat-queue__wait:not(:empty)) { min-height: 92px; }']);
});

it('a request in a low window has smaller gaps, so that its buttons stay in the card', () => {
  const css = sheet('agent/cards/requests.css');
  const low = css.slice(css.indexOf('@media (max-height: 600px) {\n')).split('\n}')[0];
  expect(low).toMatch(/\.chat-pending \{ padding-block: var\(--space-2\); \}/);
  expect(low).toMatch(/\.chat-request \{ gap: var\(--space-2\); padding: var\(--space-3\) var\(--space-4\); \}/);
  // As strong as the rules it changes, so it comes after them.
  expect(css.indexOf(low)).toBeGreaterThan(Math.max(css.indexOf('\n.chat-pending {'), css.indexOf('\n.chat-request {')));
});

it('the toasts stand above the composer of a chat, but never leave a low window', () => {
  expect(sheet('ui/Toast.css')).toContain('bottom: calc(max(var(--statusbar, 0px), min(var(--toast-lift, 0px), 50vh)) + var(--space-4))');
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
