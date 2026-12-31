// @vitest-environment jsdom
// The message list over a made-up layout: jsdom has none, so sizes and positions are computed here from the rendered rows.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ChatRow } from '../src/renderer/src/agent/threadModel';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let MessageList: any; let h: any;

const PADDING = 24;
let viewport = 600;
let width = 800;
let rowPx: (key: string) => number;
let frames: Array<() => void> = [];
let onResize: () => void = () => {};
const read = vi.fn();

const isScroll = (el: Element) => el.classList.contains('chat-list__scroll');
const px = (el: Element): number => (el.classList.contains('chat-list__row') ? rowPx(el.firstElementChild!.getAttribute('data-row') ?? '') : parseFloat((el as HTMLElement).style.height));
const total = (rows: Element): number => [...rows.children].reduce((sum, el) => sum + px(el), 0);
const tops = new WeakMap<Element, number>();
const topOf = (el: Element): number => Math.max(0, Math.min(tops.get(el) ?? 0, el.scrollHeight - viewport));

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => {}, chat: { read, visible: vi.fn(), media: { removed: async () => ({ ok: true, removed: {} }) } } } });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { onResize = cb; }
    observe() {} unobserve() {} disconnect() {}
  });
  const define = (name: string, get: (el: Element) => number, set?: (el: Element, value: number) => void) => Object.defineProperty(HTMLElement.prototype, name, {
    configurable: true, get(this: Element) { return get(this); }, set(this: Element, value: number) { set?.(this, value); },
  });
  define('clientHeight', (el) => (isScroll(el) ? viewport : 0));
  define('clientWidth', () => width);
  define('scrollHeight', (el) => (isScroll(el) ? Math.max(viewport, PADDING + total(el.firstElementChild!)) : 0));
  // As in a browser, a position past the end is the end, also once the list is longer.
  define('scrollTop', topOf, (el, value) => { tops.set(el, value); tops.set(el, topOf(el)); });
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (isScroll(this)) return new DOMRect(0, 0, width, viewport);
    if (this.classList.contains('chat-list__rows')) return new DOMRect(0, PADDING - topOf(this.parentElement!), width, total(this));
    let top = this.parentElement!.getBoundingClientRect().top;
    for (let el = this.previousElementSibling; el; el = el.previousElementSibling) top += px(el);
    return new DOMRect(0, top, width, px(this));
  };
  ({ MessageList } = await import(/* @vite-ignore */ `${src}agent/MessageList`));
  h = (await import('react')).createElement;
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
});

const message = (id: string, text = id): ThreadEvent => ({ type: 'itemCompleted', item: { id, turnId: 't:1', startedAt: 1, endedAt: 2, kind: 'agentMessage', text } });
const step = (id: string): ThreadEvent => ({ type: 'itemCompleted', item: { id, turnId: 't:1', startedAt: 1, endedAt: 2, kind: 'reasoning', text: id } });
const pageOf = (threadId: string, ids: string[], firstSeq: number, cursor: string | null, wireSeq?: number) => ({
  ok: true, page: { threadId, events: ids.map((id, i) => ({ seq: firstSeq + i, at: 1, event: message(id) })), cursor, hasOlder: cursor !== null, wireSeq },
});
const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

let mounted: Mounted;
let seq = 100;
let nextThread = 0;
let thread = '';
const renderRow = vi.fn((row: ChatRow) => h('p', { 'data-row': row.key }, row.key));

const box = () => mounted.container.querySelector('[data-testid="chat-list"]') as HTMLElement;
const button = () => mounted.container.querySelector('[data-testid="chat-new-messages"]') as HTMLButtonElement | null;
const drawn = () => [...mounted.container.querySelectorAll('[data-row]')].map((el) => el.getAttribute('data-row')!);
const at = (key: string) => mounted.container.querySelector(`[data-row="${key}"]`)!.parentElement!.getBoundingClientRect().top;
/** The first row in view and where its top is. */
const reading = () => {
  const key = drawn().find((k) => at(k) + rowPx(k) > 0)!;
  return { key, top: at(key) };
};
const atEnd = () => box().scrollTop === box().scrollHeight - viewport;
const scrollTo = (top: number) => act(async () => { box().scrollTop = top; box().dispatchEvent(new Event('scroll', { bubbles: true })); });
const stream = (...events: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId: thread, events }] });
  for (const frame of frames.splice(0)) frame();
});
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
const held = () => chatWire().store(thread).get();
const open = async (first: object) => {
  read.mockResolvedValueOnce(first);
  await chatWire().setVisible(thread);
  mounted = await mount(h(MessageList, { threadId: thread, renderRow }));
};

beforeEach(() => {
  viewport = 600; width = 800; frames = []; rowPx = () => 100;
  thread = `t${++nextThread}`;
  read.mockReset().mockResolvedValue({ ok: false, code: 'failed' });
  renderRow.mockClear();
});
afterEach(async () => { await mounted.unmount(); });

describe('MessageList', () => {
  it('keeps the chat when one message cannot be drawn', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(window.mc, { reportError: vi.fn() });
    renderRow.mockImplementation((row: ChatRow) => { if (row.key === 'a1') throw new Error('too deep'); return h('p', { 'data-row': row.key }, row.key); });
    rowPx = (key) => (key ? 100 : 40);
    try {
      await open(pageOf(thread, ids('a', 3), 1, null));
      expect(drawn()).toEqual(['a0', 'a2']);
      expect(mounted.container.querySelectorAll('.chat-list__row')[1].querySelector('button')).not.toBeNull();
    } finally {
      renderRow.mockImplementation((row: ChatRow) => h('p', { 'data-row': row.key }, row.key));
      log.mockRestore();
    }
  });

  it('opens at the end and draws only the rows around the view', async () => {
    await open(pageOf(thread, ids('a', 200), 1, null));
    expect(atEnd()).toBe(true);
    expect(drawn()).toContain('a199');
    expect(drawn().length).toBeLessThanOrEqual(14);
    expect(box().getAttribute('role')).toBe('log');
    expect(box().getAttribute('aria-live')).toBe('polite');
    expect(button()).toBeNull();
    expect(await axeViolations(mounted.container)).toEqual([]);
  });

  it('follows the end while a long message streams and draws no other row again', async () => {
    await open(pageOf(thread, ids('a', 50), 1, null));
    let height = 100;
    rowPx = (key) => (key === 'live' ? height : 100);
    await stream(message('live', 'x'));
    height = 5000;
    await stream(message('live', 'xx'));
    expect(atEnd()).toBe(true);
    renderRow.mockClear();
    height = 5020;
    await stream(message('live', 'xxx'));
    expect(atEnd()).toBe(true);
    expect(renderRow.mock.calls.map(([row]) => row.key)).toEqual(['live']);
  });

  it('stays at the row being read and counts what arrives below it', async () => {
    await open(pageOf(thread, ids('a', 200), 1, null));
    await scrollTo(9030);
    const before = reading();
    await stream(message('b0'), message('b1'));
    await stream(message('b2'));
    expect(reading()).toEqual(before);
    expect(button()?.textContent).toContain('3');
    await act(async () => { button()!.click(); });
    expect(atEnd()).toBe(true);
    expect(button()).toBeNull();
    expect(drawn()).toContain('b2');
    await stream(message('b3'));
    expect(atEnd()).toBe(true);
  });

  it('goes to a message the user jumps to, reads what is missing up to it and marks it', async () => {
    const { revealItem } = await import(/* @vite-ignore */ `${src}agent/message/reveal`);
    await open(pageOf(thread, ids('c', 100), 300, 'older'));
    read.mockResolvedValueOnce(pageOf(thread, ids('b', 100), 200, 'oldest')).mockResolvedValueOnce(pageOf(thread, ids('a', 100), 100, null));
    await act(async () => { await revealItem(thread, 'a50'); });
    await settle();
    expect(at('a50')).toBe(48);
    expect(mounted.container.querySelector('.is-revealed [data-row]')!.getAttribute('data-row')).toBe('a50');
    expect(document.activeElement).toBe(box());
    // It stays there whatever comes, and the same jump works again from elsewhere.
    await stream(message('d0'));
    expect(at('a50')).toBe(48);
    await scrollTo(0);
    await act(async () => { await revealItem(thread, 'a50'); });
    expect(at('a50')).toBe(48);
    await act(async () => { await revealItem(thread, 'gone'); });
    expect(at('a50')).toBe(48);
  });

  it('opens the steps of the turn it jumps into', async () => {
    const { revealItem } = await import(/* @vite-ignore */ `${src}agent/message/reveal`);
    const events = [step('s1'), step('s2'), message('a1'), { type: 'turnEnded', turnId: 't:1', status: { status: 'completed' }, durationMs: 5 } as const];
    await open({ ok: true, page: { threadId: thread, events: events.map((event, i) => ({ seq: i + 1, at: 1, event })), cursor: null, hasOlder: false } });
    const before = drawn();
    await act(async () => { await revealItem(thread, 's2'); });
    expect(drawn()).not.toEqual(before);
    expect(mounted.container.querySelector('.is-revealed [data-row]')!.getAttribute('data-row')).toBe('steps:s1');
    // Which turns are open is known to the whole window.
    (await import(/* @vite-ignore */ `${src}agent/turnFolds`)).setTurnOpen('t:1', false);
  });

  it('is not pulled back by streamed text when the user scrolls up a few pixels', async () => {
    await open(pageOf(thread, ids('a', 50), 1, null));
    const end = at('a49');
    await scrollTo(box().scrollTop - 5);
    await stream(message('b0'));
    expect(at('a49')).toBe(end + 5);
    expect(button()).not.toBeNull();
    await scrollTo(box().scrollHeight);
    expect(button()).toBeNull();
  });

  it('reads older messages near the top and keeps the reading position', async () => {
    await open(pageOf(thread, ids('a', 100), 1000, 'c1'));
    expect(read).toHaveBeenCalledTimes(1);
    let answer: (page: object) => void = () => {};
    read.mockReturnValueOnce(new Promise((done) => { answer = done; }));
    await scrollTo(350);
    expect(read).toHaveBeenCalledTimes(2);
    const before = reading();
    // The new rows are higher than estimated.
    rowPx = (key) => (key.startsWith('o') ? 333 : 100);
    await act(async () => { answer(pageOf(thread, ids('o', 80), 100, null)); });
    expect(box().scrollTop).toBeGreaterThan(7000);
    expect(reading()).toEqual(before);
    // Rows that come into view get their real height: only the scrolled distance moves the rows.
    const top = at(before.key);
    await scrollTo(box().scrollTop - 200);
    expect(at(before.key)).toBe(top + 200);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('reads older pages until the view is full, and does not repeat a read that failed', async () => {
    read.mockResolvedValueOnce(pageOf(thread, ids('a', 3), 1000, 'c1'))
      .mockResolvedValueOnce(pageOf(thread, ids('b', 3), 900, 'c2'))
      .mockResolvedValueOnce(pageOf(thread, ids('c', 9), 800, 'c3'));
    await chatWire().setVisible(thread);
    mounted = await mount(h(MessageList, { threadId: thread, renderRow }));
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    expect(read.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'c1', 'c2']);
    expect(atEnd()).toBe(true);
    await scrollTo(300);
    expect(read).toHaveBeenCalledTimes(4);
    await stream(message('d0'));
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('holds at most 300 messages while it follows its end, also after an older page filled the view', async () => {
    read.mockResolvedValueOnce(pageOf(thread, ids('a', 3), 1000, 'c1')).mockResolvedValueOnce(pageOf(thread, ids('b', 30), 900, 'c2'));
    await chatWire().setVisible(thread);
    mounted = await mount(h(MessageList, { threadId: thread, renderRow }));
    await settle();
    expect(held().order).toHaveLength(33);
    let most = 0;
    const stop = chatWire().store(thread).subscribe(() => { most = Math.max(most, held().order.length); });
    for (let i = 0; i < 40; i++) await stream(...ids(`s${i}-`, 10).map((id) => message(id)));
    stop();
    expect(most).toBe(300);
    expect(atEnd()).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('trims at its end also while an older page is still being read', async () => {
    read.mockResolvedValueOnce(pageOf(thread, ids('a', 3), 1000, 'c1')).mockReturnValueOnce(new Promise(() => {}));
    await chatWire().setVisible(thread);
    mounted = await mount(h(MessageList, { threadId: thread, renderRow }));
    await stream(...ids('s', 500).map((id) => message(id)));
    expect(held().order).toHaveLength(300);
    expect(atEnd()).toBe(true);
  });

  // Consecutive steps of a turn are one short row, so no number of them fills the view. A list trimmed at a notice holds
  // a little less than 300 entries.
  it('reads up to the message that began the turn which runs, however many steps it has', async () => {
    const events = [{ type: 'userMessage', itemId: 't:1:0', text: 'go', attachments: [] } as ThreadEvent, ...ids('c', 500).map(step)];
    read.mockImplementation(async (_id: string, cursor: string | null) => {
      const to = cursor === null ? events.length : Number(cursor);
      const from = Math.max(0, to - 100);
      return { ok: true, page: { threadId: thread, events: events.slice(from, to).map((event, i) => ({ seq: from + i, at: 1, event })), cursor: from > 0 ? String(from) : null, hasOlder: from > 0 } };
    });
    await chatWire().setVisible(thread);
    mounted = await mount(h(MessageList, { threadId: thread, renderRow }));
    await settle();
    expect(drawn()).toEqual(['t:1:0']);
    expect(atEnd()).toBe(true);
  });

  it.each([['steps', false], ['steps and notices', true]])('stops reading pages of nothing but %s until the user goes up', async (_, notices) => {
    const PAGE = 200;
    rowPx = () => 36;
    read.mockImplementation(async (_id: string, cursor: string | null) => {
      if (read.mock.calls.length > 40) return { ok: false, code: 'failed' }; // endless reads fail the test, not hang it
      const n = cursor === null ? 20 : Number(cursor);
      const events = ids(`p${n}-`, PAGE).map((id, i) => ({
        seq: n * PAGE + i, at: 1,
        // The turn is over, and its beginning is far above.
        event: cursor === null && i === PAGE - 1 ? { type: 'turnEnded', turnId: 't:1', status: { status: 'completed' }, durationMs: 5 } : notices && i === PAGE / 2 ? { type: 'notice', level: 'info', key: 'x', params: {} } : step(id),
      }));
      return { ok: true, page: { threadId: thread, events, cursor: String(n - 1), hasOlder: true } };
    });
    await chatWire().setVisible(thread);
    mounted = await mount(h(MessageList, { threadId: thread, renderRow }));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(held().order).toHaveLength(notices ? 299 : 300);
    // The event of a position the list set itself, and more messages.
    await scrollTo(box().scrollTop);
    await stream(step('s0'));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);

    const before = held().order.length;
    await act(async () => { box().dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true })); });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { box().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); });
    await settle();
    expect(read).toHaveBeenCalledTimes(3);
    expect(held().order.length).toBeGreaterThan(before);
    await press(box(), 'PageUp');
    await settle();
    expect(read).toHaveBeenCalledTimes(4);
    expect(held().order.length).toBeGreaterThan(before + PAGE);
    expect(held().hasNewer).toBe(false);
  });

  it('lays out again when a card changes its size or the list gets another width', async () => {
    await open(pageOf(thread, ids('a', 200), 1, null));
    await scrollTo(9030);
    const before = reading();
    const above = drawn()[0];
    rowPx = (key) => (key === above ? 900 : 100);
    await act(async () => { onResize(); });
    expect(reading()).toEqual(before);
    width = 500;
    rowPx = () => 180;
    await act(async () => { onResize(); });
    expect(reading()).toEqual(before);
    expect(drawn().length).toBeLessThanOrEqual(17);
  });

  /** Scrolls up through older pages until the newest messages (`a...`) are dropped. */
  const browseBack = async () => {
    await open(pageOf(thread, ids('a', 300), 1000, 'c0'));
    for (const [i, name] of ['o', 'p', 'q'].entries()) {
      read.mockResolvedValueOnce(pageOf(thread, ids(name, 300), 700 - i * 300, `c${i + 1}`));
      await scrollTo(0);
    }
    expect(chatWire().store(thread).get()).toMatchObject({ hasNewer: true });
    await scrollTo(5000);
  };

  it('goes on reading where the dropped newer messages come back, without calling them new', async () => {
    await browseBack();
    let answer: (page: object) => void = () => {};
    read.mockReturnValueOnce(new Promise((done) => { answer = done; }));
    await scrollTo(box().scrollHeight);
    expect(read).toHaveBeenLastCalledWith(thread, null);
    const before = reading();
    expect(before.key).toMatch(/^o/);
    await act(async () => { answer(pageOf(thread, ids('a', 300), 1000, 'c0')); });
    expect(chatWire().store(thread).get()).toMatchObject({ hasNewer: false });
    expect(reading()).toEqual(before);
    expect(atEnd()).toBe(false);
    expect(button()).toBeNull();
    // At the real end the older messages go and the list follows again.
    await scrollTo(box().scrollHeight);
    expect(chatWire().store(thread).get().order).toHaveLength(300);
    expect(atEnd()).toBe(true);
    await stream(message('b0'));
    expect(atEnd()).toBe(true);
    expect(drawn()).toContain('b0');
  });

  it('starts at the top of the newest page when the messages between were not read', async () => {
    await browseBack();
    read.mockResolvedValueOnce(pageOf(thread, ids('z', 50), 9000, null));
    await scrollTo(box().scrollHeight);
    expect(reading()).toEqual({ key: 'z0', top: PADDING });
    expect(button()).toBeNull();
  });

  it('goes to the bottom at once after a while in the background', async () => {
    await open(pageOf(thread, ids('a', 30), 1, null));
    viewport = 0;
    await act(async () => { onResize(); });
    await stream(message('b0'));
    viewport = 600;
    await act(async () => { onResize(); });
    expect(atEnd()).toBe(true);
    expect(drawn()).toContain('b0');
  });

  it('shows the message whose session starts below the others, once', async () => {
    await open(pageOf(thread, ids('a', 3), 1, null));
    const starting = () => mounted.container.querySelector('[data-testid="chat-starting"]');
    expect(starting()).toBeNull();
    await stream({ type: 'starting', message: { id: 'q', text: 'fix it', attachments: [], createdAt: 1 } });
    expect(starting()!.textContent).toBe('fix it');
    // Its picture is one of this thread already.
    const media = { id: 'p1', name: 'a.png', mime: 'image/png', size: 1, sha256: 'x', kind: 'image' as const, origin: 'user' as const, width: 9, height: 9 };
    await stream({ type: 'starting', message: { id: 'q', text: 'fix it', attachments: [{ kind: 'image', path: '', mime: null, media }], createdAt: 1 } });
    expect(starting()!.querySelector('img')!.getAttribute('src')).toMatch(/\/t\d+\/p1$/);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await stream(
      { type: 'turnStarted', turnId: 't:2', origin: 'user' }, { type: 'userMessage', itemId: 't:2:0', text: 'fix it', attachments: [] }, { type: 'starting', message: null },
    );
    expect(starting()).toBeNull();
    expect(drawn()).toEqual(['a0', 'a1', 'a2', 't:2:0']);
  });

  describe('a turn that ends', () => {
    /** Of its own in every test: what was opened stays so. */
    const turn = () => `${thread}:9`;
    const command = (id: string): ThreadEvent => ({ type: 'itemCompleted', item: { id, turnId: turn(), startedAt: 1, endedAt: 2, kind: 'command', command: id, cwd: '', exitCode: 0, outputTail: '', durationMs: 1 } });
    const end = (): ThreadEvent => ({ type: 'turnEnded', turnId: turn(), status: { status: 'completed' }, durationMs: 5 });
    const answer = (): ThreadEvent => ({ type: 'itemCompleted', item: { id: 'answer', turnId: turn(), startedAt: 1, endedAt: 2, kind: 'agentMessage', text: 'done' } });
    const says = (id: string): ThreadEvent => ({ type: 'itemCompleted', item: { id, turnId: turn(), startedAt: 1, endedAt: 2, kind: 'agentMessage', text: id } });
    /** Steps with a word of the agent after each: every step is a row of its own. */
    const pairs = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => [command(`c${from + i}`), says(`m${from + i}`)]).flat();
    /** The session went away first, so nothing runs whose live line had the steps. */
    const gone: ThreadEvent = { type: 'sessionEnded', reason: 'exit' };
    const run = async (threadRow = renderRow, events = [...pairs(0, 20), answer(), gone]) => {
      read.mockResolvedValueOnce(pageOf(thread, ids('a', 30), 1, null));
      await chatWire().setVisible(thread);
      mounted = await mount(h(MessageList, { threadId: thread, renderRow: threadRow }));
      await stream(...events);
    };

    it('folds its steps while the list is at its end', async () => {
      await run();
      await stream(end());
      expect(drawn().slice(-3)).toEqual(['m18', 'm19', 'answer']);
      expect(drawn().filter((key) => key.startsWith('steps:'))).toEqual([]);
      expect(atEnd()).toBe(true);
      expect(button()).toBeNull();
    });

    it('takes nothing away from the user who reads its steps', async () => {
      await run();
      await scrollTo(4610);
      const before = { ...reading(), drawn: drawn() };
      expect(before.key).toMatch(/^steps:c/);
      await stream(end());
      expect({ ...reading(), drawn: drawn() }).toEqual(before);
      await stream(message('b0'));
      expect(reading()).toMatchObject({ key: before.key, top: before.top });
      expect(button()?.textContent).toContain('1');
    });

    it('keeps what the user opened at the end of the list, and where the focus is', async () => {
      const opened = (key: string, attrs: object) => vi.fn((row: ChatRow) => h('p', { 'data-row': row.key }, row.key === key ? h('button', attrs, 'x') : row.key));
      await run(opened('steps:c19', { 'aria-expanded': true }) as never);
      expect(atEnd()).toBe(true);
      const before = drawn();
      await stream(end());
      expect(drawn()).toEqual(expect.arrayContaining(before.filter((key) => /^steps:c1[89]$/.test(key))));
      expect(atEnd()).toBe(true);
      await mounted.unmount();

      thread = `t${++nextThread}`;
      await run(opened('steps:c19', { id: 'here' }) as never);
      const button = mounted.container.querySelector<HTMLElement>('#here')!;
      button.focus();
      await stream(end());
      expect(document.activeElement).toBe(button);
    });

    it('folds when only something above the view is open', async () => {
      const row = vi.fn((r: ChatRow) => h('p', { 'data-row': r.key }, r.key === 'steps:c17' ? h('button', { 'aria-expanded': true }, 'x') : r.key));
      await run(row as never);
      expect(drawn()).toContain('steps:c17');
      expect(at('steps:c17') + 100).toBeLessThanOrEqual(0);
      await stream(end());
      expect(drawn()).not.toContain('steps:c19');
    });

    it('stays at the answer when an older page brings more steps of the turn', async () => {
      const page = (events: ThreadEvent[], firstSeq: number, cursor: string | null) => ({ ok: true, page: { threadId: thread, events: events.map((event, i) => ({ seq: firstSeq + i, at: 1, event })), cursor, hasOlder: cursor !== null } });
      await open(page([...pairs(70, 100), end()], 1000, 'c1'));
      expect(held().order[0]).toBe('c70');
      let bring: (page: object) => void = () => {};
      read.mockReturnValueOnce(new Promise((done) => { bring = done; }));
      await scrollTo(PADDING + 10);
      expect(reading().key).toBe(`work:${turn()}`);
      const place = at('m70');
      await act(async () => { bring(page(pairs(0, 70), 100, null)); });
      expect(held().order[0]).toBe('c0');
      expect(at('m70')).toBe(place);
      expect(reading().key).toBe('m69');
    });

    it('stays where the user reads when a subagent of an earlier turn ends', async () => {
      const sub = (isDone: boolean): ThreadEvent => ({ type: isDone ? 'itemCompleted' : 'itemStarted', item: { id: 'sub', turnId: turn(), startedAt: 1, endedAt: isDone ? 2 : null, kind: 'subagent', name: 'Rev', description: '', status: isDone ? 'done' : 'running' } });
      read.mockResolvedValueOnce(pageOf(thread, ids('a', 30), 1, null));
      await chatWire().setVisible(thread);
      mounted = await mount(h(MessageList, { threadId: thread, renderRow }));
      await stream(command('c0'), ...ids('w', 20).map((id) => message(id)), sub(false), ...ids('v', 20).map((id) => message(id)), end());
      await scrollTo(PADDING + 4900);
      await scrollTo(box().scrollTop + at('sub') + 30);
      const before = reading();
      expect(before.key).toBe('sub');
      await stream(sub(true));
      expect(reading()).toEqual(before);
    });

    it('folds under a user who reads older messages, and calls nothing of it new', async () => {
      await run();
      await scrollTo(1030);
      const before = reading();
      await stream(end());
      expect(reading()).toEqual(before);
      expect(button()).toBeNull();
      await scrollTo(box().scrollHeight);
      expect(drawn()).toContain('answer');
      expect(drawn().filter((key) => key.startsWith('steps:'))).toEqual([]);
    });

    it('leads up to the older messages above a turn of more steps than the list holds at its end', async () => {
      const page = (events: ThreadEvent[], firstSeq: number, cursor: string | null) => ({ ok: true, page: { threadId: thread, events: events.map((event, i) => ({ seq: firstSeq + i, at: 1, event })), cursor, hasOlder: cursor !== null } });
      await open(page([...ids('c', 320).map(command), answer(), end()], 1000, 'c1'));
      await settle();
      expect(held().order).toHaveLength(300);
      // Trimmed at its end, so it reads from the newest page again.
      read.mockResolvedValueOnce(page([...ids('c', 320).map(command), answer(), end()], 1000, 'c1')).mockResolvedValueOnce(page(ids('o', 80).map((id) => message(id)), 100, null));
      const up = () => act(async () => { box().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true })); await new Promise((done) => setTimeout(done, 20)); });
      const scrollEvent = () => act(async () => { box().dispatchEvent(new Event('scroll', { bubbles: true })); });
      await up();
      await scrollEvent();
      await up();
      await scrollEvent();
      // The older rows turn out lower than they were at first.
      rowPx = (key) => (key.startsWith('o') ? 90 : 100);
      await act(async () => { onResize(); });
      await scrollEvent();
      expect(held().order[0]).toBe('o0');
      expect(drawn()).toContain('o79');
      expect(atEnd()).toBe(true);
      // The user goes on up, and then all the way down, where the list follows its end again.
      await scrollTo(box().scrollTop - 500);
      expect(held().order[0]).toBe('o0');
      await scrollTo(box().scrollHeight);
      expect(held().order).toHaveLength(300);
    });

    describe('after the way up above a turn that fits into the view', () => {
      const wheel = (deltaY: number) => act(async () => { box().dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true })); await new Promise((done) => setTimeout(done, 20)); });
      const asks = (n: number): ThreadEvent => ({ type: 'userMessage', itemId: `${thread}:${n}:0`, text: 'next', attachments: [] });
      beforeEach(async () => {
        const page = (events: ThreadEvent[], firstSeq: number, cursor: string | null) => ({ ok: true, page: { threadId: thread, events: events.map((event, i) => ({ seq: firstSeq + i, at: 1, event })), cursor, hasOlder: cursor !== null } });
        const newest = page([...ids('c', 320).map(command), answer(), end()], 1000, 'c1');
        await open(newest);
        await settle();
        read.mockResolvedValueOnce(newest).mockResolvedValueOnce(page(ids('o', 80).map((id) => message(id)), 100, null));
        await wheel(-120);
        await wheel(-120);
        expect(held().order[0]).toBe('o0');
        await act(async () => { box().dispatchEvent(new Event('scroll', { bubbles: true })); });
      });

      it('shows what comes next, and keeps the older messages until the user scrolls', async () => {
        await stream(asks(10));
        expect(drawn()).toContain(`${thread}:10:0`);
        expect(atEnd()).toBe(true);
        let height = 100;
        rowPx = (key) => (key === 'live' ? height : 100);
        for (height of [100, 900, 1500]) {
          await stream(message('live', `x${height}`));
          await act(async () => { box().dispatchEvent(new Event('scroll', { bubbles: true })); });
          expect(atEnd()).toBe(true);
        }
        expect(button()).toBeNull();
        expect(held().order[0]).toBe('o0');
        await scrollTo(box().scrollTop - 200);
        const before = reading();
        await stream(message('b0'));
        expect(reading()).toEqual(before);
        expect(button()?.textContent).toContain('(1)');
      });

      it('stays at the end also when the content below gets shorter', async () => {
        await scrollTo(box().scrollTop - 100);
        await stream(message('b0'));
        expect(atEnd()).toBe(false);
        rowPx = (key) => (key.startsWith('o') ? 100 : 20);
        await act(async () => { onResize(); });
        await act(async () => { box().dispatchEvent(new Event('scroll', { bubbles: true })); });
        expect(atEnd()).toBe(true);
        await stream(message('b1'));
        expect(atEnd()).toBe(true);
        expect(button()).toBeNull();
      });

      it.each([['the wheel', () => wheel(120)], ['the End key', () => press(box(), 'End')]])('follows its end again with %s', async (_, down) => {
        await down();
        expect(held().order).toHaveLength(300);
        await stream(asks(10), message('b0'));
        expect(atEnd()).toBe(true);
        expect(held().order).toHaveLength(300);
      });

      it('drops the older messages once much more came', async () => {
        for (let i = 0; i < 8; i++) await stream(...ids(`n${i}-`, 50).map((id) => message(id)));
        expect(held().order).toHaveLength(300);
        expect(held().hasNewer).toBe(false);
        expect(atEnd()).toBe(true);
      });
    });

    it('never counts steps as new messages', async () => {
      await open(pageOf(thread, ids('a', 30), 1, null));
      await scrollTo(1030);
      await stream(...ids('c', 12).map(command));
      expect(button()).toBeNull();
      await stream(answer(), end());
      expect(button()?.textContent).toContain('(1)');
      await stream(message('b0'));
      expect(button()?.textContent).toContain('(2)');
    });

    describe('while it still runs', () => {
      const begin = (): ThreadEvent => ({ type: 'turnStarted', turnId: turn(), origin: 'user' });
      const live = () => mounted.container.querySelector('[data-testid="chat-live-toggle"]') as HTMLElement;
      const steps = () => drawn().filter((key) => key.startsWith('steps:'));
      beforeEach(async () => {
        const { setTurnOpen } = await import(/* @vite-ignore */ `${src}agent/turnFolds`);
        const { noteThread } = await import(/* @vite-ignore */ `${src}agent/threadIndex`);
        noteThread({ id: thread, agentRef: 'builtin:claude', projectId: 'p', cwd: '', title: '', provider: 'claude', status: 'working', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false });
        await act(async () => { setTurnOpen(turn(), false); });
      });

      it('keeps the steps behind the live line, which shows them above itself with the end in sight', async () => {
        rowPx = (key) => (key.startsWith('steps:') ? 4000 : 100);
        await run(renderRow, [begin(), says('m'), ...ids('c', 40).map(command)]);
        expect(steps()).toEqual([]);
        expect(drawn().at(-1)).toBe('m');
        await act(async () => { live().click(); });
        expect(steps()).toEqual(['steps:c0']);
        expect(atEnd()).toBe(true);
        // What comes next goes on at the end.
        await stream(command('c40'), says('n'));
        expect([drawn().at(-1), atEnd()]).toEqual(['n', true]);
        await act(async () => { live().click(); });
        expect([steps(), atEnd()]).toEqual([[], true]);
      });

      it('moves nothing under a user who reads while it goes on and ends', async () => {
        await run(renderRow, [begin(), ...pairs(0, 20)]);
        await scrollTo(3730);
        const before = reading();
        expect(before.key).toMatch(/^m/);
        await stream(command('c30'), command('c31'));
        expect(reading()).toEqual(before);
        expect(button()).toBeNull();
        await stream(end());
        expect(reading()).toEqual(before);
        // Its row stands above now, where the answer begins.
        await scrollTo(PADDING + 2900);
        expect(drawn()).toContain(`work:${turn()}`);
      });

      it('leaves the focus at the steps when the live line goes', async () => {
        const row = (r: ChatRow) => h('p', { 'data-row': r.key }, r.work ? h('button', { id: 'work' }, 'x') : r.key);
        await run(row as never, [begin(), ...ids('c', 4).map(command)]);
        await act(async () => { live().focus(); });
        await stream(answer(), end());
        expect(document.activeElement?.id).toBe('work');
      });

      it('leaves the steps the user opened open after its end', async () => {
        await run(renderRow, [begin(), ...ids('c', 4).map(command)]);
        await act(async () => { live().click(); });
        await stream(answer(), end());
        expect(drawn().slice(-3)).toEqual([`work:${turn()}`, 'steps:c0', 'answer']);
      });
    });

    it('keeps the row where it was clicked, and follows the end again once it is closed', async () => {
      const { setTurnOpen } = await import(/* @vite-ignore */ `${src}agent/turnFolds`);
      const folds = vi.fn((row: ChatRow) => h('p', { 'data-row': row.key }, row.work
        ? h('button', { className: 'chat-work__toggle', onClick: () => setTurnOpen(turn(), !row.work!.isOpen) }, row.key) : row.key));
      const toggle = () => act(async () => { (mounted.container.querySelector('.chat-work__toggle') as HTMLElement).click(); });
      await act(async () => { setTurnOpen(turn(), false); });
      // However long the steps are.
      rowPx = (key) => (key.startsWith('steps:') ? 4000 : 100);
      await run(folds as never, [...ids('c', 40).map(command), answer()]);
      await stream(end());
      const place = at(`work:${turn()}`);
      await toggle();
      expect(at(`work:${turn()}`)).toBe(place);
      expect(drawn()).toContain('steps:c0');
      expect(atEnd()).toBe(false);
      await toggle();
      expect(drawn()).not.toContain('steps:c0');
      expect(atEnd()).toBe(true);
      await stream(message('b0'));
      expect(atEnd()).toBe(true);
      expect(button()).toBeNull();
    });
  });
});
