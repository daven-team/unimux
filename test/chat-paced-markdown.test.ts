// @vitest-environment jsdom
// How often the open block of a streaming message is drawn. The clock stands still but for what a draw is said to take.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

let clock = 0;
/** How long one draw takes. */
let cost = 0;
let draws = 0;
vi.mock('../src/renderer/src/components/markdown', async (load) => {
  const real = await load<{ renderMarkdown: (...args: unknown[]) => string }>();
  return { ...real, renderMarkdown: (...args: unknown[]) => { draws++; clock += cost; return real.renderMarkdown(...args); } };
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let AssistantMarkdown: any; let h: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => {}, chat: { media: { removed: async () => ({ ok: true, removed: {} }) } } } });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  ({ AssistantMarkdown } = await import(/* @vite-ignore */ `${src}agent/AssistantMarkdown`));
  h = (await import('react')).createElement;
});
beforeEach(() => {
  [clock, cost, draws] = [1000, 0, 0];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A large block. */
const list = (items: number) => Array.from({ length: items }, (_, i) => `- item ${i} ${'x'.repeat(2000)}`).join('\n');
const show = async (text: string, streaming = true) => {
  const el = h(AssistantMarkdown, { text, streaming });
  if (mounted) await mounted.rerender(el); else mounted = await mount(el);
};
/** `early`: the timers come this much before the clock says so. */
const pass = (ms: number, early = 0) => act(async () => { clock += ms - early; vi.advanceTimersByTime(ms); });
const items = () => mounted!.container.querySelectorAll('li').length;

it('draws a block that is quick to draw with every piece of text', async () => {
  cost = 5;
  for (let n = 1; n <= 10; n++) {
    await show(list(n));
    expect(items()).toBe(n);
  }
  expect(draws).toBe(10);
});

it('draws a short block with every piece of text, however busy the computer is', async () => {
  cost = 60;
  for (const text of ['One', 'One two', 'One two three']) {
    await show(text);
    expect(mounted!.container.textContent!.trim()).toBe(text);
  }
});

it('lets the pieces of a slow block wait for each other, and draws the newest text of all', async () => {
  cost = 60;
  await show(list(1));
  for (let n = 2; n <= 10; n++) {
    await pass(16);
    await show(list(n));
    expect(items()).toBe(1);
  }
  await pass(40);
  expect([items(), draws]).toEqual([10, 2]);
  // Nothing new came: nothing is drawn again.
  await pass(5000);
  expect(draws).toBe(2);
});

it('draws the last piece also when its timer comes a moment too soon', async () => {
  cost = 60;
  await show(list(1));
  await show(list(2));
  await pass(180, 0.4);
  await pass(1);
  expect(items()).toBe(2);
});

it('draws the whole message at once at its end, and nothing older after it', async () => {
  cost = 60;
  await show(list(3));
  await show(list(4));
  await show(`${list(5)}\n\nThe *end*`, false);
  const end = mounted!.container.querySelector('.chat-markdown')!.innerHTML;
  expect([items(), mounted!.container.querySelector('em')?.textContent]).toEqual([5, 'end']);
  await pass(5000);
  expect(mounted!.container.querySelector('.chat-markdown')!.innerHTML).toBe(end);
  await mounted!.unmount();
  mounted = null;
  await show(`${list(5)}\n\nThe *end*`, false);
  expect(mounted!.container.querySelector('.chat-markdown')!.innerHTML).toBe(end);
});

it('waits 400 ms at most, and not at all for another text', async () => {
  cost = 2000;
  await show(list(1));
  await show(list(2));
  await pass(399);
  expect(items()).toBe(1);
  await pass(1);
  expect(items()).toBe(2);
  await show('Something else');
  expect(mounted!.container.textContent).toContain('Something else');
});
