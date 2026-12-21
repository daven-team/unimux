// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let react: any; let page: any; let open: any; let store: any;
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
  Element.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this); };
  Element.prototype.scrollTo = () => {};
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s.replace(/[^\w-]/g, (c) => `\\${c}`) });
  react = await import('react');
  store = await import(/* @vite-ignore */ `${base}store`);
  open = await import(/* @vite-ignore */ `${base}settings/openSettings`);
  page = await import(/* @vite-ignore */ `${base}components/SettingsPage`);
}, 60_000);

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

describe('settings page on the registry', { timeout: 60_000 }, () => {
  it('groups the sections in nav order and opens them with their rows', async () => {
    const tabs = [...view.container.querySelectorAll('[role=tab]')].map((t) => t.getAttribute('data-testid'));
    expect(tabs).toEqual(['general', 'terminal', 'alerts', 'shortcuts', 'providers', 'agents', 'ssh'].map((id) => `settings-section-${id}`));
    expect(view.container.querySelectorAll('.settings-nav-group')).toHaveLength(3);
    await until(() => !!row('general.language'));
    expect(await axeViolations($('[data-testid="settings-nav"]')!)).toEqual([]);
    await press($('[data-testid="settings-section-general"]')!, 'ArrowDown');
    await until(() => !!row('terminal.font-size'));
    expect(row('general.language')).toBeNull();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('settings-section-terminal');
  });

  it('a deep link waits for the section, then scrolls to the control and focuses it', async () => {
    await act(async () => open.openSettings('providers', { focus: 'settings-switch-enabled' }));
    await until(() => document.activeElement?.id === 'settings-switch-enabled');
    expect($('[data-testid="settings-section-providers"]')!.getAttribute('aria-selected')).toBe('true');
    await act(async () => open.openSettings('shortcuts', { row: 'palette.open' }));
    await until(() => scrolled.includes(row('shortcuts.palette.open')!));
  });

  it('the search filters the rows of every section and Escape brings the section back', async () => {
    const before = title();
    const input = $('[data-testid="settings-search"] input') as HTMLInputElement;
    const shown = (id: string) => { const el = row(id); return !!el && !el.closest('[data-search-hidden]'); };
    await typeInto(input, 'shell');
    await until(() => shown('terminal.shell') && !shown('general.language'));
    await press(input, 'Escape');
    await until(() => !!row('general.language') && !row('terminal.shell'));
    expect(title()).toBe(before);
  });
});
