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
  // The names share one row with it: they give way first, down to their icon, and only the branch the user is on keeps its name.
  expect(rule(css, '.git-chips')).toContain('display: contents;');
  const names = rule(css, '.git-commit-subject .git-ref');
  for (const part of ['flex: 0 9999 auto;', 'min-width: calc(var(--icon-sm)']) expect(names).toContain(part);
  const current = rule(css, '.git-commit-subject .git-ref.is-current');
  for (const part of ['flex: none;', 'max-width: 60%;']) expect(current).toContain(part);
});

it('a low chat takes height from the requests, then from the queue, and never from the buttons of the composer', () => {
  const composer = sheet('agent/composer.css');
  const shrink = (declarations: string) => Number(/flex: \d+ (\d+) auto/.exec(declarations)![1]);
  const dock = rule(composer, '.chat-dock');
  const box = rule(composer, '.chat-composer');
  expect(dock).toContain('min-height: 0');
  expect(box).toContain('min-height: var(--chat-field)');
  expect(shrink(dock)).toBe(1);
  expect(shrink(rule(sheet('agent/cards/requests.css'), '.chat-pending'))).toBeGreaterThanOrEqual(1000);
  expect(shrink(rule(sheet('agent/chatView.css'), '.chat-view__blank'))).toBeGreaterThanOrEqual(1000);
  expect(shrink(rule(composer, '.chat-queue'))).toBeGreaterThanOrEqual(1000 * shrink(box));
});

it('the greeting of a low chat does not scroll for the drawing of its face, which reaches over the box', () => {
  expect(media(sheet('agent/chatView.css'), 'max-height: 600px')).toMatch(/\.chat-welcome > \.agent-avatar \{[^}]*zoom: \.5; contain: layout; \}/);
});

it('what stands right after the title of a page takes the room that is left, and none of it waits for the words of the button', () => {
  const css = sheet('ui/PageHead.css');
  expect(rule(css, '.ui-page__start')).toContain('flex: 1 1 0;');
  // After the rule for every narrow page, which is as strong.
  expect(css.indexOf('.ui-page__title:has(+ .ui-page__start) { flex: 1 0 100%; }')).toBeGreaterThan(css.indexOf('.ui-page__title:first-child { flex: 1 1 min-content; }'));
});

it('the conversation has no box of its own, so its parts stand in the column of the chat', () => {
  const css = sheet('agent/chatView.css');
  expect(rule(css, '.chat-conversation')).toContain('display: contents');
  expect(css).toContain('.chat-view:has(.chat-view__blank)::after');
  expect(css).toContain(':is(.chat-view, .chat-conversation) > .chat-notice');
});

it('one waiting message has no empty strip under it, with a reason or without one', () => {
  const css = sheet('agent/composer.css');
  // The head, one row, the padding and the border.
  expect(rule(css, '.chat-queue')).toContain('min-height: 70px');
  expect(rule(css, '.chat-queue__head')).toContain('min-height: var(--control-h-sm)');
  expect(css.match(/^\.chat-queue(?=[ :.])[^{]*\{[^}]*min-height/gm)).toHaveLength(1);
});

it('a request in a low window has smaller gaps, so that its buttons stay in the card', () => {
  const css = sheet('agent/cards/requests.css');
  const low = css.slice(css.indexOf('@media (max-height: 600px) {\n')).split('\n}')[0];
  expect(low).toMatch(/\.chat-pending \{ max-height: 200px; padding-block: var\(--space-2\); \}/);
  expect(low).toMatch(/\.chat-request \{ gap: var\(--space-2\); padding: var\(--space-4\) var\(--space-5\); \}/);
  // The title, two lines and two rows of buttons: a full composer never takes the answers out of sight.
  expect(low).toMatch(/\.chat-pending \{ min-height: 162px; \}/);
  // As strong as the rules it changes, so it comes after them.
  expect(css.indexOf(low)).toBeGreaterThan(Math.max(css.indexOf('\n.chat-pending {'), css.indexOf('\n.chat-request {')));
});

/** What `query` holds at its `n`th place in the sheet. */
const media = (css: string, query: string, n = 0) => css.split(`\n@media (${query}) {\n`)[n + 1].split('\n}')[0];

it('in a low window the messages keep three lines, and the field leaves the height to the answers of a request', () => {
  const css = sheet('agent/composer.css');
  const low = media(css, 'max-height: 600px');
  expect(rule(sheet('agent/messageList.css'), '.chat-list')).toContain('min-height: 72px');
  expect(low).toMatch(/> \.chat-composer__hint \{[^}]*text-overflow: ellipsis; white-space: nowrap; \}/);
  // Only while a request waits, and as strong as the rule it changes, so after it.
  expect(low).toMatch(/\.chat-pending:not\(:empty\) ~ \.chat-dock \.chat-composer__field\.ui-textarea \{ max-height: [^}]*100vh/);
  expect([...low.matchAll(/max-height/g)]).toHaveLength(1);
  expect(css.indexOf(low)).toBeGreaterThan(css.indexOf('\n.chat-composer .chat-composer__field'));
});

it('the toasts stand above the composer of a chat, and where there is no room they begin under the title bar', () => {
  const css = sheet('ui/Toast.css');
  const host = rule(css, '.ui-toast-host');
  expect(host).toContain('top: calc(var(--titlebar, 0px) + var(--space-4))');
  // No cap: it would end in the middle of a request, over its answers.
  expect(host).toContain('bottom: calc(max(var(--toast-lift, 0px), var(--toast-foot, 0px)) + var(--space-4))');
  // An auto margin gives way when the toasts need more than the host has; `flex-end` would push them out of the window.
  expect(host).not.toContain('justify-content');
  expect(css).toContain('.ui-toast-host > :first-child { margin-top: auto; }');
  expect(css).toContain('.ui-toast-host > * { flex: none; }');
});

it('a row of a provider puts its words under its name before one of them is cut, and its button stays at the right', () => {
  const css = sheet('providers/providers.css');
  expect(rule(css, '.providers-head')).toContain('flex-wrap: wrap');
  const narrow = css.slice(css.indexOf('@container (max-width: 560px)')).split('\n}')[0];
  expect(rule(narrow, '  .provider-line')).toContain('grid-template-columns: minmax(0, 1fr) auto');
  expect(rule(narrow, '  .provider-line__value')).toContain('grid-row: 2');
  expect(rule(narrow, '  .provider-line__action')).toContain('grid-column: 2');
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

it('the head of the right panel has its buttons at the edge, and a long word after the name is cut', () => {
  const css = sheet('shell/rightPanel.css');
  // The place of the word takes all that the name leaves: with a limit of its own the X stood in the middle of the head.
  const extra = rule(css, '.right-panel__extra');
  expect(extra).toContain('flex: 1 0 auto;');
  expect(extra).not.toContain('max-width');
  expect(rule(css, '.right-panel__head')).toContain('container-type: inline-size;');
  expect(rule(css, '.right-panel__remark')).toContain('max-width: 40cqi;');
});

it('a waiting message shows its whole focus ring in the list that scrolls', () => {
  const css = sheet('agent/composer.css');
  expect(rule(css, '.chat-queue__list')).toContain('overflow-y: auto;');
  expect(rule(css, '.chat-queue__row.ui-button:focus-visible')).toContain('outline-offset: -1px; box-shadow: none;');
});

it('the bar at the bottom has one height, so the terminals over it are fitted once, and a window without it has no strip there', () => {
  const css = sheet('styles.css');
  expect(css).toContain('--statusbar: 22px;');
  expect(rule(css, '.app')).toContain('grid-template-rows: var(--titlebar) minmax(0, 1fr) auto;');
  expect(rule(sheet('components/statusBar.css'), '.statusbar')).toContain(' height: var(--statusbar);');
  expect(sheet('components/DetachedApp.tsx')).not.toContain('StatusBar');
});

it('the list, the work and the right panel are one sheet: a line where two parts meet, round corners only at its ends', () => {
  const work = sheet('styles.css');
  const line = 'border: 1px solid var(--border-subtle);';
  // The list draws the line it shares with the work, the panel the one it shares with it.
  expect(rule(work, '.app-body > .main')).toMatch(/margin-right: -1px; border: 1px solid var\(--border-subtle\); border-left-width: 0; border-radius: 0 var\(--radius-lg\) var\(--radius-lg\) 0;.*overflow: hidden;/);
  expect(rule(work, ".app-body[data-left='shut'] > .main")).toContain('border-left-width: 1px; border-top-left-radius: var(--radius-lg); border-bottom-left-radius: var(--radius-lg);');
  expect(rule(work, ".app-body[data-right='open'] > .main")).toContain('margin-right: 0; border-right-width: 0; border-top-right-radius: 0; border-bottom-right-radius: 0;');
  const list = /\.side-panel \{[^}]*\}/.exec(sheet('components/sidebar.css'))![0];
  expect(list).toContain(line);
  expect(list).toContain('border-radius: var(--radius-lg) 0 0 var(--radius-lg);');
  const panel = sheet('shell/rightPanel.css');
  expect(rule(panel, '.app-body .right-panel')).toContain('border-width: 1px; border-radius: 0 var(--radius-lg) var(--radius-lg) 0;');
  // Over the work it covers the lines of the work instead of drawing a second one beside them.
  expect(rule(panel, '.right-panel-place.is-over')).toContain('margin-right: -1px;');
  expect(rule(panel, '.app-body .right-panel-place.is-over > .right-panel')).toContain('margin-left: -1px;');
  expect(rule(panel, ".app-body[data-left='shut'] .right-panel-place.is-over > .right-panel")).toContain('border-radius: var(--radius-lg);');
  // What frames is the ground, and has no line of its own.
  for (const [file, selector] of [['components/sidebar.css', '.sidebar'], ['shell/toolStrip.css', '.tool-strip'], ['components/titleBar.css', '.workspace-tabs'], ['components/statusBar.css', '.statusbar']]) {
    const frame = new RegExp(`\\n\\${selector} \\{[^}]*\\}`).exec(sheet(file))![0];
    expect(frame, selector).not.toMatch(/border(-\w+)*:|--surface-(sidebar|page)/);
  }
});
