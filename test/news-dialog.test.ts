// @vitest-environment jsdom
// "Co nowego": the versions and the notes beside them, what an update offers there, and how the app says that there are news.
import { act, createElement, Fragment, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangelogEntry, ChangelogResult } from '../src/shared/changelog';
import type { UpdateState } from '../src/shared/types';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

vi.mock('virtual:mc-news/pl', () => ({ default: { version: '1.3.0', notes: '# unimux 1.3.0 - Rozmowa\n\nPo polsku.\n\n- **Punkt.** Zdanie.\n' } }));
vi.mock('virtual:mc-news/en', () => ({ default: { version: '1.3.0', notes: '# unimux 1.3.0 - A chat\n\nIn English.\n' } }));
const LONG = `The first sentence of an old point goes on for a while and then it comes to its end here. ${'Then more. '.repeat(20)}The end.`;
const entry = (version: string, notes: string, name = `unimux ${version}`): ChangelogEntry => ({ version, name, date: '2026-12-08T10:00:00Z', url: '', notes, prerelease: false });
const OLD = [entry('1.2.8', `- **Old one.** ${LONG}`), entry('1.2.7', '')];
const NEXT = entry('1.3.1', 'Repairs.', 'unimux 1.3.1 - Quicker chats');

const mc = vi.hoisted(() => {
  const listeners = new Set<(state: unknown) => void>();
  return {
    listeners,
    known: { state: {} as object },
    api: {
      platform: 'win32',
      on: (channel: string, cb: (state: unknown) => void) => { if (channel === 'update:state') listeners.add(cb); return () => listeners.delete(cb); },
      getUpdate: vi.fn(), getChangelog: vi.fn(), savedChangelog: vi.fn(), openExternal: vi.fn(), checkUpdates: vi.fn(async () => {}),
    },
  };
});
const guard = vi.hoisted(() => ({ install: vi.fn(async () => {}) }));
vi.mock('../src/renderer/src/updateGuard', async () => {
  const { create } = await import('zustand');
  return { useUpdateWait: create(() => ({ pending: null })), requestUpdateInstall: guard.install, cancelWaitingUpdate: vi.fn() };
});
Object.defineProperty(window, 'mc', { value: mc.api, configurable: true });
Element.prototype.scrollIntoView = () => undefined;

const root = '../src/renderer/src';
const { NewsDialog } = (await import(`${root}/components/news/NewsDialog`)) as { NewsDialog: ComponentType };
const { StatusBar } = (await import(`${root}/components/StatusBar`)) as { StatusBar: ComponentType };
const { showNewsOnce, useNewsMark } = (await import(`${root}/components/news/newsSeen`)) as { showNewsOnce(): Promise<void>; useNewsMark: { setState(change: unknown): void } };
const { getUi, setUi, useStore } = (await import(`${root}/store`)) as unknown as { getUi(): { modal: unknown }; setUi(change: unknown): void; useStore: { setState(change: unknown): void; getState(): { s: { settings: object } } } };

const KEY = 'unimux.news.seen';
let ui: Mounted | null = null;
const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const versions = () => [...tid('news-versions')!.querySelectorAll('[role="option"]')].map((el) => el.textContent);
const focused = () => document.activeElement!.closest<HTMLElement>('[data-testid]')?.dataset.testid;
const page = () => tid('news-page')!.textContent;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
const show = (state: UpdateState) => act(async () => { for (const cb of mc.listeners) cb(state); });
const tell = (language: string, projects: unknown[] = [{ id: 'p' }]) => {
  const { s } = useStore.getState();
  useStore.setState({ s: { ...s, projects, settings: { ...s.settings, language } } });
};
const answer = (result: Partial<ChangelogResult>) => mc.api.getChangelog.mockResolvedValue({ entries: [], stale: false, ...result });
async function open(...beside: ComponentType[]): Promise<void> {
  ui = await mount(createElement(Fragment, null, ...[...beside, NewsDialog].map((part, key) => createElement(part, { key }))));
  await settle();
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem(KEY, '1.3.0');
  mc.api.getUpdate.mockResolvedValue({ status: 'idle', currentVersion: '1.3.0' });
  answer({ entries: OLD });
  mc.api.savedChangelog.mockResolvedValue({ entries: [], stale: false });
  useNewsMark.setState({ isUnread: false });
  setUi({ modal: null, dialog: null, install: null });
  tell('pl');
});
afterEach(async () => { await ui?.unmount(); ui = null; document.body.innerHTML = ''; });

describe('the view', () => {
  it('opens on the version that runs, with its notes in the language of the app and the keys on its row', async () => {
    await open();
    expect(versions()).toEqual([expect.stringMatching(/^1\.3\.0.*Zainstalowana$/), expect.stringContaining('1.2.8'), expect.stringContaining('1.2.7')]);
    expect(page()).toBe('Po polsku.PunktZdanie.');
    expect(tid('dialog-changelog')!.querySelector('h3')!.textContent).toBe('Rozmowa');
    expect([focused(), tid('news-page')!.querySelector('[lang]')!.getAttribute('lang'), tid('news-update')]).toEqual(['news-1.3.0', 'pl', null]);
    expect(await axeViolations(tid('dialog-changelog')!)).toEqual([]);
  });

  it('says that the notes are in English where they are, also those of this version without a translation', async () => {
    tell('de');
    await open();
    expect([page(), tid('news-page')!.querySelector('[lang]')!.getAttribute('lang')]).toEqual(['In English.', 'en']);
    expect(tid('dialog-changelog')!.querySelector('header')!.textContent).toContain('auf Englisch');
  });

  it('changes the notes with the arrows, and a long old point opens in its place with the keys on it', async () => {
    await open();
    await press(document.activeElement!, 'ArrowDown');
    expect(focused()).toBe('news-1.2.8');
    expect(page()).toContain('comes to its end here.');
    expect(page()).not.toContain('Then more.');
    await click(tid('news-more'));
    expect([page()!.endsWith('The end.'), document.activeElement!.tagName, tid('news-more')]).toEqual([true, 'P', null]);
    await click(tid('news-1.2.7'));
    expect(page()).toBe('Brak opisu zmian.');
  });

  it('has this version without a network too, and asks again', async () => {
    answer({ error: 'offline' });
    await open();
    expect([versions().length, page()]).toEqual([1, 'Po polsku.PunktZdanie.']);
    expect(tid('dialog-changelog-side')!.textContent).toContain('Brak połączenia z GitHubem');
    answer({ entries: OLD });
    await click(tid('news-retry'));
    await vi.waitFor(async () => { await settle(); expect(tid('news-all')).not.toBeNull(); });
    expect([mc.api.getChangelog.mock.calls, versions().length]).toEqual([[[false], [true]], 3]);
    await click(tid('news-all'));
    expect(mc.api.openExternal).toHaveBeenCalled();
  });

  it('shows the notes it has at once, asks GitHub behind them, and stays where the reader is', async () => {
    let tellList: (result: ChangelogResult) => void = () => undefined;
    mc.api.getChangelog.mockReturnValue(new Promise((done) => { tellList = done; }));
    await open();
    expect([versions().length, page()]).toEqual([1, 'Po polsku.PunktZdanie.']);
    await ui!.unmount();
    mc.api.savedChangelog.mockResolvedValue({ entries: OLD, stale: true });
    await open();
    expect([versions().length, page(), focused()]).toEqual([3, 'Po polsku.PunktZdanie.', 'news-1.3.0']);
    expect(tid('dialog-changelog-side')!.textContent).not.toContain('Brak połączenia');
    await act(async () => tellList({ entries: [NEXT, ...OLD], stale: false }));
    expect([versions().length, versions()[0], page(), focused()]).toEqual([4, expect.stringMatching(/Nowa$/), 'Po polsku.PunktZdanie.', 'news-1.3.0']);
  });

  it('never shows the English text first when GitHub answers before the own notes are there', async () => {
    answer({ entries: [entry('1.3.0', 'From GitHub.'), ...OLD] });
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(tid('news-page')?.textContent ?? ''));
    watch.observe(document.body, { childList: true, subtree: true });
    await open();
    watch.disconnect();
    expect(seen.join()).not.toContain('From GitHub.');
    expect(page()).toBe('Po polsku.PunktZdanie.');
  });
});

describe('an update that waits', () => {
  it('is what the view opens on, and the button does what the chip does', async () => {
    answer({ entries: [NEXT, ...OLD] });
    mc.api.getUpdate.mockResolvedValue({ status: 'available', version: '1.3.1', currentVersion: '1.3.0' });
    await open();
    expect([versions()[0], page(), tid('dialog-changelog')!.querySelector('h3')!.textContent]).toEqual([expect.stringMatching(/Nowa$/), 'Repairs.', 'Quicker chats']);
    expect(tid('news-update')!.textContent).toBe('Aktualizuj');
    await click(tid('news-update'));
    expect(guard.install).toHaveBeenCalledWith('available');
    await show({ status: 'downloading', version: '1.3.1', percent: 40 });
    expect([tid('news-update')!.textContent, (tid('news-update') as HTMLButtonElement).disabled]).toEqual(['Pobieram 40%', true]);
    await show({ status: 'ready', version: '1.3.1' });
    expect(tid('news-update')!.textContent).toBe('Zainstaluj');
    await click(tid('news-1.3.0'));
    expect(tid('news-update')).toBeNull();
  });

  it('that only GitHub knows can be looked for', async () => {
    answer({ entries: [NEXT, ...OLD] });
    await open();
    expect(tid('news-update')!.textContent).toBe('Sprawdź aktualizacje');
    await click(tid('news-update'));
    expect(mc.api.checkUpdates).toHaveBeenCalledTimes(1);
  });
});

describe('after an update', () => {
  const dot = () => tid('status-news-dot') !== null;
  const start = async () => { ui = await mount(createElement(StatusBar)); await act(showNewsOnce); return [dot(), getUi().modal !== null]; };

  it('a version that changes a lot opens the view once by itself, also over data of a version without a mark', async () => {
    localStorage.removeItem(KEY);
    expect(await start()).toEqual([true, true]);
    await ui!.unmount();
    // The view was open: the mark is there now.
    await open(StatusBar);
    expect([localStorage.getItem(KEY), dot(), tid('news-1.3.0')!.querySelector('[aria-label="Nieprzeczytane"]') !== null]).toEqual(['1.3.0', false, true]);
    await ui!.unmount();
    setUi({ modal: null });
    expect(await start()).toEqual([false, false]);
  });

  it('a small one only gets a dot at the button, with words for a screen reader', async () => {
    mc.api.getUpdate.mockResolvedValue({ status: 'idle', currentVersion: '1.3.1' });
    expect(await start()).toEqual([true, false]);
    expect(tid('status-news')!.getAttribute('aria-label')).toBe('Co nowego. Nieprzeczytane');
    expect(localStorage.getItem(KEY)).toBe('1.3.0');
  });

  it('a new installation has no news, and an older version than the seen one neither', async () => {
    localStorage.removeItem(KEY);
    tell('pl', []);
    expect(await start()).toEqual([false, false]);
    expect(localStorage.getItem(KEY)).toBe('1.3.0');
    localStorage.setItem(KEY, '1.4.0');
    await ui!.unmount();
    expect(await start()).toEqual([false, false]);
  });

  it('it never opens over something else, nor in an app a script drives', async () => {
    localStorage.setItem(KEY, '1.2.8');
    setUi({ dialog: { kind: 'x' } });
    expect(await start()).toEqual([true, false]);
    await ui!.unmount();
    setUi({ dialog: null });
    const screen = document.body.appendChild(document.createElement('div'));
    screen.setAttribute('aria-modal', 'true');
    expect(await start()).toEqual([true, false]);
    await ui!.unmount();
    screen.remove();
    Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true });
    expect(await start()).toEqual([true, false]);
    delete (navigator as { webdriver?: boolean }).webdriver;
  });
});
