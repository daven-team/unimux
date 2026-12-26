// @vitest-environment jsdom
// Pictures and files in the chat: the cards, the viewer, small copies of large pictures and the heights the list counts with.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMedia } from '../src/shared/chatMedia';
import type { ChatRow } from '../src/renderer/src/agent/threadModel';
import { applyEvents, createThreadModel, rowsOf } from '../src/renderer/src/agent/threadModel';
import { estimateRowHeight } from '../src/renderer/src/agent/rowHeights';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/files', () => ({ openLocalFile: vi.fn(), openFile: vi.fn() }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let h: any; let cards: any; let MediaViewerHost: any; let ContextMenuHost: any; let toastRows: any; let clearToasts: any;
let mounted: Mounted | null = null;
const removed = vi.fn();
const listeners: Record<string, (thread: string) => void> = {};
const media = { open: vi.fn(), reveal: vi.fn(), saveAs: vi.fn(), read: vi.fn(), removed };
const clipboardWrite = vi.fn();
const T = '11111111-1111-4111-8111-111111111111';

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: (channel: string, cb: (thread: string) => void) => { listeners[channel] = cb; return () => {}; }, clipboardWrite, chat: { media } } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  h = (await import('react')).createElement;
  cards = await import(/* @vite-ignore */ `${src}agent/cards/ChatRowView`);
  ({ MediaViewerHost } = await import(/* @vite-ignore */ `${src}agent/MediaViewer`));
  ({ ContextMenuHost } = await import(/* @vite-ignore */ `${src}ui/ContextMenu`));
  ({ toastRows, clearToasts } = await import(/* @vite-ignore */ `${src}ui/Toast`));
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
});
beforeEach(() => { vi.clearAllMocks(); removed.mockResolvedValue({ ok: true, removed: {} }); clearToasts(); });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const file = (id: string, more: Partial<ChatMedia> = {}): ChatMedia =>
  ({ id, name: `${id}.pdf`, mime: 'application/pdf', size: 2048, sha256: '0', kind: 'file', origin: 'handedOver', ...more });
const picture = (id: string, more: Partial<ChatMedia> = {}): ChatMedia =>
  file(id, { name: `${id}.png`, mime: 'image/png', kind: 'image', width: 800, height: 600, ...more });
const entryOf = (items: ChatMedia[], caption?: string) => ({ kind: 'item', streaming: false, item: { id: 'i1', turnId: `${T}:1`, startedAt: 1, endedAt: 2, kind: 'media', items, caption } });
const rowEl = (entry: any) => h(cards.ChatRowViewForTest, { threadId: T, cwd: 'C:\\p', row: { key: 'i1', kind: 'media', entryIds: ['i1'], version: 1 }, entries: { i1: entry } });
const show = async (entry: any) => { mounted = await mount(h('div', null, rowEl(entry), h(MediaViewerHost), h(ContextMenuHost))); };
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
const ok = (more: object) => ({ ok: true, ...more });

describe('pictures and files the agent shows', () => {
  it('draws one picture in its own proportions before it is loaded', async () => {
    await show(entryOf([picture('a', { width: 1600, height: 900 })], 'The new page'));
    const tile = q('chat-media-a');
    expect(tile.parentElement!.style.width).toBe('480px');
    expect(tile.parentElement!.style.aspectRatio).toBe('480 / 270');
    expect(tile.querySelector('img')!.getAttribute('src')).toBe(`http://unimux-media.localhost/${T}/a`);
    expect(tile.getAttribute('aria-label')).toBe('a.png, from the agent');
    expect(mounted!.container.querySelector('figcaption')!.textContent).toBe('The new page');
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('gives a very narrow and a very flat picture the box the list counts with', async () => {
    for (const [width, height, box] of [[390, 4000, [48, 360]], [8000, 100, [480, 48]], [6000, 40, [480, 48]]] as const) {
      const one = picture('a', { width, height });
      await show(entryOf([one]));
      const { style } = q('chat-media-a').parentElement!;
      expect([style.width, style.aspectRatio]).toEqual([`${box[0]}px`, box.join(' / ')]);
      expect(estimateRowHeight({ kind: 'media', media: [one] }, 800)).toBe(box[1] + 12);
      await mounted!.unmount();
    }
    mounted = null;
  });

  it('shows eight of nine pictures and how many more there are', async () => {
    await show(entryOf(Array.from({ length: 9 }, (_, i) => picture(`p${i}`))));
    expect(mounted!.container.querySelectorAll('img')).toHaveLength(8);
    expect(q('chat-media-p7').textContent).toBe('+1');
    expect(q('chat-media-p7').getAttribute('aria-label')).toContain('and 1 more');
    expect(q('chat-media-p6').textContent).toBe('');
  });

  it('opens, shows and saves a file, and says when that was a copy', async () => {
    await show(entryOf([file('r', { name: 'report.final.docx', sourcePath: 'C:\\p\\report.final.docx' })]));
    const line = q('chat-media-r');
    expect(line.textContent).toContain('report.final.docx');
    expect(line.textContent).toContain('2 KB');
    media.open.mockResolvedValue(ok({ isCopy: true, revealed: false }));
    await click(q('chat-media-open-r'));
    expect(media.open).toHaveBeenCalledWith(T, 'r');
    expect(line.textContent).toContain('copy from the chat');
    media.open.mockResolvedValue(ok({ isCopy: false, revealed: true }));
    await click(q('chat-media-open-r'));
    expect(toastRows().map((t: any) => t.text)).toEqual([expect.stringContaining('Opened the copy'), expect.stringContaining('only showed it')]);
    media.reveal.mockResolvedValue({ ok: false, code: 'refused', key: 'Tego pliku już nie ma.' });
    await click(q('chat-media-reveal-r'));
    expect(toastRows().at(-1)).toMatchObject({ tone: 'danger', text: 'This file is no longer there.' });
    media.saveAs.mockResolvedValue(ok({ saved: false }));
    await click(q('chat-media-menu-r'));
    await click(q('chat-media-menu-save'));
    expect(media.saveAs).toHaveBeenCalledWith(T, 'r');
    await click(q('chat-media-menu-r'));
    await click(q('chat-media-menu-path'));
    expect(clipboardWrite).toHaveBeenCalledWith('C:\\p\\report.final.docx');
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('says when a picture is gone and when it only cannot be drawn', async () => {
    media.read.mockImplementation(async (_owner, id) => (id === 'gone' ? { ok: false, code: 'refused', key: 'Tego pliku już nie ma.' } : ok({ data: new Uint8Array([1]) })));
    await show(entryOf([picture('gone'), picture('half')]));
    const fail = (id: string) => act(async () => { q(id).querySelector('img')!.dispatchEvent(new Event('error')); });
    await fail('chat-media-gone');
    await fail('chat-media-half');
    expect(q('chat-media-gone').textContent).toContain('This file is no longer there.');
    expect(q('chat-media-half').textContent).toContain('This picture could not be shown.');
    await click(q('chat-media-half'));
    await fail('chat-viewer-stage');
    expect(q('chat-viewer-stage').textContent).toBe('This picture could not be shown.');
  });

  it('draws a very large one only in the viewer', async () => {
    await show(entryOf([picture('a'), picture('big', { width: 7000, height: 7000 })]));
    expect(q('chat-media-big').querySelector('img')).toBeNull();
    expect(q('chat-media-big').textContent).toContain('Large picture');
    await click(q('chat-media-big'));
    expect(q('chat-viewer-stage').querySelector('img')!.getAttribute('src')).toBe(`http://unimux-media.localhost/${T}/big`);
    expect(media.read).not.toHaveBeenCalled();
  });
});

describe('the viewer', () => {
  const shownName = () => q('chat-viewer-title').textContent;
  const zoom = () => q('chat-viewer-stage').querySelector('img')!.style.getPropertyValue('--zoom');
  const key = (name: string, init?: KeyboardEventInit) => press(document.activeElement!, name, init);

  it('goes through the pictures by keyboard and gives the focus back', async () => {
    await show(entryOf([picture('a'), file('f'), picture('b', { width: 10, height: 20 }), picture('c')]));
    q('chat-media-b').focus();
    await click(q('chat-media-b'));
    expect([shownName(), q('chat-viewer-foot').textContent]).toEqual(['b.png', expect.stringContaining('2 of 3 · 10 × 20 · 2 KB')]);
    expect(await axeViolations(q('chat-viewer'))).toEqual([]);
    await key('ArrowRight');
    expect(shownName()).toBe('c.png');
    await key('ArrowRight');
    expect(shownName()).toBe('a.png');
    await key('End');
    await key('ArrowLeft');
    expect(shownName()).toBe('b.png');
    await key('+');
    await key('+');
    expect(zoom()).toBe('2.25');
    await key('-');
    expect(zoom()).toBe('1.5');
    await key('+', { ctrlKey: true });
    await key('0');
    expect(zoom()).toBe('1');
    await key('+');
    await key('Home');
    expect([shownName(), zoom()]).toEqual(['a.png', '1']);
    await click(q('chat-viewer-reveal'));
    expect(media.reveal).toHaveBeenCalledWith(T, 'a');
    await key('Escape');
    expect(q('chat-viewer')).toBeNull();
    expect(document.activeElement).toBe(q('chat-media-b'));
  });

  it('says that a picture was deleted, also one the page had loaded', async () => {
    await show(entryOf([picture('a'), picture('b')]));
    await click(q('chat-media-a'));
    expect(q('chat-viewer-stage').querySelector('img')).not.toBeNull();
    const now = async (gone: object) => {
      removed.mockResolvedValue({ ok: true, removed: gone });
      await act(async () => listeners['chat:mediaRemoved'](T));
    };
    await now({ a: 'user', b: 'space' });
    expect([q('chat-viewer-stage').querySelector('img'), q('chat-viewer-stage').textContent]).toEqual([null, 'This file was deleted from the chat.']);
    await key('ArrowRight');
    expect([q('chat-viewer-stage').querySelector('img'), q('chat-viewer-stage').textContent]).toEqual([null, 'This file was removed to free up space.']);
    await now({});
    expect(q('chat-viewer-stage').querySelector('img')).not.toBeNull();
  });

  it('stays open when the list drops the row', async () => {
    await show(entryOf([picture('a')]));
    await click(q('chat-media-a'));
    await mounted!.rerender(h('div', null, null, h(MediaViewerHost), h(ContextMenuHost)));
    expect(shownName()).toBe('a.png');
  });
});

describe('small copies of large pictures', () => {
  it('unpacks one at a time and none the user scrolled past', async () => {
    const open: string[] = [];
    const finish: (() => void)[] = [];
    media.read.mockImplementation(async () => ok({ data: new Uint8Array([1]) }));
    vi.stubGlobal('createImageBitmap', () => new Promise((resolve) => {
      open.push('open');
      finish.push(() => resolve({ width: 3000, height: 2000, close: () => open.pop() }));
    }));
    let made = 0;
    const canvases: HTMLCanvasElement[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) { canvases.push(this); return { drawImage() {} } as any; });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob()));
    Object.assign(URL, { createObjectURL: () => `blob:${++made}`, revokeObjectURL: vi.fn() });
    const { readUrl } = await import(/* @vite-ignore */ `${src}agent/mediaThumb`);
    const big = (id: string) => readUrl({ thread: T }, picture(id, { width: 3000, height: 2000 }));
    const [one, two, three] = [big('1'), big('2'), big('3')];
    two.url.catch(() => {});
    two.done();
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    expect(open).toHaveLength(1);
    finish.shift()!();
    expect(await one.url).toBe('blob:1');
    await expect(two.url).rejects.toThrow();
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    expect(open).toHaveLength(1);
    finish.shift()!();
    expect(await three.url).toBe('blob:2');
    expect([canvases[0].width, canvases[0].height]).toEqual([960, 640]);
    expect(await big('1').url).toBe('blob:1');
    expect(media.read.mock.calls.map((c) => c[1])).toEqual(['1', '3']);
  });
});

describe('the message of the user', () => {
  const user = (attachments: object[]) => ({ kind: 'user', id: 'i1', turnId: null, text: 'Look', attachments, at: 1 });
  it('has its pictures as tiles, and names where nothing is kept', async () => {
    await show(user([{ kind: 'image', path: '', mime: 'image/png', media: picture('a', { origin: 'user' }) }, { kind: 'image', path: 'C:\\x\\old.png', mime: 'image/png' }]));
    expect(q('chat-media-a').querySelector('img')).not.toBeNull();
    expect(q('chat-media-a').getAttribute('aria-label')).toBe('a.png');
    expect(mounted!.container.querySelector('.chat-user__files')!.textContent).toBe('old.png');
  });
});

describe('row heights', () => {
  const height = (kind: ChatRow['kind'], items: ChatMedia[], width = 800) => estimateRowHeight({ kind, media: items }, width);
  it('come from the sizes of the pictures', () => {
    expect(height('media', [picture('a', { width: 1600, height: 900 })])).toBe(270 + 12);
    expect(height('media', [picture('a', { width: 1600, height: 900 })], 240)).toBe(135 + 12);
    expect(height('media', [picture('a', { width: 16, height: 16 })])).toBe(48 + 12);
    const nine = Array.from({ length: 9 }, (_, i) => picture(`${i}`));
    expect(height('media', nine)).toBe(2 * 160 + 8 + 12);
    expect(height('media', nine, 208)).toBe(4 * 100 + 3 * 8 + 12);
    expect(height('media', [file('f'), file('g')])).toBe(98 + 12);
    // One that waits for a click has a box or a line of its own.
    expect(height('media', [picture('a', { width: 6000, height: 4000 })])).toBe(120 + 12);
    expect(height('assistant', [picture('a', { width: 6000, height: 4000 })])).toBe(96 + 48 + 8);
    expect(height('user', [picture('a')])).toBe(56 + 96);
    expect(height('assistant', [picture('a', { width: 400, height: 300 })])).toBe(96 + 300 + 8);
  });

  it('know the pictures of every row', () => {
    const item = (id: string, body: object) => ({ type: 'itemCompleted', item: { id, turnId: 't:1', startedAt: 1, endedAt: 2, ...body } });
    const call = (id: string, items: ChatMedia[]) => item(id, { kind: 'toolCall', server: null, name: 'x', inputSummary: '', resultSummary: null, isError: false, media: items });
    const model = applyEvents(createThreadModel('t'), [
      item('m', { kind: 'media', items: [file('f')] }), item('a', { kind: 'agentMessage', text: 'x' }), call('1', [picture('p')]), call('2', [picture('q')]),
    ] as any, { visible: true });
    expect(rowsOf(model).map((row) => row.media?.map((m) => m.id))).toEqual([['f'], undefined, ['p', 'q']]);
  });
});

describe('pictures that came after their message', () => {
  const [a, b] = ['![a](a.png)', '![b](b.png)'];
  const answer = (id: string, src?: string) => picture(id, { origin: 'answer', src });
  const item = (id: string, turnId: string, body: object) => ({ type: 'itemCompleted', item: { id, turnId, startedAt: 1, endedAt: 2, ...body } });
  const message = item('m', 't:1', { kind: 'agentMessage', text: `${a} and ${b}`, media: [answer('1', a)] });
  const end = { type: 'turnEnded', turnId: 't:1', status: { status: 'completed' }, durationMs: 1 };
  const fold = (model: any, ...events: object[]) => applyEvents(model, events as any, { visible: true });
  const rows = (model: any) => rowsOf(model).map((row) => [row.key, row.media?.map((m) => m.id)]);

  it('are drawn in it, not once more under it', async () => {
    const before = fold(createThreadModel('t'), message, end);
    const after = fold(before, item('late', 't:1', { kind: 'media', items: [answer('2', b)] }));
    expect(rows(after)).toEqual([['m', ['1', '2']]]);
    const [row] = rowsOf(after);
    expect(row.version).not.toBe(rowsOf(before)[0].version);
    mounted = await mount(h(cards.ChatRowViewForTest, { threadId: T, cwd: '', row, entries: Object.fromEntries(after.entries) }));
    expect(mounted.container.querySelectorAll('img')).toHaveLength(2);
    expect(mounted.container.textContent).not.toContain('could not be shown');
  });

  it('have a row where no message draws them', () => {
    const late = item('late', 't:1', { kind: 'media', items: [answer('2', b)] });
    expect(rows(fold(createThreadModel('t'), late))).toEqual([['late', ['2']]]);
    const files = item('files', 't:1', { kind: 'media', items: [answer('3')] });
    const other = item('other', 't:2', { kind: 'media', items: [answer('4', b)] });
    expect(rows(fold(createThreadModel('t'), message, files, other))).toEqual([['m', ['1']], ['files', ['3']], ['other', ['4']]]);
  });
});
