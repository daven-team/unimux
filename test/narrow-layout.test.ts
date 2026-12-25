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
  expect(shrink(rule(sheet('agent/chatView.css'), '.chat-view__blank'))).toBeGreaterThanOrEqual(1000);
  expect(shrink(rule(composer, '.chat-queue'))).toBeGreaterThanOrEqual(1000 * shrink(box));
});

it('the conversation has no box of its own, so its parts stand in the column of the chat', () => {
  const css = sheet('agent/chatView.css');
  expect(rule(css, '.chat-conversation')).toContain('display: contents');
  expect(css).toContain('.chat-view:has(.chat-view__blank)::after');
  expect(css).toContain(':is(.chat-view, .chat-conversation) > .chat-notice');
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

/** What `query` holds at its `n`th place in the sheet. */
const media = (css: string, query: string, n = 0) => css.split(`\n@media (${query}) {\n`)[n + 1].split('\n}')[0];

it('while a request waits in a low window, the queue, the hint and the field leave the height to its answers', () => {
  const css = sheet('agent/composer.css');
  const low = media(css, 'max-height: 600px');
  expect(low).toMatch(/> \.chat-composer__hint \{[^}]*text-overflow: ellipsis; white-space: nowrap; \}/);
  // One message, unless the user edits one or has to decide about its pictures.
  expect(low).toContain('> .chat-queue:not(:has(.chat-queue__edit, .chat-queue__held)) { max-height: 63px; }');
  expect(low).toMatch(/~ \.chat-composer \.chat-composer__field\.ui-textarea \{ max-height: [^}]*100vh/);
  const narrow = media(css, 'max-height: 600px', 1);
  expect(narrow).toContain('@container chat-view (max-width: 440px)');
  // The hint takes the place of the title instead of the height of the card.
  expect(narrow).toContain('.chat-queue:has(+ .chat-composer__hint) > .chat-queue__head { display: none; }');
  // Only while a request waits, and as strong as the rules they change, so after them.
  expect([...low.matchAll(/max-height/g)].length).toBe([...low.matchAll(/\.chat-pending:not\(:empty\) ~[^}]*max-height/g)].length);
  expect(css.indexOf(low)).toBeGreaterThan(css.indexOf('\n.chat-queue__edit {'));
});

it('the toasts stand above the composer of a chat, and where there is no room they begin under the title bar', () => {
  const css = sheet('ui/Toast.css');
  const host = rule(css, '.ui-toast-host');
  expect(host).toContain('top: calc(var(--titlebar, 0px) + var(--space-4))');
  // No cap: it would end in the middle of a request, over its answers.
  expect(host).toContain('bottom: calc(max(var(--statusbar, 0px), var(--toast-lift, 0px)) + var(--space-4))');
  // An auto margin gives way when the toasts need more than the host has; `flex-end` would push them out of the window.
  expect(host).not.toContain('justify-content');
  expect(css).toContain('.ui-toast-host > :first-child { margin-top: auto; }');
  expect(css).toContain('.ui-toast-host > * { flex: none; }');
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
