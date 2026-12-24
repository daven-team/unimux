// @vitest-environment jsdom
// The key browser of Redis where the value lies over the keys: the list by keyboard, and the way back to it.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mount, press, type Mounted } from './helpers/dom';

const keys = ['alpha', 'beta'].map((key) => ({ key, type: 'string', ttlMs: null, length: 1 }));
vi.mock('../src/renderer/src/redis/redisClient', async () => {
  const { create } = await import('zustand');
  return {
    useKeyFocus: create(() => ({})), takeKeyFocus: () => undefined, moveTabToDb: () => undefined, onCarryTab: () => undefined, onForgetTab: () => undefined,
    resultText: () => '', whereText: () => 'local', refOf: () => undefined, withTab: async (_: string, run: (id: string) => unknown) => ({ ok: true, value: await run('s') }),
  };
});
vi.mock('../src/renderer/src/components/redis/RedisValues', () => Object.fromEntries(['HashView', 'ListView', 'SetView', 'StreamView', 'StringView', 'ZsetView'].map((name) => [name, () => null])));

// jsdom has no container queries: this is what the narrow rule of redis.css does.
const NARROW = '.redis-value-pane:not(:has(> .redis-value)) { display: none; } .redis-keys-pane:has(+ .redis-value-pane > .redis-value) { visibility: hidden; }';
let h: any; let Browser: any; let style: HTMLElement; let m: Mounted; let tab = 0;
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
  h = (await import('react')).createElement;
});
beforeEach(async () => {
  style = document.head.appendChild(document.createElement('style'));
  m = await mount(h(Browser, { tabId: `t${++tab}`, sessionId: 's', ref: { kind: 'redis', view: 'keys', connectionId: 'c', db: 0 }, readOnly: false }));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
});
afterEach(async () => { await m.unmount(); style.remove(); });

const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 5)));

it('shows each key the arrows pass while the value has its place beside the list', async () => {
  get('redis-keys-list')!.focus();
  await press(get('redis-keys-list')!, 'ArrowDown');
  expect(get('redis-value-key')!.textContent).toBe('alpha');
  expect(get('redis-value-key')!.title).toBe('alpha');
  expect(document.activeElement).toBe(get('redis-keys-list'));
});

it('opens the value over the list with Enter, and Esc or the close button goes back to the list', async () => {
  style.textContent = NARROW;
  const list = get('redis-keys-list')!;
  list.focus();
  await press(list, 'ArrowDown');
  await press(list, 'ArrowDown');
  expect(get('redis-value-key')).toBeNull();
  await press(list, 'Enter');
  expect(get('redis-value-key')!.textContent).toBe('beta');
  expect(document.activeElement).toBe(get('redis-value-close'));
  await press(get('redis-value-close')!, 'Escape');
  await settle();
  expect(get('redis-value-key')).toBeNull();
  expect(document.activeElement).toBe(list);
  await press(list, 'Enter');
  await act(async () => get('redis-value-close')!.click());
  await settle();
  expect(get('redis-value-key')).toBeNull();
  expect(document.activeElement).toBe(list);
});

it('gives the keyboard back to the list when the key under the value is gone, not when it has another name', async () => {
  style.textContent = NARROW;
  const { keyGone, refreshKey } = await import(/* @vite-ignore */ `${'../src/renderer/src/'}components/redis/RedisKeyBrowser`);
  const list = get('redis-keys-list')!;
  list.focus();
  await press(list, 'ArrowDown');
  await press(list, 'Enter');
  expect(document.activeElement).toBe(get('redis-value-close'));
  info = { ...keys[0], key: 'gamma' };
  await act(async () => keyGone(`t${tab}`, 'alpha', 'gamma'));
  await settle();
  expect(get('redis-value-key')!.textContent).toBe('gamma');
  expect(document.activeElement).toBe(get('redis-value-close'));
  info = null;
  await act(async () => refreshKey(`t${tab}`, 'gamma'));
  await settle();
  expect(get('redis-value-key')).toBeNull();
  expect(document.activeElement).toBe(list);
});

it('has the rules for it', () => {
  const css = readFileSync('src/renderer/src/components/redis/redis.css', 'utf8');
  const narrow = css.slice(css.indexOf('@container redis-view (max-width: 440px)')).split('\n}')[0];
  for (const rule of NARROW.split(/(?<=\}) /)) expect(narrow).toContain(rule);
  expect(narrow).toContain('.redis-value-pane { position: absolute; inset: 0; }');
  expect(css).toMatch(/\n\.redis-browser \{ position: relative;/);
  expect(css).toMatch(/\n\.redis-view \{[^}]*container: redis-view \/ inline-size/);
});
