// @vitest-environment jsdom
// The bar at the bottom of the window: the version that runs, which looks for updates, and what is new in it.
import { act, createElement, Fragment, type ComponentType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { UpdateState } from '../src/shared/types';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const mc = vi.hoisted(() => {
  const listeners = new Set<(state: unknown) => void>();
  const known: { state: Record<string, unknown> } = { state: {} };
  return {
    listeners,
    known,
    api: {
      platform: 'win32',
      on: (channel: string, cb: (state: unknown) => void) => { if (channel === 'update:state') listeners.add(cb); return () => listeners.delete(cb); },
      getUpdate: vi.fn(async () => ({ currentVersion: '1.3.0', ...known.state })),
      checkUpdates: vi.fn(async () => {}),
    },
  };
});
vi.mock('../src/renderer/src/updateGuard', async () => {
  const { create } = await import('zustand');
  return { useUpdateWait: create(() => ({ pending: null })), requestUpdateInstall: vi.fn(), cancelWaitingUpdate: vi.fn() };
});
Object.defineProperty(window, 'mc', { value: mc.api, configurable: true });

const root = '../src/renderer/src';
const { StatusBar } = (await import(`${root}/components/StatusBar`)) as { StatusBar: ComponentType };
const { UpdateChip } = (await import(`${root}/components/UpdateChip`)) as { UpdateChip: ComponentType };
const { GeneralSection } = (await import(`${root}/settings/sections/GeneralSection`)) as { GeneralSection: ComponentType };
const { TooltipHost } = (await import(`${root}/ui/Tooltip`)) as { TooltipHost: ComponentType };
const { liftOver } = (await import(`${root}/ui/toastFeet`)) as { liftOver(left: number): number };
const { getUi, setUi, useStore } = (await import(`${root}/store`)) as unknown as { getUi(): { modal: unknown }; setUi(change: unknown): void; useStore: { setState(change: unknown): void; getState(): { s: { settings: object } } } };

let ui: Mounted;
const version = () => document.querySelector<HTMLButtonElement>('[data-testid="status-version"]')!;
const news = () => document.querySelector<HTMLButtonElement>('[data-testid="status-news"]')!;
const answer = () => document.querySelector<HTMLElement>('[data-testid="status-answer"]')!;
const isGreen = () => version().querySelector('.statusbar-dot')!.classList.contains('is-ok');
const show = (state: UpdateState) => act(async () => { for (const cb of mc.listeners) cb(state); });
const click = (button: HTMLButtonElement) => act(async () => { button.click(); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** The next look for updates ends when the test says so. */
function holdCheck(): { end(): Promise<void>; fail(error: Error): Promise<void> } {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  mc.api.checkUpdates.mockImplementationOnce(() => new Promise<void>((yes, no) => { resolve = yes; reject = no; }));
  return { end: () => act(async () => resolve()), fail: (error) => act(async () => reject(error)) };
}
async function start(state: Partial<UpdateState> = { status: 'idle' }, ...beside: ComponentType[]): Promise<void> {
  await ui?.unmount();
  mc.known.state = state;
  ui = await mount(createElement(Fragment, null, ...[StatusBar, ...beside].map((part, key) => createElement(part, { key }))));
}
/** A click on the version, and a look that ended with `state`; without one it said nothing. */
async function look(state?: UpdateState): Promise<void> {
  const check = holdCheck();
  await click(version());
  if (state) await show(state);
  await check.end();
  await pass(800);
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  const { s } = useStore.getState();
  useStore.setState({ s: { ...s, settings: { ...s.settings, language: 'pl' } } });
  setUi({ modal: null });
  await start();
});
afterEach(async () => { await ui.unmount(); vi.useRealTimers(); });

it('has the version and what is new, in this order, and nothing else', async () => {
  expect(ui.container.textContent).toBe('v1.3.0Co nowego');
  expect([...document.querySelectorAll('button')]).toEqual([version(), news()]);
  expect(version().getAttribute('aria-label')).toBe('v1.3.0. Sprawdź aktualizacje');
  expect(version().title).toBe('Sprawdź aktualizacje');
  vi.useRealTimers();
  expect(await axeViolations(ui.container)).toEqual([]);
});

it('a click on the version looks for updates and answers beside it for a while', async () => {
  const check = holdCheck();
  version().focus();
  await click(version());
  await show({ status: 'checking' });
  expect([version().getAttribute('aria-busy'), version().textContent, answer().textContent]).toEqual(['true', 'v1.3.0', '']);
  await click(version());
  expect(mc.api.checkUpdates).toHaveBeenCalledOnce();
  await show({ status: 'current', version: '1.3.0' });
  await check.end();
  // Over at once: the look still shows for a moment.
  await pass(700);
  expect([version().getAttribute('aria-busy'), answer().textContent]).toEqual(['true', '']);
  await pass(100);
  expect([version().getAttribute('aria-busy'), answer().textContent]).toEqual([null, 'Masz najnowszą wersję']);
  expect(document.activeElement).toBe(version());
  await pass(5900);
  expect(answer().textContent).toBe('Masz najnowszą wersję');
  await pass(100);
  expect(answer().textContent).toBe('');
  expect(version().getAttribute('aria-label')).toBe('v1.3.0. Masz najnowszą wersję. Sprawdź aktualizacje');
});

it('answers also when an update is on offer already and the look changes nothing', async () => {
  await start({ status: 'ready', version: '1.3.1' });
  expect(answer().textContent).toBe('');
  await look();
  expect(answer().textContent).toBe('Jest nowa wersja 1.3.1');
});

it('says that the look failed, with the reason in the tooltip', async () => {
  await look({ status: 'error', message: 'offline' });
  expect([answer().textContent, answer().title]).toEqual(['Nie udało się sprawdzić aktualizacji.', 'offline']);
  await pass(6000);
  expect([answer().textContent, answer().title]).toEqual(['', '']);
  // The call itself fails.
  const check = holdCheck();
  await click(version());
  await check.fail(new Error('no bridge'));
  await pass(800);
  expect(answer().textContent).toBe('Nie udało się sprawdzić aktualizacji.');
  expect(answer().title).toContain('no bridge');
});

it('a download that fails after the look found a version is no failed look', async () => {
  await look({ status: 'downloading', version: '1.3.1', percent: 0 });
  expect(answer().textContent).toBe('Jest nowa wersja 1.3.1');
  await show({ status: 'error', version: '1.3.1', message: 'disk full' });
  expect([answer().textContent, answer().title]).toEqual(['Błąd aktualizacji', 'disk full']);
});

it('a build that does not update itself says so', async () => {
  await look({ status: 'unavailable', message: 'Aktualizacje są dostępne w zainstalowanej aplikacji.' });
  expect(answer().textContent).toBe('Aktualizacje są dostępne w zainstalowanej aplikacji.');
});

it('a look in the background says nothing here, and the dot does not blink for it', async () => {
  const region = answer().querySelector('[role="status"]');
  await show({ status: 'current', version: '1.3.0' });
  expect(isGreen()).toBe(true);
  await show({ status: 'checking' });
  expect([isGreen(), version().getAttribute('aria-busy')]).toEqual([true, null]);
  for (const state of [{ status: 'available', version: '1.3.1' }, { status: 'downloading', version: '1.3.1', percent: 5 }, { status: 'error', message: 'offline' }, { status: 'checking' }] as UpdateState[]) {
    await show(state);
    expect([state.status, isGreen(), ui.container.textContent]).toEqual([state.status, false, 'v1.3.0Co nowego']);
  }
  // A screen reader follows one element, whatever the state.
  expect(answer().querySelector('[role="status"]')).toBe(region);
});

it('what is new is always there, also while an update waits', async () => {
  for (const state of [{ status: 'current', version: '1.3.0' }, { status: 'ready', version: '1.3.1' }] as UpdateState[]) {
    await show(state);
    setUi({ modal: null });
    await click(news());
    expect(getUi().modal).toEqual({ kind: 'changelog' });
  }
});

it('a newer version whose installation failed is held back for a while, and that is not the newest one', async () => {
  // The backend offers nothing then: `current`, with the version it holds back.
  await start({ status: 'idle' }, GeneralSection);
  await look({ status: 'current', version: '1.3.1' });
  expect(answer().textContent).toBe('Jest nowa wersja 1.3.1');
  expect(isGreen()).toBe(false);
  expect(version().title).toBe('Jest nowa wersja 1.3.1\nSprawdź aktualizacje');
  expect(version().getAttribute('aria-label')).toBe('v1.3.0. Jest nowa wersja 1.3.1. Sprawdź aktualizacje');
  expect(ui.container.textContent).not.toContain('Masz najnowszą wersję');
  // An older one in the feed, and none at all.
  for (const known of ['1.2.9', undefined]) {
    await look({ status: 'current', version: known });
    expect([answer().textContent, isGreen()]).toEqual(['Masz najnowszą wersję', true]);
  }
});

/** Every text that a screen reader is told while `run` runs: what comes into a live region, also for a moment. */
async function told(run: () => Promise<void>): Promise<string[]> {
  const texts: string[] = [];
  const read = () => new Map([...document.querySelectorAll('[role="status"]')].map((el) => [el, el.textContent ?? '']));
  let last = read();
  const observer = new MutationObserver(() => {
    const now = read();
    for (const [el, text] of now) if (text && text !== last.get(el)) texts.push(text);
    last = now;
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['role'] });
  try { await run(); } finally { observer.disconnect(); }
  return texts;
}

it('one place tells a screen reader what a look found, beside the chip and the open Settings', async () => {
  const found = async (...states: UpdateState[]) => told(async () => {
    const check = holdCheck();
    await click(version());
    for (const state of states) await show(state);
    await check.end();
    await pass(2000);
  });
  await start({ status: 'idle' }, UpdateChip, GeneralSection);
  expect(await found({ status: 'checking' }, { status: 'current', version: '1.3.0' })).toEqual(['Masz najnowszą wersję']);
  expect(await found({ status: 'checking' }, { status: 'error', message: 'offline' })).toEqual(['Nie udało się sprawdzić aktualizacji.']);
  expect(await found({ status: 'checking' }, { status: 'available', version: '1.3.1' }, { status: 'downloading', version: '1.3.1', percent: 0 })).toEqual(['Dostępna nowa wersja 1.3.1']);
  expect(answer().textContent).toBe('Jest nowa wersja 1.3.1');
  // Nothing new for the chip: the answer is told where the user asked.
  await pass(6000);
  expect(await found()).toEqual(['Jest nowa wersja 1.3.1']);
  expect(await found({ status: 'ready', version: '1.3.1' })).toEqual(['Wersja 1.3.1 jest gotowa do instalacji']);
});

it('a failed update has its words, its reason and the retry on the chip alone', async () => {
  await start({ status: 'error', version: '1.3.1', message: 'disk full' }, UpdateChip, GeneralSection);
  const check = holdCheck();
  const texts = await told(async () => {
    await click(version());
    await show({ status: 'checking' });
    await pass(1000);
    // The backend names no version then.
    await show({ status: 'error', message: 'offline' });
    await check.end();
    await pass(1000);
  });
  expect(texts).toEqual(['Sprawdzanie aktualizacji…', 'Błąd aktualizacji: offline']);
  expect([answer().textContent, answer().title]).toEqual(['', '']);
  // A retry that finds nothing: the chip goes, and the bar answers.
  expect(await told(() => look({ status: 'current', version: '1.3.0' }))).toEqual(['Masz najnowszą wersję']);
});

it('a look from Settings is told there and not in the bar', async () => {
  await start({ status: 'idle' }, UpdateChip, GeneralSection);
  const button = document.querySelector<HTMLButtonElement>('[data-testid="settings-update-check"]')!;
  const from = (state: UpdateState) => told(async () => {
    const check = holdCheck();
    await click(button);
    await show({ status: 'checking' });
    await show(state);
    await check.end();
    await pass(2000);
  });
  expect(await from({ status: 'current', version: '1.3.0' })).toEqual(['Masz najnowszą wersję']);
  expect(answer().textContent).toBe('');
  expect(await from({ status: 'available', version: '1.3.1' })).toEqual(['Dostępna nowa wersja 1.3.1']);
});

it('the reason of a failed look goes with the answer, also from under the pointer', async () => {
  await start({ status: 'idle' }, TooltipHost);
  const bubble = () => { const tip = document.querySelector<HTMLElement>('[data-testid="tooltip"]')!; return tip.dataset.state ? tip.textContent : null; };
  const point = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })); });
  await look({ status: 'error', message: 'offline' });
  await point(answer());
  await pass(500);
  expect(bubble()).toBe('offline');
  await pass(6000);
  expect([answer().textContent, bubble()]).toEqual(['', null]);
  await point(document.body);
  await look({ status: 'current', version: '1.3.0' });
  await point(answer());
  await pass(1000);
  expect([answer().textContent, answer().title, bubble()]).toEqual(['Masz najnowszą wersję', '', null]);
});

it('toasts end above the bar', () => {
  const bar = document.querySelector<HTMLElement>('[data-testid="statusbar"]')!;
  bar.getBoundingClientRect = () => new DOMRect(0, window.innerHeight - 24, window.innerWidth, 24);
  expect(liftOver(0)).toBe(24);
});
