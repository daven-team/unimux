// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let react: any; let page: any; let open: any; let store: any; let features: any;
let view: Mounted;
const scrolled: Element[] = [];

beforeAll(async () => {
  // Every bridge call returns a function (an unsubscribe) that is also a promise which never settles.
  const pending = new Promise<never>(() => {});
  const call: any = new Proxy(() => {}, {
    get: (_, key) => (key === 'platform' ? 'win32' : key === 'then' ? undefined : call),
    apply: () => Object.assign(() => {}, { then: pending.then.bind(pending), catch: pending.catch.bind(pending) }),
  });
  vi.stubGlobal('mc', call);
  // The texts are in Polish: the search queries below are Polish too.
  Object.defineProperty(navigator, 'languages', { value: ['pl'], configurable: true });
  Element.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this); };
  Element.prototype.scrollTo = () => {};
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s.replace(/[^\w-]/g, (c) => `\\${c}`) });
  react = await import('react');
  store = await import(/* @vite-ignore */ `${base}store`);
  features = await import(/* @vite-ignore */ `${base}features`);
  open = await import(/* @vite-ignore */ `${base}settings/openSettings`);
  page = await import(/* @vite-ignore */ `${base}components/SettingsPage`);
}, 60_000);

/** What the app answers to `app:features`; the switches left out keep their defaults. */
async function setFeatures(answer: Record<string, boolean>): Promise<void> {
  const mc = (globalThis as any).mc;
  vi.stubGlobal('mc', new Proxy(mc, { get: (target, key) => (key === 'features' ? async () => answer : target[key]) }));
  await act(async () => { await features.loadFeatures(); });
  vi.stubGlobal('mc', mc);
}

const $ = (selector: string) => view.container.querySelector<HTMLElement>(selector);
const title = () => $('[data-testid="settings-content-title"]')?.textContent;
const until = (check: () => boolean) => vi.waitFor(async () => { await act(async () => {}); if (!check()) throw new Error('not yet'); }, { timeout: 20_000 });
const row = (id: string) => $(`[data-settings-row="${id}"][data-testid="settings-row-${id}"]`);

beforeEach(async () => {
  scrolled.length = 0;
  store.setUi({ settingsSection: null });
  view = await mount(react.createElement(page.SettingsPage));
});
afterEach(() => view.unmount());

/** The rules of the first `@container (max-width: <width>)` block of a stylesheet. */
const narrowRules = (css: string, width: number) => css.slice(css.indexOf(`@container (max-width: ${width}px)`)).split('\n}')[0];
const sheet = (path: string) => readFileSync(`src/renderer/src/${path}`, 'utf8');
/** A whole rule, on one line or on more. */
const rule = (css: string, selector: string) => { const from = css.search(new RegExp(`^ *${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{`, 'm')); return from < 0 ? '' : css.slice(from, css.indexOf('}', from) + 1); };

// jsdom has no layout and no container queries, so this reads the stylesheet.
it('a narrow page has one Select in place of the list, with the search beside it', () => {
  const css = sheet('settings/settings.css');
  expect(rule(css, '.settings-nav > .settings-nav-select')).toContain('display: none');
  const narrow = narrowRules(css, 680);
  expect(rule(narrow, '.settings-nav > .settings-nav-list')).toContain('display: none');
  expect(rule(narrow, '.settings-nav > .settings-nav-select')).toContain('display: flex');
  expect(rule(narrow, '.settings-nav')).toContain('flex-direction: row');
});

it('the list stands on the ground of the frame and the content is a sheet on it', () => {
  const css = sheet('settings/settings.css');
  expect(rule(css, '.settings-page')).toContain('background: var(--surface-chrome)');
  expect(rule(css, '.settings-nav')).not.toMatch(/border(-right)?:|background/);
  expect(rule(css, '.settings-content')).toMatch(/border: 1px solid var\(--border-subtle\); border-radius: var\(--radius-lg\); background: var\(--surface-page\)/);
  expect(rule(css, '.settings-column')).toContain('max-width: var(--page-w-list)');
});

it('a long section name takes a second line and the hint of the search fits the list in every language', async () => {
  const tab = view.container.querySelector('[data-testid="settings-nav"] [role=tab]')!;
  expect(tab.classList).toContain('ui-item--setting');
  expect(sheet('ui/Item.css')).toMatch(/\.ui-item--setting \.ui-item-title[^}]*white-space: normal; overflow-wrap: anywhere/);
  const { LANGUAGES } = await import('../src/shared/languages');
  const { translate } = await import('../src/shared/i18n');
  const hints = LANGUAGES.map(({ code }) => translate(code, 'Szukaj'));
  expect(hints.filter((hint) => hint.length > 12)).toEqual([]);
  const input = view.container.querySelector<HTMLInputElement>('[data-testid="settings-search"] input')!;
  expect(hints).toContain(input.placeholder);
  expect(input.getAttribute('aria-label')).toBe('Szukaj w ustawieniach');
});

it('the hidden status lines of the rows belong to the scroll box of the open section, not to the window', () => {
  expect(rule(sheet('settings/settings.css'), '.settings-content')).toContain('position: relative');
});

it('the quiet hours, the sliders and the shortcut buttons fit a narrow row', () => {
  const alerts = sheet('components/alertsSettings.css');
  expect(rule(narrowRules(alerts, 600), '.alert-quiet')).toMatch(/display: grid; grid-template-columns: auto auto/);
  expect(alerts.indexOf('.alert-quiet { display: flex')).toBeLessThan(alerts.indexOf('.alert-quiet { display: grid'));
  expect(rule(sheet('ui/Slider.css'), '.ui-slider')).toContain('min-width: 0');
  const shortcuts = sheet('components/shortcuts.css');
  expect(rule(shortcuts, '.shortcut-row')).toContain('flex-wrap: wrap');
  expect(rule(shortcuts, '.shortcut-optional:disabled')).toContain('display: none');
});

it('the rows of lists and the agent profiles keep their names in a narrow page', () => {
  const settings = narrowRules(sheet('settings/settings.css'), 430);
  expect(rule(settings, '.settings-content .ui-item-row:has(> .ui-item-meta)')).toContain('display: grid; grid-template-columns: minmax(0, 1fr)');
  expect(rule(settings, '.settings-content .ui-item-row:has(> .ui-item-media):has(> .ui-item-meta)')).toContain('auto minmax(0, 1fr)');
  // Both in the last column: the badges stand under the name.
  expect(rule(settings, '.settings-content .ui-item-text, .settings-content .ui-item-meta')).toContain('grid-column: -2 / -1');
  const profiles = sheet('components/profileOptions.css');
  const narrow = narrowRules(profiles, 430);
  expect(rule(narrow, '.profile-head')).toContain('flex-wrap: wrap');
  expect(rule(narrow, '.profile-head > .profile-name')).toContain('flex-basis: 70%');
  expect(rule(narrow, '.profile-head > .profile-cli')).toContain('flex: 1 1 150px');
  expect(profiles.indexOf('.profile-head > .profile-cli { flex: none')).toBeLessThan(profiles.indexOf('@container (max-width: 430px)'));
});

describe('settings page on the registry', { timeout: 60_000 }, () => {
  it('groups the sections in nav order and opens them with their rows', async () => {
    const tabs = [...view.container.querySelectorAll('[role=tab]')].map((t) => t.getAttribute('data-testid'));
    // "Działanie aplikacji" comes with the first of its parts (settings/services.ts).
    expect(tabs).toEqual(['general', 'appearance', 'chat', 'voice', 'alerts', 'shortcuts', 'providers', 'behaviour', 'terminal', 'advanced'].map((id) => `settings-section-${id}`));
    expect([...view.container.querySelectorAll('.settings-nav-group')].map((g) => [g.textContent, g.nextElementSibling?.getAttribute('data-testid')])).toEqual([['Ten komputer', 'settings-section-behaviour']]);
    await until(() => !!row('general.language'));
    expect(await axeViolations($('[data-testid="settings-nav"]')!)).toEqual([]);
    await press($('[data-testid="settings-section-general"]')!, 'ArrowDown');
    await until(() => !!row('appearance.fontSize'));
    expect(row('general.language')).toBeNull();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('settings-section-appearance');
  });

  it('a deep link waits for the section, then scrolls to the control and focuses it', async () => {
    await act(async () => open.openSettings('providers', { focus: 'settings-switch-enabled' }));
    await until(() => document.activeElement?.id === 'settings-switch-enabled');
    expect($('[data-testid="settings-section-providers"]')!.getAttribute('aria-selected')).toBe('true');
    await act(async () => open.openSettings('shortcuts', { row: 'palette.open' }));
    await until(() => scrolled.includes(row('shortcuts.palette.open')!));
  });

  it('a row that was asked for is marked and takes the keyboard, also from a field Settings covers', async () => {
    const terminal = document.body.appendChild(document.createElement('textarea'));
    terminal.focus();
    await act(async () => open.openSettings('appearance', { row: 'fontSize' }));
    await until(() => !!row('appearance.fontSize')?.hasAttribute('data-search-match'));
    expect(document.activeElement?.id).toBe('settings-font-size');
    // One without a control: the keys scroll the section.
    terminal.focus();
    await act(async () => open.openSettings('shortcuts', { row: 'palette.open' }));
    await until(() => !!row('shortcuts.palette.open')?.hasAttribute('data-search-match'));
    const content = $('[data-testid="settings-content"]')!;
    expect(document.activeElement).toBe(content);
    // The mark tells the place: no ring around the page until the focus comes back another way.
    expect(content.hasAttribute('data-quiet-focus')).toBe(true);
    expect(readFileSync('src/renderer/src/settings/settings.css', 'utf8')).toContain('.settings-content:not([data-quiet-focus]):focus-visible {');
    // After a key the browser draws an outline of its own.
    expect(readFileSync('src/renderer/src/settings/settings.css', 'utf8')).toContain('.settings-content[data-quiet-focus] { outline: none; }');
    // Another window takes the keyboard and gives it back: the content stays the active element.
    content.dispatchEvent(new FocusEvent('blur'));
    expect(content.hasAttribute('data-quiet-focus')).toBe(true);
    terminal.focus();
    expect(content.hasAttribute('data-quiet-focus')).toBe(false);
    terminal.remove();
  });

  it('a request is followed once, not again by the page that is opened later', async () => {
    await act(async () => open.openSettings('appearance', { row: 'fontSize' }));
    await until(() => !!row('appearance.fontSize')?.hasAttribute('data-search-match'));
    await view.unmount();
    view = await mount(react.createElement(page.SettingsPage));
    await act(async () => { await new Promise((done) => setTimeout(done, 200)); });
    expect($('[data-testid="settings-section-general"]')!.getAttribute('aria-selected')).toBe('true');
    expect($('[data-search-match]')).toBeNull();
  });

  it('a list opens on a page of its own and gives the keyboard back to its row', async () => {
    await act(async () => $('[data-testid="settings-section-advanced"]')!.click());
    await until(() => !!row('advanced.agent-sql-ask'));
    await act(async () => row('advanced.agent-sql-ask')!.querySelector('button')!.click());
    await until(() => !!document.getElementById('settings-agent-sql-ask'));
    expect(title()).toBe('Zapytania SQL, które zawsze pytają');
    await until(() => document.activeElement === $('[data-testid="settings-back"]'));
    expect($('[data-testid="settings-section-advanced"]')!.getAttribute('aria-selected')).toBe('true');
    expect(await axeViolations($('[data-testid="settings-page"]')!)).toEqual([]);
    await act(async () => $('[data-testid="settings-back"]')!.click());
    await until(() => !!document.activeElement && !!row('advanced.agent-sql-ask')?.contains(document.activeElement));
    expect(title()).toBe('Zaawansowane');
  });

  it('a link with an old id opens what has taken its place: a page, a row on it, the list of what was changed', async () => {
    await act(async () => open.openSettings('agents', { row: 'agent-sql-ask' }));
    await until(() => title() === 'Zapytania SQL, które zawsze pytają');
    await act(async () => open.openSettings('dashboard', { row: 'scriptsPaused' }));
    // The scripts are in "..." of the Dashboard, which is not left under Settings.
    await until(() => store.useStore.getState().ui.railView === 'dashboard');
    expect(store.getUi().settingsActive).toBe(false);
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, sshAutocomplete: false } })));
    await act(async () => open.openSettings('ssh', { row: 'ssh-autocomplete' }));
    await until(() => !!row('advanced.ssh-autocomplete')?.hasAttribute('data-search-match'));
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, sshAutocomplete: undefined } })));
    // Nothing of it was changed, or the part is not there yet: the section it belongs to.
    await act(async () => open.openSettings('ssh', { row: 'ssh-autocomplete' }));
    await until(() => title() === 'Zaawansowane' && !!row('advanced.profiles'));
    await act(async () => open.openSettings('dock'));
    await until(() => title() === 'Działanie aplikacji');
  });

  it('the list a link has opened closes and opens again, and the next link opens it anew', async () => {
    const list = () => row('advanced.leftovers')!.querySelector<HTMLElement>('[aria-expanded]')!;
    const link = () => act(async () => open.openSettings('ssh', { row: 'ssh-autocomplete' }));
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, sshAutocomplete: false } })));
    await link();
    await until(() => !!row('advanced.ssh-autocomplete'));
    await act(async () => list().click());
    expect([list().getAttribute('aria-expanded'), row('advanced.ssh-autocomplete')]).toEqual(['false', null]);
    await link();
    await until(() => !!row('advanced.ssh-autocomplete'));
    // Back to the default by hand: the row stays while the list is open. Closing it takes the row away, not the keyboard.
    await act(async () => document.getElementById('settings-ssh-autocomplete')!.click());
    expect(row('advanced.ssh-autocomplete')).not.toBeNull();
    expect(list().textContent).toBe('Inne zmienione ustawienia');
    list().focus();
    await act(async () => list().click());
    expect(row('advanced.leftovers')).toBeNull();
    expect(document.activeElement).toBe($('[data-testid="settings-content"]'));
  });

  it('a hit of a changed setting opens the list it stands in, and the reset leaves the keyboard on the page', async () => {
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, sshStatusBar: false } })));
    await typeInto(field(), 'pasek stanu');
    expect(hitIds()).toEqual(['advanced.ssh-bar']);
    await press(field(), 'Enter');
    await until(() => !!row('advanced.ssh-bar')?.hasAttribute('data-search-match'));
    const reset = $('[data-testid="settings-leftovers-reset"]')!;
    reset.focus();
    await act(async () => reset.click());
    expect(document.activeElement).toBe($('[data-testid="settings-content"]'));
    // Found by the name of the whole list, it opens too.
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, sshStatusBar: false } })));
    await typeInto(field(), 'inne zmienione');
    await press(field(), 'Enter');
    await until(() => !!row('advanced.ssh-bar'));
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, sshStatusBar: undefined } })));
  });

  it('an entry taken away hands the keyboard to the next one, the last one to the way back', async () => {
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, trustedLinkHosts: ['a.example', 'b.example', 'c.example'] } })));
    await act(async () => open.openSettings('general', { row: 'links-opened-without-asking' }));
    const remove = (host: string) => $(`[aria-label="Usuń ${host}"]`)!;
    await until(() => title() === 'Zaufane strony' && !!remove('a.example'));
    for (const [host, next] of [['b.example', 'c.example'], ['c.example', 'a.example']]) {
      remove(host).focus();
      await act(async () => remove(host).click());
      expect(document.activeElement).toBe(remove(next));
    }
    await act(async () => remove('a.example').click());
    expect(document.activeElement).toBe($('[data-testid="settings-back"]'));
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, trustedLinkHosts: undefined } })));
  });

  it('the Select of a narrow page opens a section', async () => {
    await act(async () => $('[data-testid="settings-section-select"]')!.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role=option]')].find((o) => o.textContent === 'Terminal i SSH')!.click());
    await until(() => !!row('terminal.shell'));
  });

  function field() { return $('[data-testid="settings-search"] input') as HTMLInputElement; }
  const hits = () => [...view.container.querySelectorAll<HTMLElement>('[data-testid^="settings-hit-"]')];
  const hitIds = () => hits().map((el) => el.dataset.testid!.slice('settings-hit-'.length));
  const selectedHit = () => hitIds()[hits().findIndex((el) => el.querySelector('[aria-selected="true"]'))];

  it('lists the hits of every section under its title and Escape brings the section back', async () => {
    await until(() => !!row('general.language'));
    const before = title();
    await typeInto(field(), 'dzwiek');
    expect(hitIds()).toContain('alerts.alerts-enabled');
    expect($('[data-settings-row]')).toBeNull();
    expect($('[data-search-hidden]')).toBeNull();
    const group = hits()[0].closest('[role=group]')!;
    expect(document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent).toBe('Powiadomienia');
    expect(document.getElementById(field().getAttribute('aria-activedescendant')!)?.getAttribute('aria-selected')).toBe('true');
    expect(await axeViolations(view.container)).toEqual([]);
    await press(field(), 'Escape');
    await until(() => !!row('general.language'));
    expect(field().value).toBe('');
    expect(title()).toBe(before);
  });

  it('the arrows move the selection and Enter opens the row, marks it for a moment and focuses its control', async () => {
    await typeInto(field(), 'dzwiek');
    const ids = hitIds();
    expect(ids.length).toBeGreaterThan(2);
    expect(selectedHit()).toBe(ids[0]);
    await press(field(), 'ArrowUp');
    expect(selectedHit()).toBe(ids[0]);
    await press(field(), 'ArrowDown');
    await press(field(), 'ArrowDown');
    await press(field(), 'ArrowUp');
    expect(selectedHit()).toBe(ids[1]);
    await typeInto(field(), 'rozmiar tekstu');
    expect(selectedHit()).toBe('appearance.fontSize');
    await press(field(), 'Enter');
    await until(() => !!row('appearance.fontSize')?.hasAttribute('data-search-match'));
    expect(field().value).toBe('');
    expect(scrolled).toContain(row('appearance.fontSize'));
    expect(document.activeElement?.id).toBe('settings-font-size');
    await until(() => !$('[data-search-match]'));
  });

  it('a click opens a hit, a row of a switched-off feature is not found and no hit says so', async () => {
    await typeInto(field(), 'paleta');
    const hit = $('[data-testid="settings-hit-shortcuts.palette.open"]')!;
    await act(async () => hit.click());
    await until(() => !!row('shortcuts.palette.open')?.hasAttribute('data-search-match'));
    await typeInto(field(), 'przełącz tryb agent');
    expect(hitIds()).toContain('shortcuts.mode.toggle');
    await setFeatures({ agentMode: false });
    try {
      expect(hitIds()).not.toContain('shortcuts.mode.toggle');
      expect($('[data-testid="settings-section-chat"]')).toBeNull();
    } finally {
      await setFeatures({});
    }
    // By the names people know them by.
    for (const [query, id] of [['mcp', 'advanced.mcpServers'], ['umiejętności', 'advanced.skills'], ['skrypt', 'advanced.scripts'], ['czcionka', 'appearance.fontSize'], ['shell', 'terminal.shell'], ['aktualizacje', 'general.version']]) {
      await typeInto(field(), query);
      expect(hitIds(), query).toContain(id);
    }
    await typeInto(field(), 'xyzzy');
    expect(hits()).toHaveLength(0);
    expect($('[data-testid="settings-content"]')!.textContent).toContain('Nic nie znaleziono.');
  });
});

describe('the accounts and limits, a page of the providers', { timeout: 60_000 }, () => {
  it('opens from the last row and goes back to it, and from the search and the links at their row', async () => {
    await act(async () => open.openSettings('providers', { row: 'accounts' }));
    await until(() => title() === 'Konta i limity');
    await until(() => !!row('providers.switch-enabled'));
    expect(row('providers.connected')).toBeNull();
    await act(async () => $('[data-testid="settings-back"]')!.click());
    await until(() => title() === 'Dostawcy i konta' && !!row('providers.accounts')?.contains(document.activeElement));
    expect(row('providers.switch-enabled')).toBeNull();
    await act(async () => open.openSettings('providers', { row: 'limits-enabled' }));
    await until(() => title() === 'Konta i limity' && document.activeElement?.id === 'settings-limits-enabled');
  });
});
