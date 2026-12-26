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
const { getUi, setUi, useStore } = (await import(`${root}/store`)) as unknown as { getUi(): { modal: unknown }; setUi(change: unknown): void; useStore: { setState(change: unknown): void; getState(): { s: { settings: object } } } };

let ui: Mounted;
const action = () => document.querySelector<HTMLButtonElement>('[data-testid="status-update-action"]');
const news = () => document.querySelector<HTMLButtonElement>('[data-testid="update-news"]');
const show = (state: UpdateState) => act(async () => { for (const cb of mc.listeners) cb(state); });
const click = (button: HTMLButtonElement | null) => act(async () => { button!.click(); });

beforeEach(async () => {
  useStore.setState({ s: { ...useStore.getState().s, settings: { ...useStore.getState().s.settings, language: 'pl' } } });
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

it('has one short text for every state of an update, and a click installs it', async () => {
  for (const [state, text] of [
    [{ status: 'available', version: '1.3.1' }, 'Aktualizuj'],
    [{ status: 'downloading', version: '1.3.1', percent: 41.6 }, 'Pobieram 42%'],
    [{ status: 'ready', version: '1.3.1' }, 'Zainstaluj'],
  ] as Array<[UpdateState, string]>) {
    await show(state);
    expect(action()!.textContent).toBe(text);
    expect(action()!.getAttribute('aria-label')).toBe(text);
    await click(action());
    expect(guard.install).toHaveBeenLastCalledWith(state.status);
  }
  await show({ status: 'installing', version: '1.3.1' });
  expect(action()!.textContent).toBe('Instalowanie 1.3.1…');
  expect(action()!.disabled).toBe(true);
});

it('a build that cannot install itself gets the download page', async () => {
  await show({ status: 'available', version: '1.3.1', portable: true });
  await click(action());
  expect(mc.api.openReleases).toHaveBeenCalledOnce();
  expect(guard.install).not.toHaveBeenCalled();
});

it('an update that failed says so, with the reason in the tooltip, and a click tries again', async () => {
  await show({ status: 'error', version: '1.3.1', message: 'disk full' });
  expect(action()!.textContent).toBe('Błąd aktualizacji');
  expect(action()!.title).toContain('disk full');
  await click(action());
  expect(mc.api.checkUpdates).toHaveBeenCalledOnce();
});

it('waiting for the agents has its own text and a way to stop it', async () => {
  await show({ status: 'ready', version: '1.3.1' });
  await act(async () => useUpdateWait.setState({ pending: { startedAt: 0, blockers: [], text: { key: 'Aktualizacja po pobraniu' } } }));
  const wait = document.querySelector('[data-testid="status-update-wait"]')!;
  expect(action()!.textContent).toBe('Zainstaluję, gdy agenci skończą');
  expect(action()!.title).toContain('Aktualizacja po pobraniu');
  await click(wait.querySelector<HTMLButtonElement>('[data-update-wait-cancel]'));
  expect(guard.cancel).toHaveBeenCalledOnce();
});

it('after an update it offers the news once, never on a first start', async () => {
  expect(news()).toBeNull();
  await ui.unmount();
  localStorage.setItem('unimux.seenVersion', '1.2.8');
  ui = await mount(createElement(UpdateChip));
  expect(news()!.textContent).toBe('Co nowego');
  await click(news());
  expect(getUi().modal).toEqual({ kind: 'changelog' });
  expect(news()).toBeNull();
  await ui.unmount();
  ui = await mount(createElement(UpdateChip));
  expect(news()).toBeNull();
});
