// @vitest-environment jsdom
// What lies over the page of the browser, and the tabs that can be closed. jsdom lays nothing out: each box says its own place.
import { act, createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { mount, press, type Mounted } from './helpers/dom';

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const { floatingOver, floatingRoots, watchFloating } = await load('ui/floating');
const { WindowTabs } = await load('ui/WindowTabs');

type At = [x: number, y: number, width: number, height: number];
const AREA = { x: 100, y: 100, width: 300, height: 400 };
let mounted: Mounted | null = null;

function put(parent: Element, at: At, style = '', className = ''): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText = style;
  el.className = className;
  el.getBoundingClientRect = () => ({ x: at[0], y: at[1], width: at[2], height: at[3], left: at[0], top: at[1], right: at[0] + at[2], bottom: at[1] + at[3] }) as DOMRect;
  parent.append(el);
  return el;
}
function app(): { root: HTMLElement; page: HTMLElement } {
  const root = put(document.body, [0, 0, 1000, 800], '', 'app');
  const frame = put(root, [0, 0, 1000, 800], 'background: white');
  frame.setAttribute('data-under-settings', '');
  return { root, page: put(frame, [100, 100, 300, 400]) };
}
const box = ([x, y, width, height]: At) => ({ x, y, width, height });

afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

it('sees a menu over the page, and neither the frame around it nor a menu beside it', () => {
  const { page } = app();
  put(document.body, [350, 90, 200, 120], 'background: white');
  put(document.body, [600, 90, 200, 120], 'background: white');
  expect(floatingRoots(page)).toHaveLength(2);
  expect(floatingOver(AREA, floatingRoots(page))).toEqual({ boxes: [box([350, 90, 200, 120])], isCovered: false });
});

it('knows a veil from what stands on it', () => {
  const { page } = app();
  const veil = put(document.body, [0, 0, 1000, 800], 'background: rgba(0, 0, 0, 0.4)');
  put(veil, [200, 200, 400, 200], 'background: white');
  expect(floatingOver(AREA, floatingRoots(page))).toEqual({ boxes: [box([200, 200, 400, 200])], isCovered: true });
});

it('looks through a wrapper that paints nothing, one without a box and one of no size', () => {
  const { root, page } = app();
  // jsdom says `currentcolor none` where nothing is set; Chromium says `none`.
  const column = put(root, [0, 0, 1000, 800], 'box-shadow: none');
  put(column, [120, 420, 200, 40], 'background: black');
  const contents = put(document.body, [0, 0, 0, 0], 'display: contents');
  put(contents, [120, 120, 50, 20], 'background: black');
  expect(floatingOver(AREA, floatingRoots(page))).toEqual({ boxes: [box([120, 120, 50, 20]), box([120, 420, 200, 40])], isCovered: false });
});

it('does not count what is not displayed', () => {
  const { page } = app();
  put(document.body, [120, 120, 50, 20], 'background: black; display: none');
  expect(floatingOver(AREA, floatingRoots(page)).boxes).toEqual([]);
});

it('tells of a menu that comes, changes and goes, and of nothing after the end', async () => {
  const { page } = app();
  const heard = vi.fn();
  const stop = watchFloating(page, heard);
  const told = async (change: () => void) => { heard.mockClear(); change(); await Promise.resolve(); return heard.mock.calls.length > 0; };
  let menu!: HTMLElement;
  expect(await told(() => { menu = put(document.body, [120, 120, 50, 20]); })).toBe(true);
  expect(await told(() => { menu.style.left = '5px'; })).toBe(true);
  expect(await told(() => { page.className = 'other'; })).toBe(false);
  expect(await told(() => menu.remove())).toBe(true);
  stop();
  expect(await told(() => { put(document.body, [120, 120, 50, 20]); })).toBe(false);
});

it('closes a tab with its button, the middle button of the mouse and Delete, only where tabs can be closed', async () => {
  const closed = vi.fn();
  const tabs = [{ id: 'a', label: 'A', testId: 'a' }, { id: 'b', label: 'B', testId: 'b' }];
  const props = { value: 'a', tabs, onChange: vi.fn(), ariaLabel: 'Tabs' };
  mounted = await mount(createElement(WindowTabs, { ...props, onClose: closed }));
  const tab = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  await act(async () => { tab('b').parentElement!.querySelector<HTMLElement>('[tabindex="-1"]:not([role="tab"])')!.click(); });
  await act(async () => { tab('a').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 })); });
  await act(async () => { tab('b').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 2 })); });
  await press(tab('a'), 'Delete');
  expect(closed.mock.calls.map(([id]) => id)).toEqual(['b', 'a', 'a']);
  await mounted.unmount();
  mounted = await mount(createElement(WindowTabs, props));
  await press(tab('a'), 'Delete');
  expect(closed).toHaveBeenCalledTimes(3);
  expect(document.querySelectorAll('button')).toHaveLength(2);
});
