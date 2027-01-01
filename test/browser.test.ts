// @vitest-environment jsdom
// The browser beside a chat, against a browser that only answers: its tab, the address, who has the page, the big view over the chat,
// the empty panel and Settings. What an agent may do there is decided and tested in Rust (unimux-app src/browser, unimux-browser).
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { browserAllowed, type BrowserKeys, type BrowserTab, type BrowserView } from '../src/shared/browser';
import { pageShortcuts, pressOf } from '../src/shared/browserKeys';
import { browserMessages } from '../src/shared/browserMessages';
import { messages } from '../src/shared/messages';
import { displayCombo, eventToCombo, resolveShortcuts, SHORTCUT_DEFS } from '../src/shared/shortcuts';
import { defaultState, normalizeState } from '../src/shared/state';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let store: any; let features: any; let frame: any; let registry: any; let browsers: any; let RightPanel: any; let ContextMenuHost: any; let ConfirmHost: any; let foot: any;
let mounted: Mounted | null = null;
const heard: Record<string, (...args: any[]) => void> = {};
const said: [string, ...unknown[]][] = [];
let answer: BrowserView;
/** What the app asked the browser for, but for where the page lies and which keys it has. */
const asked = () => said.filter(([name]) => name !== 'place' && name !== 'shortcuts');
const places = () => said.filter(([name]) => name === 'place').map(([, place]) => place as any);

const tabOf = (id: number, more: Partial<BrowserTab> = {}): BrowserTab => ({ id, url: `https://site${id}.pl/`, title: `Site ${id}`, isLoading: false, isSecure: true, ...more });
const viewOf = (more: Partial<BrowserView> = {}): BrowserView => ({ threadId: 't1', tabs: [tabOf(1)], current: 1, holder: 'nobody', canGoBack: false, canGoForward: false, isStopped: false, ...more });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const run = (change: () => unknown) => act(async () => { await change(); });
const click = (id: string) => run(() => get(id)!.click());
const tell = (more: Partial<BrowserView> = {}) => run(() => heard['browser:changed'](viewOf(more)));
const settle = (ms = 0) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const turn = async (agentBrowser: boolean | undefined) => {
  (window as any).mc.features = async () => (agentBrowser === undefined ? {} : { agentBrowser });
  await features.loadFeatures();
};

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const browser = new Proxy({}, {
    get: (_, name: string) => async (...args: unknown[]) => {
      said.push([name, ...args]);
      if (name === 'view') return null;
      if (name === 'open') return answer;
      return name === 'steps' ? [{ kind: 'opened', site: 'a.pl', at: 1, url: 'https://a.pl/x' }, { kind: 'pressed', site: 'a.pl', element: 'Kup', at: 2, failure: 'The user refused.' }] : null;
    },
  });
  const answers: Record<string, unknown> = {
    platform: 'win32', isDetached: false, browser, openExternal: (url: string) => void said.push(['external', url]),
    on: (channel: string, cb: (...args: any[]) => void) => { heard[channel] = cb; return () => undefined; }, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined), set: (t, key, value) => { t[key as string] = value; return true; } }));
  store = await load('store');
  features = await load('features');
  frame = await load('shell/rightPanelStore');
  registry = await load('shell/rightRegistry');
  browsers = await load('browser/browserStore');
  foot = await load('shell/chatFoot');
  ({ RightPanel } = await load('shell/RightPanel'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
  ({ ConfirmHost } = await load('ui/ConfirmDialog'));
  await load('browser/BrowserPanel');
}, 60000);

function Feed() { browsers.useBrowserFeed(); return null; }
beforeEach(async () => {
  const state = defaultState();
  store.useStore.setState((old: any) => ({ s: { ...old.s, ...state, activeProjectId: 'p', projects: [{ id: 'p', name: 'p', path: 'C:/p', color: '#888', tabs: [], activeTabId: null, archive: [] }], settings: { ...state.settings, language: 'pl', appMode: 'agent', agentBrowser: true } } }));
  store.setUi({ railView: null, pageRight: null });
  browsers.useBrowsers.setState({ views: {}, flashes: {} });
  frame.useRightPanel.setState({ tab: null, lastTab: null, hidden: null, isStart: false, grown: null, details: {}, isChatOpen: true, chatId: 't1', available: 1400, last: 'left' });
  said.length = 0;
  await turn(true);
});
afterEach(async () => {
  // The turn of the agent is over, or its panel would not come up by itself in the next test.
  browsers.noteBrowser(viewOf({ tabs: [] }));
  await mounted?.unmount(); mounted = null; await settle(20);
});

const show = async (view?: Partial<BrowserView>, tab: string | null = 'browser') => {
  mounted = await mount(createElement('div', { className: 'app' }, createElement(Feed), createElement(RightPanel), createElement(ContextMenuHost), createElement(ConfirmHost)));
  if (tab) await run(() => frame.openRight(tab));
  if (view) await tell(view);
  await settle();
};
const address = () => get('browser-address') as HTMLInputElement;
const words = () => get('browser-bar')!.textContent!;
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => el.textContent!.includes(label))!;

it('agents have it only when the user switched it on, and only that is stored', () => {
  const read = (agentBrowser: unknown) => normalizeState({ ...defaultState(), settings: { ...defaultState().settings, agentBrowser } })!.settings;
  expect(read(true).agentBrowser).toBe(true);
  for (const off of [false, undefined, 'yes', 1]) expect(JSON.stringify(read(off))).not.toContain('agentBrowser');
  expect([undefined, true, false].map((agentBrowser) => browserAllowed({ agentBrowser }))).toEqual([false, true, false]);
});

it('every text of it is in the messages of the app', () => {
  expect(Object.keys(browserMessages).filter((key) => !Object.hasOwn(messages, key))).toEqual([]);
});

it('a chat has the tab only with the switch, which a release has on', async () => {
  const tabs = () => frame.frameNow().view.tabs;
  await turn(undefined);
  expect(tabs()).toContain('browser');
  await turn(false);
  expect(tabs()).toContain('agent');
  expect(tabs()).not.toContain('browser');
  await turn(true);
  expect(tabs()).toContain('browser');
  frame.setChatOpen(false);
  expect(tabs()).not.toContain('browser');
});

it('an empty one has one field, and searches or opens what is written there', async () => {
  await show();
  expect(get('browser-empty')!.textContent).toContain('Możesz też poprosić agenta');
  expect(await axeViolations(get('right-panel')!)).toEqual([]);
  answer = viewOf();
  await run(() => address().focus());
  await typeInto(address(), 'pogoda w górach');
  expect(asked().map(([name]) => name)).not.toContain('open');
  await press(address(), 'Enter');
  expect(asked().at(-1)).toEqual(['open', 't1', 'https://duckduckgo.com/?q=pogoda%20w%20g%C3%B3rach', false]);
  await settle();
  expect([get('browser-page') !== null, address().value]).toEqual([true, 'site1.pl']);
  expect(await axeViolations(get('right-panel')!)).toEqual([]);
});

it('says at the field why nothing opens, and takes back what was written with Escape', async () => {
  await show({});
  await run(() => address().focus());
  expect(address().value).toBe('https://site1.pl/');
  await typeInto(address(), 'file:///C:/a.txt');
  await press(address(), 'Enter');
  expect([address().getAttribute('aria-invalid'), document.querySelector('[role="alert"].browser-address__problem')!.textContent]).toEqual(['true', 'Tutaj otwierają się tylko strony internetowe.']);
  expect(asked().map(([name]) => name)).not.toContain('open');
  // The page goes on under the hands of the user, and does not take the words away.
  await tell({ tabs: [tabOf(1, { url: 'https://other.pl/' })] });
  expect(address().value).toBe('file:///C:/a.txt');
  await press(address(), 'Escape');
  expect([address().value, address().getAttribute('aria-invalid')]).toEqual(['https://other.pl/', null]);
  expect(get('right-panel')).not.toBeNull();
});

it('while the agent has the page nothing of the user reaches it, and a click there points at the way to take it', async () => {
  await show({ holder: 'agent', canGoBack: true, step: { kind: 'pressed', site: 'site1.pl', element: 'Kup' } });
  expect(words()).toContain('steruje przeglądarką');
  expect(words()).toContain('Naciśnięto „Kup” na stronie site1.pl');
  for (const id of ['browser-back', 'browser-reload', 'browser-add']) expect((get(id) as HTMLButtonElement).disabled, id).toBe(true);
  expect([address().readOnly, get('browser-page')!.tabIndex]).toEqual([true, -1]);
  await run(() => get('browser-page')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })));
  expect(get('browser-take')!.closest('.is-flash')).not.toBeNull();
  expect(asked().map(([name]) => name)).not.toContain('take');
  await click('browser-take');
  expect(asked().at(-1)).toEqual(['take', 't1']);
  await tell({ holder: 'user' });
  expect(words()).toContain('Masz przeglądarkę. Agent czeka.');
  await click('browser-give-back');
  expect(asked().at(-1)).toEqual(['giveBack', 't1']);
  await click('browser-stop');
  expect(asked().at(-1)).toEqual(['stop', 't1']);
  await tell({ isStopped: true });
  expect(words()).toBe('Zatrzymano. Napisz do agenta, aby pozwolić mu działać dalej.');
  await tell({});
  expect(words()).toBe('');
});

it('says while the page is the user\'s that it has a text of the agent, and that something was not sent', async () => {
  await show({ typed: 'there' });
  expect(words()).toBe('Na stronie jest tekst wpisany przez agenta.');
  await tell({ holder: 'user', typed: 'refused' });
  expect(words()).toContain('Masz przeglądarkę. Agent czeka. Strona chciała coś wysłać bez Twojego kliknięcia. Nie wysłano.');
  await tell({ isStopped: true, typed: 'there' });
  expect(words()).toBe('Zatrzymano. Napisz do agenta, aby pozwolić mu działać dalej. Na stronie jest tekst wpisany przez agenta.');
  expect(await axeViolations(get('right-panel')!)).toEqual([]);
});

it('tells at once what the agent asks the user for, with the site of the page and not one it names', async () => {
  await show({ holder: 'asked', asked: 'signIn', step: { kind: 'handedOver', site: 'other.pl' } });
  expect(get('browser-bar')!.querySelector('[role="alert"]')!.textContent).toMatch(/prosi: zaloguj się na site1\.pl$/);
  expect(await axeViolations(get('right-panel')!)).toEqual([]);
});

it('a shortcut pressed in the page works as one pressed in the window, and the page keeps the keys that write', async () => {
  await show({});
  const [, keys] = said.find(([name]) => name === 'shortcuts')! as [string, BrowserKeys[]];
  const palette = { key: 0x4b, ctrl: true, alt: false, shift: false };
  expect(keys).toContainEqual(palette);
  expect(keys).toContainEqual({ key: 0x09, ctrl: true, alt: false, shift: false });
  // Copying, pasting and what only works in a tree or an editor stays with the page.
  for (const letter of 'CVXAZS') expect(keys).not.toContainEqual({ key: letter.charCodeAt(0), ctrl: true, alt: false, shift: false });
  expect(keys.every(({ key, ctrl, alt }) => ctrl || alt || (key >= 0x70 && key <= 0x87))).toBe(true);
  const heardKeys: string[] = [];
  const onKey = (e: KeyboardEvent) => { heardKeys.push(`${e.type} ${displayCombo(eventToCombo(e) ?? { key: e.code, ctrl: false, alt: false, shift: false, meta: false }, 'win32')}`); };
  for (const type of ['keydown', 'keyup'] as const) window.addEventListener(type, onKey, true);
  await run(() => heard['browser:shortcut']('other', palette));
  expect(heardKeys).toEqual([]);
  await run(() => heard['browser:shortcut']('t1', palette));
  for (const type of ['keydown', 'keyup'] as const) window.removeEventListener(type, onKey, true);
  expect(heardKeys).toEqual(['keydown Ctrl+K', 'keyup K', 'keyup ControlLeft', 'keyup AltLeft', 'keyup ShiftLeft']);
  // Every global shortcut has a number, and comes back as the same press.
  const { combos } = resolveShortcuts({ 'grid.new': 'F8', 'agent.add': 'Ctrl+Alt+Delete', 'folder.new': 'Ctrl+]' }, 'win32');
  const all = pageShortcuts({ combos }, { agentMode: true, voice: true });
  const back = all.map((one) => displayCombo(eventToCombo(pressOf(one) as KeyboardEvent)!, 'win32'));
  const wanted = SHORTCUT_DEFS.filter((def) => def.scope === 'global' && combos[def.id]).map((def) => displayCombo(combos[def.id]!, 'win32'));
  expect(back).toEqual(wanted);
  expect(back).toContain('F8');
});

it('the keyboard goes into the page, and out of it on the side it went to', async () => {
  await show({});
  await run(() => get('browser-page')!.focus());
  expect(asked().at(-1)).toEqual(['focus', 't1']);
  await run(() => heard['browser:focusOut']('t1', true));
  expect(document.activeElement!.closest('.browser-row')).not.toBeNull();
  await run(() => get('browser-page')!.focus());
  await run(() => heard['browser:focusOut']('t1', false));
  expect(document.activeElement).not.toBe(get('browser-page'));
  await press(get('browser-reload')!, 'l', { ctrlKey: true });
  expect(document.activeElement).toBe(address());
  await press(get('browser-reload')!, 'F5');
  expect(asked().at(-1)).toEqual(['go', 't1', 'reload']);
});

it('tells where the page lies, and that it lies nowhere once its tab is closed', async () => {
  const box = { x: 900, y: 100, width: 400, height: 500, left: 900, top: 100, right: 1300, bottom: 600 };
  const real = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) { return (this as HTMLElement).dataset?.testid === 'browser-page' ? box as DOMRect : real.call(this); };
  try {
    await show({});
    await settle(60);
    expect(places().at(-1)).toMatchObject({ threadId: 't1', rect: { x: 900, y: 100, width: 400, height: 500 }, scale: 1 });
    await run(() => frame.closeRight());
    expect(places().at(-1)).toMatchObject({ threadId: 't1', rect: null });
  } finally {
    Element.prototype.getBoundingClientRect = real;
  }
});

it('a page that failed says so and gives a way on, and has no place', async () => {
  await show({ tabs: [tabOf(1, { hasFailed: 'offline' })] });
  expect([get('browser-failed')!.textContent, get('browser-page')]).toEqual(['Nie ma połączenia z tą stronąsite1.plSpróbuj ponownie', null]);
  await run(() => get('browser-failed')!.querySelector('button')!.click());
  expect(asked().at(-1)).toEqual(['go', 't1', 'reload']);
  await tell({ tabs: [tabOf(1, { hasFailed: 'tookTooMuch' })] });
  expect(get('browser-failed')!.textContent).toBe('Strona zajęła za dużo pamięci i została zamkniętasite1.plSpróbuj ponownie');
  await tell({ tabs: [tabOf(1, { hasFailed: 'new' as 'crashed' })] });
  expect(get('browser-failed')!.textContent).toBe('Strona przestała działaćsite1.plSpróbuj ponownie');
  await tell({ tabs: [tabOf(1, { hasFailed: 'blocked' })] });
  expect(get('browser-failed')!.querySelector('button')).toBeNull();
});

it('with the setting off the panel is the user\'s, and says where agents get it', async () => {
  await run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentBrowser: undefined } })));
  await show();
  expect(get('browser-empty')!.textContent).toContain('Agenci nie używają tej przeglądarki. Włącz w ustawieniach');
  await click('browser-allow');
  expect(store.useStore.getState().ui).toMatchObject({ settingsActive: true, settingsSection: { section: 'behaviour', row: 'agent-browser' } });
  // Nobody waits for the page, and what the agent typed there is still said.
  await tell({ tabs: [tabOf(1)], current: 1, holder: 'user', typed: 'there' });
  expect(words()).toBe('Na stronie jest tekst wpisany przez agenta.');
  expect([get('browser-give-back'), get('browser-stop')]).toEqual([null, null]);
});

it('an empty tab is only of the panel, until something opens in it', async () => {
  await show({});
  await click('browser-add');
  expect([get('browser-page'), asked().some(([name]) => name === 'tab' || name === 'open')]).toEqual([null, false]);
  answer = viewOf({ tabs: [tabOf(1), tabOf(2)], current: 2 });
  await typeInto(address(), 'site2.pl');
  await press(address(), 'Enter');
  expect(asked().at(-1)).toEqual(['open', 't1', 'https://site2.pl/', true]);
  await settle();
  expect(get('browser-page')!.getAttribute('aria-label')).toBe('Strona: Site 2');
  // In the narrow panel the tabs are a list behind their number.
  await click('browser-tab-list');
  await run(() => menuItem('Site 1').click());
  expect(asked().at(-1)).toEqual(['tab', 't1', 1, 'show']);
});

it('the menu opens only pages of the web outside, shows what the agent did, and clears after a question', async () => {
  await show({ tabs: [tabOf(1, { url: 'about:blank' })] });
  await click('right-panel-more');
  expect(menuItem('Otwórz w mojej przeglądarce').getAttribute('aria-disabled') ?? String((menuItem('Otwórz w mojej przeglądarce') as HTMLButtonElement).disabled)).toBe('true');
  await run(() => menuItem('Co robił agent').click());
  await settle();
  expect([...document.querySelectorAll('.browser-steps__words')].map((el) => el.textContent)).toEqual(['Nie wykonano: Naciśnięto „Kup” na stronie a.plNie było na to zgody.', 'Otwarto stronę a.plhttps://a.pl/x']);
  expect(await axeViolations(get('browser-steps')!)).toEqual([]);
  await click('browser-steps-close');
  await click('right-panel-more');
  await run(() => menuItem('Wyczyść dane').click());
  expect(asked().map(([name]) => name)).not.toContain('clear');
  await click('confirm-ok');
  expect(asked().map(([name]) => name)).toContain('clear');
});

it('knows the words an agent gets for a step that did not happen', () => {
  const told = readFileSync('src-tauri/crates/unimux-browser/src/error.rs', 'utf8');
  const starts = [...readFileSync('src/renderer/src/browser/BrowserSteps.tsx', 'utf8').matchAll(/^  \['([^']+)', '/gm)].map(([, start]) => start);
  expect(starts.length).toBeGreaterThan(5);
  expect(starts.filter((start) => !told.includes(`"${start}`))).toEqual([]);
});

it('comes up by itself once in a turn, beside the chat in front, and never into the hands of the user', async () => {
  const isShown = () => frame.isTabShown(frame.frameNow(), 'browser');
  await show(undefined, null);
  await tell({ threadId: 't2', holder: 'agent' });
  expect(isShown()).toBe(false);
  await tell({ holder: 'agent' });
  expect(isShown()).toBe(true);
  await run(() => frame.closeRight());
  await tell({ holder: 'agent', current: 1, step: { kind: 'looked', site: 'site1.pl' } });
  expect(isShown()).toBe(false);
  // The next turn.
  await tell({});
  frame.useRightPanel.setState({ available: 760 });
  await tell({ holder: 'agent' });
  expect(isShown()).toBe(false);
});

it('the big view leaves the message field of the chat, which is the real one, and goes back with Escape', async () => {
  await show({});
  expect(frame.frameNow()).toMatchObject({ foot: false, over: false });
  await click('browser-grow');
  expect(frame.frameNow()).toMatchObject({ foot: true, over: true, view: { tab: 'browser' } });
  await run(() => frame.useRightPanel.setState({ footHeight: 132 }));
  expect(get('right-panel-place')!.style.bottom).toBe('132px');
  expect([...get('browser-tabs')!.querySelectorAll('[role="tab"]')].map((el) => el.textContent)).toEqual(['Site 1']);
  expect(await axeViolations(get('right-panel')!)).toEqual([]);
  await press(get('browser-reload')!, 'Escape');
  expect(frame.frameNow()).toMatchObject({ foot: false, over: false, view: { tab: 'browser' } });
  // Another chat has a view of its own, and a chat that is called for comes back without losing the browser.
  await click('browser-grow');
  await run(() => frame.setChatOpen(true, 't2'));
  expect(frame.frameNow().foot).toBe(false);
  await run(() => frame.setChatOpen(true, 't1'));
  expect(frame.frameNow().foot).toBe(true);
  await run(() => frame.revealWork());
  expect(frame.frameNow()).toMatchObject({ foot: false, view: { tab: 'browser', isOpen: true } });
});

it('the button that made the view large or small hands the focus to its counterpart', async () => {
  await show({});
  await run(() => get('browser-grow')!.focus());
  await click('browser-grow');
  expect(document.activeElement).toBe(get('browser-to-chat'));
  await click('browser-to-chat');
  expect(document.activeElement).toBe(get('browser-grow'));
});

it('with no room beside the chat it leaves the message field too, and "Wróć do czatu" puts it away', async () => {
  frame.useRightPanel.setState({ available: 700 });
  await show({});
  expect(frame.frameNow()).toMatchObject({ foot: true, over: true });
  await click('browser-to-chat');
  expect([frame.frameNow().right, get('right-panel-place')]).toEqual([0, null]);
  await run(() => frame.toggleRightPanel());
  expect(frame.frameNow()).toMatchObject({ foot: true, view: { tab: 'browser' } });
});

it('the foot of a chat begins with what stands lowest: the questions, else the message field', () => {
  const box = (top: number, height: number) => ({ getBoundingClientRect: () => ({ top, bottom: top + height, height }) });
  const body = document.createElement('div');
  body.className = 'app-body';
  body.innerHTML = '<div class="chat-view"><div class="chat-header"></div><div class="chat-conversation"><div class="chat-list"></div><div class="chat-pending"></div></div><div class="chat-dock"></div></div>';
  const put = (selector: string, top: number, height: number) => Object.assign(body.querySelector(selector) ?? body, box(top, height));
  put('.nothing', 40, 760);
  put('.chat-dock', 680, 110);
  put('.chat-pending', 680, 0);
  expect(foot.footHeightOf(body.firstElementChild)).toBe(120);
  put('.chat-pending', 500, 180);
  expect(foot.footHeightOf(body.firstElementChild)).toBe(300);
});

it('under the big view only the messages are out of reach', () => {
  const app = readFileSync('src/renderer/src/App.tsx', 'utf8');
  expect(app).toContain('inert={over && !foot}');
  const css = readFileSync('src/renderer/src/shell/rightPanel.css', 'utf8');
  expect(css).toMatch(/\.main\[data-only-foot\] :is\(\.chat-dock, \.chat-pending\) \{ visibility: visible; \}/);
});

it('an open panel with nothing in it offers what this chat can have, and only that', async () => {
  const rows = () => [...get('right-start')!.querySelectorAll('[role="listitem"]')].map((el) => el.textContent);
  await show(undefined, null);
  await run(() => frame.toggleRightPanel(true));
  expect(rows()).toEqual(['Przeglądarka', 'Pliki', 'Wątki', 'Ustawienia agenta']);
  expect(await axeViolations(get('right-panel')!)).toEqual([]);
  // The switch is read once, at the start of the app: the next change of the frame has it.
  await turn(false);
  await run(() => frame.setChatOpen(true, 't2'));
  expect(rows()).toEqual(['Pliki', 'Wątki', 'Ustawienia agenta']);
  await turn(true);
  await run(() => frame.setChatOpen(true, 't1'));
  await click('right-start-browser');
  expect([frame.frameNow().view.tab, get('right-start')]).toEqual(['browser', null]);
  // Closed is closed, and put away comes back as it was.
  await run(() => frame.toggleRightPanel());
  await run(() => frame.toggleRightPanel());
  expect(frame.frameNow().view.tab).toBe('browser');
  await run(() => frame.closeRight());
  expect(frame.frameNow().right).toBe(0);
  await run(() => frame.toggleRightPanel());
  expect(get('right-start')).not.toBeNull();
  // The grids have no chat to offer anything for.
  await run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } })));
  expect(frame.frameNow().view.isStart).toBe(false);
});

it('Settings has the switch, the search engine and the clearing', async () => {
  const { BrowserSection } = await load('settings/sections/BrowserSection');
  mounted = await mount(createElement('div', null, createElement(BrowserSection), createElement(ConfirmHost)));
  const settings = () => store.getS().settings;
  await run(() => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentBrowser: undefined } })));
  expect(document.getElementById('settings-agent-browser')!.getAttribute('aria-checked')).toBe('false');
  await run(() => document.getElementById('settings-agent-browser')!.click());
  expect(settings().agentBrowser).toBe(true);
  await run(() => document.getElementById('settings-agent-browser')!.click());
  expect('agentBrowser' in JSON.parse(JSON.stringify(settings()))).toBe(false);
  await click('settings-browser-clear');
  await click('confirm-cancel');
  expect(asked()).toEqual([]);
  expect(await axeViolations(mounted.container)).toEqual([]);
  expect(registry.RIGHT_TABS.browser.icon).toBe('globe');
});
