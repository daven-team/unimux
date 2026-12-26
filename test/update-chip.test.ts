// @vitest-environment jsdom
// The chip of an update in the title bar: the only place outside Settings that speaks of updates.
import { act, createElement, type ComponentType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UpdateState } from '../src/shared/types';
import { mount, type Mounted } from './helpers/dom';

const mc = vi.hoisted(() => {
  const listeners = new Set<(state: unknown) => void>();
  return {
    listeners,
    api: {
      platform: 'win32',
      on: (channel: string, cb: (state: unknown) => void) => { if (channel === 'update:state') listeners.add(cb); return () => listeners.delete(cb); },
      getUpdate: vi.fn(async () => ({ status: 'idle', currentVersion: '1.3.0' })),
      checkUpdates: vi.fn(async () => {}),
      openReleases: vi.fn(),
    },
  };
});
const guard = vi.hoisted(() => ({ install: vi.fn(async () => {}), cancel: vi.fn() }));
vi.mock('../src/renderer/src/updateGuard', async () => {
  const { create } = await import('zustand');
  return { useUpdateWait: create(() => ({ pending: null })), requestUpdateInstall: guard.install, cancelWaitingUpdate: guard.cancel };
});
Object.defineProperty(window, 'mc', { value: mc.api, configurable: true });

const root = '../src/renderer/src';
const { UpdateChip } = (await import(`${root}/components/UpdateChip`)) as { UpdateChip: ComponentType };
const { useUpdateWait } = (await import(`${root}/updateGuard`)) as { useUpdateWait: { setState(state: unknown): void } };
const { noteStart } = (await import(`${root}/shell/firstStart`)) as { noteStart(): void };
const { getUi, setUi, useStore } = (await import(`${root}/store`)) as unknown as { getUi(): { modal: unknown }; setUi(change: unknown): void; useStore: { setState(change: unknown): void; getState(): { s: { settings: object; projects: object[] } } } };

let ui: Mounted;
const action = () => document.querySelector<HTMLButtonElement>('[data-testid="status-update-action"]');
const status = () => document.querySelector('[role="status"]')!.textContent;
const news = () => document.querySelector<HTMLButtonElement>('[data-testid="update-news"]');
const show = (state: UpdateState) => act(async () => { for (const cb of mc.listeners) cb(state); });
/** The app starts with the data of this user. */
const load = (projects: object[], language: string | null) => { const { s } = useStore.getState(); useStore.setState({ s: { ...s, projects, settings: { ...s.settings, language } } }); noteStart(); useStore.setState({ s: { ...s, projects, settings: { ...s.settings, language: 'pl' } } }); };
const click = (button: HTMLButtonElement | null) => act(async () => { button!.click(); });

beforeEach(async () => {
  load([], null);
  localStorage.clear();
  vi.clearAllMocks();
  useUpdateWait.setState({ pending: null });
  setUi({ modal: null });
  ui = await mount(createElement(UpdateChip));
});
afterEach(async () => { await ui.unmount(); });

it('says nothing while there is nothing to do: no check, no newest version, no failed look', async () => {
  for (const state of [{ status: 'idle' }, { status: 'checking' }, { status: 'current', version: '1.3.0' }, { status: 'unavailable', message: 'x' }, { status: 'error', message: 'offline' }] as UpdateState[]) {
    await show(state);
    expect(ui.container.textContent, state.status).toBe('');
  }
});

it('has one short text for every state of an update, and only a button that says so installs it', async () => {
  for (const [state, text] of [
    [{ status: 'available', version: '1.3.1' }, 'Aktualizuj'],
    [{ status: 'ready', version: '1.3.1' }, 'Zainstaluj'],
  ] as Array<[UpdateState, string]>) {
    await show(state);
    expect(action()!.textContent).toBe(text);
    expect(action()!.getAttribute('aria-label')).toBe(text);
    await click(action());
    expect(guard.install).toHaveBeenLastCalledWith(state.status);
  }
  guard.install.mockClear();
  await show({ status: 'downloading', version: '1.3.1', percent: 41.6 });
  expect([action()!.textContent, action()!.title]).toEqual(['Pobieram 42%', 'Pobieram 42%\n1.3.1']);
  await click(action());
  expect(guard.install).not.toHaveBeenCalled();
  await show({ status: 'installing', version: '1.3.1' });
  expect(action()!.textContent).toBe('Instalowanie 1.3.1…');
  expect(action()!.disabled).toBe(true);
});

it('a build that cannot install itself gets the download page', async () => {
  await show({ status: 'available', version: '1.3.1', portable: true });
  expect(action()!.title).toBe('Aktualizuj\n1.3.1\nOtwórz stronę pobierania');
  expect(action()!.getAttribute('aria-label')).toBe('Aktualizuj. Otwórz stronę pobierania');
  await click(action());
  expect(mc.api.openReleases).toHaveBeenCalledOnce();
  expect(guard.install).not.toHaveBeenCalled();
});

it('an update that failed says so, with the reason in the tooltip, and a click tries again', async () => {
  await show({ status: 'error', version: '1.3.1', message: 'disk full' });
  expect(action()!.textContent).toBe('Błąd aktualizacji');
  expect(action()!.title).toBe('Błąd aktualizacji\ndisk full\nSpróbuj ponownie');
  expect(action()!.getAttribute('aria-label')).toBe('Błąd aktualizacji. Spróbuj ponownie');
  await click(action());
  expect(mc.api.checkUpdates).toHaveBeenCalledOnce();
});

it('the retry stays in its place while it looks, and a failure of the look keeps the error', async () => {
  vi.useFakeTimers();
  try {
    await show({ status: 'error', version: '1.3.1', message: 'disk full' });
    await show({ status: 'checking' });
    expect([action()!.textContent, action()!.getAttribute('aria-busy')]).toEqual(['Sprawdzanie aktualizacji…', 'true']);
    // Over at once: the look still shows for a moment. The backend names no version then.
    await show({ status: 'error', message: 'offline' });
    expect(action()!.textContent).toBe('Sprawdzanie aktualizacji…');
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect([action()!.textContent, action()!.title]).toEqual(['Błąd aktualizacji', 'Błąd aktualizacji\noffline\nSpróbuj ponownie']);
    // Once it is known that there is nothing to install, a later look without a network is not a failed update.
    await show({ status: 'current', version: '1.3.1' });
    await show({ status: 'error', message: 'offline' });
    expect(action()).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('tells a screen reader every change of the state, never the percent', async () => {
  expect(status()).toBe('');
  const region = document.querySelector('[role="status"]');
  const said: Array<string | null> = [];
  for (const state of [
    { status: 'available', version: '1.3.1' }, { status: 'downloading', version: '1.3.1', percent: 1 }, { status: 'downloading', version: '1.3.1', percent: 2 },
    { status: 'ready', version: '1.3.1' }, { status: 'installing', version: '1.3.1' }, { status: 'error', version: '1.3.1', message: 'disk full' },
  ] as UpdateState[]) { await show(state); said.push(status()); }
  expect(said).toEqual(['Dostępna nowa wersja 1.3.1', '', '', 'Wersja 1.3.1 jest gotowa do instalacji', 'Instalowanie 1.3.1…', 'Błąd aktualizacji: disk full']);
  await show({ status: 'ready', version: '1.3.1' });
  await act(async () => useUpdateWait.setState({ pending: { startedAt: 0, blockers: [{ kind: 'working', cellId: 'a', label: 'A' }], text: { key: 'Aktualizacja za chwilę…' } } }));
  expect(status()).toBe('Zainstaluję, gdy agenci skończą');
  expect(document.querySelector('[role="status"]')).toBe(region);
});

it('waiting for the agents has its own text and a way to stop it', async () => {
  await show({ status: 'ready', version: '1.3.1' });
  await act(async () => useUpdateWait.setState({ pending: { startedAt: 0, blockers: [{ kind: 'working', cellId: 'a', label: 'Reviewer' }, { kind: 'queued', cellId: 'a', label: 'Reviewer' }, { kind: 'asking', cellId: 'b', label: 'Writer' }], text: { key: 'Aktualizacja po zakończeniu pracy agentów ({count})', params: { count: 2 } } } }));
  const wait = document.querySelector('[data-testid="status-update-wait"]')!;
  expect(action()!.textContent).toBe('Zainstaluję, gdy agenci skończą');
  expect(action()!.title).toBe('Zainstaluję, gdy agenci skończą\nReviewer, Writer\nKliknij, aby zobaczyć, na co czeka aktualizacja');
  await click(wait.querySelector<HTMLButtonElement>('[data-update-wait-cancel]'));
  expect(guard.cancel).toHaveBeenCalledOnce();
});

it('names the agents only when it waits for one', async () => {
  await show({ status: 'ready', version: '1.3.1' });
  await act(async () => useUpdateWait.setState({ pending: { startedAt: 0, blockers: [{ kind: 'transfers', count: 1 }], text: { key: 'Aktualizacja po zakończeniu zadań w toku ({count})', params: { count: 1 } } } }));
  expect(action()!.textContent).toBe('Aktualizacja po zakończeniu zadań w toku (1)');
  expect(action()!.title).toBe('Aktualizacja po zakończeniu zadań w toku (1)\nKliknij, aby zobaczyć, na co czeka aktualizacja');
});

// 1.2.8 left no trace of its version, only the data.
it.each([['projects', [{ id: 'p' }], null], ['settings alone', [], 'de']] as Array<[string, object[], string | null]>)('after an update from 1.2.8 (%s) it offers the news once, never on a first start', async (_, projects, language) => {
  expect([news(), localStorage.getItem('unimux.seenVersion')]).toEqual([null, '1.3.0']);
  await ui.unmount();
  localStorage.clear();
  load(projects, language);
  ui = await mount(createElement(UpdateChip));
  expect(news()!.textContent).toBe('Co nowego');
  await click(news());
  expect(getUi().modal).toEqual({ kind: 'changelog' });
  expect(news()).toBeNull();
  await ui.unmount();
  ui = await mount(createElement(UpdateChip));
  expect(news()).toBeNull();
});

it('and after every later update', async () => {
  await ui.unmount();
  localStorage.setItem('unimux.seenVersion', '1.2.9');
  ui = await mount(createElement(UpdateChip));
  expect(news()).not.toBeNull();
});
