// @vitest-environment jsdom
// The key browser of Redis with its value in the right panel: the list by keyboard, and the way back to it.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mount, press, type Mounted } from './helpers/dom';

const keys = ['alpha', 'beta'].map((key) => ({ key, type: 'string', ttlMs: null, length: 1 }));
vi.mock('../src/renderer/src/redis/redisClient', async () => {
  const { create } = await import('zustand');
  return {
    useRedisStore: create(() => ({ tabSessions: {}, sessions: {} })), tabSessionState: () => undefined, openRedisTab: vi.fn(), viewLabel: (v: string) => v, onCarryTab: () => undefined, onForgetTab: () => undefined,
    resultText: () => '', whereText: () => 'local', refOf: () => ({ connectionId: 'c', db: 0 }), withTab: async (_: string, run: (id: string) => unknown) => ({ ok: true, value: await run('s') }),
  };
});
vi.mock('../src/renderer/src/components/redis/RedisValues', async () => {
  const { createElement } = await import('react');
  const View = ({ expiry }: { expiry: unknown }) => createElement('div', null, createElement('button', { className: 'is-out-of-sight' }), expiry as never);
  return Object.fromEntries(['HashView', 'ListView', 'SetView', 'StreamView', 'StringView', 'ZsetView'].map((name) => [name, View]));
});

/** No room for the panel beside the list. */
const narrow = () => act(async () => right.useRightPanel.setState({ available: 700 }));
let h: any; let Browser: any; let RedisTabContext: any; let right: any; let RightPanel: any; let store: any; let files: any; let m: Mounted; let n = 0;
const tab = { kind: 'redis', view: 'keys', connectionId: 'c', db: 0 };
/** What Redis knows of a key when it is read again. */
let info: any = null;
beforeAll(async () => {
  const db = { redis: { scan: () => ({ keys, cursor: '0' }), databases: () => ({ count: 1, dbs: [] }), keyInfo: () => [info] } };
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined, db, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
  // The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the import.
  const base = '../src/renderer/src/';
  Browser = (await import(/* @vite-ignore */ `${base}components/redis/RedisKeyBrowser`)).default;
  ({ RedisTabContext } = await import(/* @vite-ignore */ `${base}components/redis/common`));
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  files = await import(/* @vite-ignore */ `${base}files`);
  right = await import(/* @vite-ignore */ `${base}shell/rightPanelStore`);
  ({ RightPanel } = await import(/* @vite-ignore */ `${base}shell/RightPanel`));
});
beforeEach(async () => {
  const id = `t${++n}`;
  store.update((s: any) => ({ ...s, libraryOpen: false }));
  files.useFileStore.setState({ documents: [{ id, name: 'local', projectId: '', redis: {} }], activeFileId: id });
  right.useRightPanel.setState({ available: 1400, tab: null });
  m = await mount(h('div', null,
    h('div', { 'data-under-panel': '' }, h(RedisTabContext.Provider, { value: { tabId: id, tab } }, h(Browser, { tabId: id, sessionId: 's', ref: tab, readOnly: false }))),
    h(RightPanel)));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
});
afterEach(async () => { await m.unmount(); });

const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const real = HTMLElement.prototype.focus;
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 5)));

it('shows each key the arrows pass while the value has its place beside the list', async () => {
  get('redis-keys-list')!.focus();
  await press(get('redis-keys-list')!, 'ArrowDown');
  expect(get('right-panel-title')!.textContent).toBe('alpha');
  expect(get('right-panel-title')!.title).toBe('alpha');
  expect(document.activeElement).toBe(get('redis-keys-list'));
  // The name stands once, in the head of the panel.
  expect(get('right-panel')!.textContent!.split('alpha')).toHaveLength(2);
});

it('goes into the value with Enter although the first button of it is not displayed', async () => {
  // What a browser does with an element that a container query hides; jsdom knows no such queries.
  const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
    if (!this.matches('.is-out-of-sight')) real.call(this, options);
  });
  const list = get('redis-keys-list')!;
  list.focus();
  await press(list, 'ArrowDown');
  await press(list, 'Enter');
  await settle();
  expect(document.activeElement!.closest('.right-panel__content')).not.toBeNull();
  focus.mockRestore();
  await press(document.activeElement!, 'Escape');
  await settle();
  expect([get('right-panel-title'), document.activeElement]).toEqual([null, list]);
});

it('opens the value over the list with Enter, and Esc or the close button goes back to the list', async () => {
  await narrow();
  const list = get('redis-keys-list')!;
  list.focus();
  await press(list, 'ArrowDown');
  await press(list, 'ArrowDown');
  expect(get('right-panel-title')).toBeNull();
  await press(list, 'Enter');
  expect(get('right-panel-title')!.textContent).toBe('beta');
  await settle();
  expect(document.activeElement!.closest('.right-panel')).not.toBeNull();
  await press(document.activeElement!, 'Escape');
  await settle();
  expect(get('right-panel-title')).toBeNull();
  expect(document.activeElement).toBe(list);
  await press(list, 'Enter');
  await act(async () => get('right-panel-close')!.click());
  await settle();
  expect(get('right-panel-title')).toBeNull();
  expect(document.activeElement).toBe(list);
});

it('gives the keyboard back to the list when the key under the value is gone, not when it has another name', async () => {
  await narrow();
  const { keyGone, refreshKey } = await import(/* @vite-ignore */ `${'../src/renderer/src/'}components/redis/RedisKeyBrowser`);
  const list = get('redis-keys-list')!;
  list.focus();
  await press(list, 'ArrowDown');
  await press(list, 'Enter');
  await settle();
  expect(document.activeElement!.closest('.right-panel')).not.toBeNull();
  info = { ...keys[0], key: 'gamma' };
  await act(async () => keyGone(`t${n}`, 'alpha', 'gamma'));
  await settle();
  expect(get('right-panel-title')!.textContent).toBe('gamma');
  await settle();
  expect(document.activeElement!.closest('.right-panel')).not.toBeNull();
  info = null;
  await act(async () => refreshKey(`t${n}`, 'gamma'));
  await settle();
  expect(get('right-panel-title')).toBeNull();
  expect(document.activeElement).toBe(list);
});
