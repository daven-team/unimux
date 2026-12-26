// @vitest-environment jsdom
// The pictures in the results of commands and tools.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatMedia } from '../src/shared/chatMedia';
import { estimateRowHeight } from '../src/renderer/src/agent/rowHeights';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/files', () => ({ openLocalFile: vi.fn(), openFile: vi.fn() }));

const src = '../src/renderer/src/';
let h: any; let cards: any; let MediaViewerHost: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => {}, chat: { media: { removed: async () => ({ ok: true, removed: {} }) } } } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  h = (await import('react')).createElement;
  cards = await import(/* @vite-ignore */ `${src}agent/cards/ChatRowView`);
  ({ MediaViewerHost } = await import(/* @vite-ignore */ `${src}agent/MediaViewer`));
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const pictures = (from: string, count: number): ChatMedia[] => Array.from({ length: count }, (_, i) => ({
  id: `${from}${i}`, name: `${from}${i}.png`, mime: 'image/png', size: 2048, sha256: '0', kind: 'image', origin: 'toolResult', width: 800, height: 600,
}));
const huge: ChatMedia = { ...pictures('huge', 1)[0], id: 'huge', kind: 'file' };
const item = (id: string, body: object) => ({ kind: 'item', streaming: false, item: { id, turnId: 't:1', startedAt: 1, endedAt: 2, ...body } });
const call = (id: string, media?: ChatMedia[]) => item(id, { kind: 'toolCall', server: null, name: 'shot', inputSummary: '', resultSummary: 'done', isError: false, media });
const command = (media: ChatMedia[]) => item('c', { kind: 'command', command: 'plot', cwd: '', exitCode: 0, outputTail: '', durationMs: 1, media });

async function show(kind: string, entries: Record<string, any>): Promise<void> {
  const row = { key: 'r', kind, entryIds: Object.keys(entries), version: 1 };
  mounted = await mount(h('div', null, h(cards.ChatRowViewForTest, { threadId: 't', cwd: 'C:\\p', row, entries }), h(MediaViewerHost)));
}
const shown = () => [...mounted!.container.querySelectorAll('img')].map((img) => img.getAttribute('src')!.split('/').pop());
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

describe('pictures of steps', () => {
  it('shows those of each step under its line, a few and the number of the others', async () => {
    await show('steps', { a: call('a', pictures('a', 3)), b: call('b', pictures('b', 6)), c: call('c') });
    expect(shown()).toEqual(['a0', 'a1', 'a2', 'b0', 'b1', 'b2', 'b3']);
    expect(q('chat-media-b3').textContent).toBe('+2');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    // Open, the step shows them once.
    await click(q('chat-step-toggle-a'));
    expect(shown()).toEqual(['a0', 'a1', 'a2', 'b0', 'b1', 'b2', 'b3']);
  });

  it('opens the viewer with all of them', async () => {
    await show('steps', { a: call('a', pictures('a', 9)) });
    await click(q('chat-media-a3'));
    expect(q('chat-viewer').textContent).toContain('a3.png');
    expect(q('chat-viewer').textContent).toContain('4 of 9');
  });

  it('shows those of a command below its output, and one that is too large to draw as a file', async () => {
    await show('steps', { c: command([...pictures('c', 1), huge]) });
    await click(q('chat-step-toggle-c'));
    expect(shown()).toEqual(['c0']);
    expect(q('chat-media-huge').textContent).toContain('huge0.png');
    // Its card has no space of its own: the tiles would touch the border, and a focused one would be cut.
    const rule = /^(.*\.chat-step__pictures) \{[^}]*padding: var\(--space-4\) var\(--space-5\)/m.exec(readFileSync('src/renderer/src/agent/cards/cards.css', 'utf8'));
    expect(mounted!.container.querySelectorAll(rule![1])).toHaveLength(1);
  });

  it('counts with their height before they are drawn', () => {
    const height = (media: ChatMedia[]) => estimateRowHeight({ kind: 'steps', media }, 800) - estimateRowHeight({ kind: 'steps' }, 800);
    expect(height(pictures('a', 1))).toBe(64 + 8);
    expect(height(pictures('a', 9))).toBe(64 + 8);
    expect(height([huge])).toBe(50 + 8);
  });
});
