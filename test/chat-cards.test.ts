// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as text from '../src/renderer/src/agent/chatText';
import { chatWire } from '../src/renderer/src/agent/wire';
import { rowsOf } from '../src/renderer/src/agent/threadModel';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { noticeKey } from '../src/shared/oldNotices';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const openLocalFile = vi.fn();
const confirmTerminalLink = vi.fn();
vi.mock('../src/renderer/src/files', () => ({ openLocalFile, openFile: vi.fn(), showTerminalTabs: vi.fn() }));
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let server: any; let cards: any; let toastRows: any;
let mounted: Mounted | null = null;
const diagnostics = vi.fn(async () => 'report');
const clipboardWrite = vi.fn();

beforeAll(async () => {
  // The primitives follow the language of the document.
  document.documentElement.lang = 'en';
  Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined, chat: { diagnostics, visible: vi.fn(), read: vi.fn() }, clipboardWrite, applyStateEdit: () => new Promise(() => undefined) } });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  React = await import('react');
  server = await import('react-dom/server');
  cards = await import(/* @vite-ignore */ `${src}agent/cards/ChatRowView`);
  ({ toastRows } = await import(/* @vite-ignore */ `${src}ui/Toast`));
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
});
beforeEach(() => { vi.clearAllMocks(); });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const html = (el: unknown) => server.renderToStaticMarkup(el);
let nextId = 0;
const item = (body: object, id = `i${++nextId}`) => ({ kind: 'item', streaming: false, item: { id, turnId: 't:1', startedAt: 1, endedAt: 2, ...body } });
const streaming = (body: object) => { const entry = item(body); return { ...entry, streaming: true, item: { ...entry.item, endedAt: null } }; };
/** One row over the given entries. */
const row = (kind: string, ...entries: any[]) => {
  const ids = entries.map((e, i) => e.item?.id ?? e.id ?? `e${i}`);
  return React.createElement(cards.ChatRowViewForTest, {
    row: { key: `${kind}:${ids[0]}`, kind, entryIds: ids, version: 1 }, entries: Object.fromEntries(entries.map((e, i) => [ids[i], e])), cwd: 'C:/p', threadId: 't',
  });
};
const q = (testId: string) => mounted!.container.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
const command = (more: object = {}) => ({ kind: 'command', command: 'npm test', cwd: 'C:\\p', exitCode: 0, outputTail: 'ok', durationMs: 1200, ...more });
const change = (more: object = {}) => ({ path: 'C:/p/src/x.ts', kind: 'edit', unifiedDiff: '--- a/x.ts\n+++ b/x.ts\n@@ -7,1 +7,1 @@\n-old\n+new\n', stats: { added: 1, removed: 1 }, truncated: false, ...more });

/** Opens the line of a step. */
const open = async (id = `i${nextId}`) => click(q(`chat-step-toggle-${id}`));

describe('chat cards', () => {
  it('names the files the agent shows in a row of its own', () => {
    const media = item({ kind: 'media', items: [{ id: 'm1', name: 'logo.png' }, { id: 'm2', name: 'report.docx' }], caption: 'Both are new' });
    expect(html(row('media', media)).replace(/<[^>]+>/g, '|')).toMatch(/logo\|+\.png.*report\|+\.docx.*Both are new/);
  });

  it('keeps the last 12 lines of a command output until expanded', async () => {
    const out = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    expect(text.tailLines(out, 12)).toEqual({ text: Array.from({ length: 12 }, (_, i) => `line ${28 + i}`).join('\n'), cut: 28 });
    mounted = await mount(row('steps', item(command({ outputTail: `${out}\n` }))));
    expect(mounted.container.querySelector('pre')).toBeNull();
    await open();
    const output = () => mounted!.container.querySelector('pre')!.textContent!.split('\n');
    expect(output()).toHaveLength(12);
    await click(q('chat-output-more'));
    expect(output()).toHaveLength(40);
    expect(q('chat-output-more').getAttribute('aria-expanded')).toBe('true');
    await click(q('chat-output-more'));
    expect(output()).toHaveLength(12);
  });

  it('a file change card draws no diff lines until expanded, also for a 200 KB diff', () => {
    const diff = `--- a/x.ts\n+++ b/x.ts\n@@ -1,1 +1,1 @@\n${'-old\n+new\n'.repeat(20_000)}`;
    const entry = { kind: 'item', streaming: false, item: { id: 'f1', turnId: 't:1', startedAt: 1, endedAt: 2, kind: 'fileChange', changes: [{ path: 'C:/p/x.ts', kind: 'edit', unifiedDiff: diff, stats: { added: 20000, removed: 20000 }, truncated: true }] } };
    const markup = html(React.createElement(cards.FileChangeCardForTest, { entry, cwd: 'C:/p' }));
    expect(markup).toContain('+20000');
    expect(markup).not.toContain('git-diff-line');
    expect(markup).toContain('data-testid="chat-diff-toggle-0"');
  });

  it('every row carries chat-row-<itemId>', () => {
    const entry = { kind: 'item', streaming: false, item: { id: 'c1', turnId: 't:1', startedAt: 1, endedAt: 2, kind: 'command', command: 'npm test', cwd: 'C:/p', exitCode: 1, outputTail: 'boom', durationMs: 1200 } };
    const markup = html(React.createElement(cards.ChatRowViewForTest, { row: { key: 'c1', kind: 'steps', entryIds: ['c1'], version: 1 }, entries: { c1: entry }, cwd: 'C:/p' }));
    expect(markup).toContain('data-testid="chat-row-c1"');
    expect(markup).toContain('data-testid="chat-step-c1"');
    // What it ran stands behind the click, that it failed does not.
    expect(markup).toContain('Ran the tests');
    expect(markup).toContain('error');
    expect(markup).not.toContain('npm test');
  });

  it('shows an agent made in the chat as a small card that opens its chat', async () => {
    const [directory, ui, index] = [await import(/* @vite-ignore */ `${src}agent/agentDirectory`), await import(/* @vite-ignore */ `${src}agent/agentUi`), await import(/* @vite-ignore */ `${src}agent/threadIndex`)];
    directory.setCatalogAgents([{ agentRef: 'unimux:tester', name: 'Tester', provider: 'claude', color: '#a9a4f0', face: 'owl', builtin: false, ready: true }]);
    index.noteThread({ id: 'maker', agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'x', provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false });
    const { useStore } = await import(/* @vite-ignore */ `${src}store`);
    useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'p', projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#fff', tabs: [], activeTabId: null }] } }));
    const made = item({ kind: 'toolCall', server: 'unimux', name: 'agents', inputSummary: '{"action":"create"}', resultSummary: '{"created":true,"agentRef":"unimux:tester"}', isError: false });
    mounted = await mount(React.createElement(cards.ChatRowViewForTest, { row: { key: 'made:m', kind: 'madeAgent', entryIds: ['m'], version: 1 }, entries: { m: made }, cwd: 'C:/p', threadId: 'maker' }));
    expect([q('chat-made-agent').textContent, q('chat-made-agent').querySelector('[data-agent-icon]')!.getAttribute('data-agent-icon')]).toEqual(['TesterOpen', 'owl']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('chat-made-agent-open'));
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'unimux:tester', projectId: 'p' });
    // The chat the list opens too: not the one of a copy, which stands with its first chat.
    const chat = (id: string, more: object) => index.noteThread({ id, agentRef: 'unimux:tester', projectId: 'p', cwd: 'C:/p', title: id, provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, ...more });
    chat('first', {});
    chat('copy', { unread: 1, updatedAt: 9, spawn: { byThreadId: 'first', depth: 1, at: 1 } });
    await click(q('chat-made-agent-open'));
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('first');
  });

  it('names the agent only in a channel, where its answer begins', async () => {
    const [index, directory] = [await import(/* @vite-ignore */ `${src}agent/threadIndex`), await import(/* @vite-ignore */ `${src}agent/agentDirectory`)];
    const thread = { id: 'named', agentRef: 'unimux:rev', projectId: 'p', cwd: 'C:/p', title: 'x', provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, channelId: 'c' };
    directory.setCatalogAgents([{ agentRef: 'unimux:rev', name: 'Reviewer', provider: 'claude', color: '#a9a4f0', face: 'owl', builtin: false, ready: true }]);
    index.noteThread(thread);
    vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId: 'named', events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
    await chatWire().setVisible('named');
    chatWire().push({ seq: 1, threads: [{ threadId: 'named', events: [
      { type: 'userMessage', itemId: 'u1', text: 'hi', attachments: [] },
      { type: 'itemCompleted', item: { id: 'a1', turnId: 't', startedAt: 1, endedAt: 2, kind: 'agentMessage', text: 'one' } },
      { type: 'itemCompleted', item: { id: 'a2', turnId: 't', startedAt: 2, endedAt: 3, kind: 'agentMessage', text: 'two' } },
    ] }] });
    await vi.waitFor(() => expect(rowsOf(chatWire().store('named').get())).toHaveLength(3));
    index.noteThread({ ...thread, id: 'alone', channelId: undefined });
    mounted = await mount(React.createElement(cards.ChatRowViewForTest, { threadId: 'alone', cwd: '', row: { key: 'a', kind: 'assistant', entryIds: ['a'], version: 1, isReply: true }, entries: { a: item({ kind: 'agentMessage', text: 'one' }, 'a') } }));
    expect(q('chat-speaker')).toBeNull();
    await mounted.unmount();
    mounted = await mount(React.createElement('div', null, ...rowsOf(chatWire().store('named').get()).map((row) => React.createElement(cards.ChatRowView, { key: row.key, threadId: 'named', row }))));
    expect([...document.querySelectorAll('[data-testid="chat-speaker"]')].map((el) => [el.closest('[data-testid^="chat-row-"]')!.getAttribute('data-testid'), el.textContent])).toEqual([['chat-row-a1', 'Reviewer']]);
  });

  it('does not draw a card again when only its thread changed', async () => {
    const index = await import(/* @vite-ignore */ `${src}agent/threadIndex`);
    const thread = { id: 'busy', agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'x', provider: 'claude', status: 'working', createdAt: 1, updatedAt: 1, archived: false };
    let tell!: (change: object) => void;
    Object.assign(window.mc, { on: (_channel: string, heard: typeof tell) => { tell = heard; return () => undefined; } });
    Object.assign(window.mc.chat, { list: async () => [thread] });
    await act(async () => index.initThreadIndex());
    vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId: 'busy', events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
    await chatWire().setVisible('busy');
    chatWire().push({ seq: 1, threads: [{ threadId: 'busy', events: ['a1', 'a2'].map((id) => ({ type: 'itemCompleted', item: { id, turnId: 't', startedAt: 1, endedAt: 2, kind: 'agentMessage', text: id } })) }] });
    await vi.waitFor(() => expect(rowsOf(chatWire().store('busy').get())).toHaveLength(2));
    let drawn = 0;
    const row = { ...rowsOf(chatWire().store('busy').get())[1], get kind() { drawn++; return 'assistant'; } };
    mounted = await mount(React.createElement(cards.ChatRowView, { threadId: 'busy', row }));
    expect(drawn).toBeGreaterThan(0);
    drawn = 0;
    await act(async () => tell({ upserts: [{ ...thread, updatedAt: 2, tokens: 500 }], removed: [] }));
    expect(index.getThread('busy').tokens).toBe(500);
    expect(drawn).toBe(0);
  });

  it('shows no error on a step the user refused, only on those that failed', async () => {
    vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId: 'no', events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
    await chatWire().setVisible('no');
    const step = (id: string, body: object) => ({ type: 'itemCompleted', item: { id, turnId: 'no:1', startedAt: 1, endedAt: 2, isError: true, ...body } });
    const ran = (id: string, line: string) => step(id, command({ command: line, exitCode: null }));
    const tool = (id: string) => step(id, { kind: 'toolCall', server: null, name: id, inputSummary: '', resultSummary: null });
    const denied = (requestId: string, kind: string, details: object) => [
      { type: 'approval', request: { requestId, kind, summary: '', details, options: [] } },
      { type: 'approvalDone', requestId, decision: { optionId: 'deny', kind: 'deny', by: 'user' } },
    ];
    chatWire().push({ seq: 1, threads: [{ threadId: 'no', events: [
      { type: 'userMessage', itemId: 'no:1:0', text: 'hi', attachments: [] },
      ran('failed', 'make'), ran('refused', 'rm -rf build'), ...denied('q1', 'command', { command: 'rm -rf build' }),
      tool('Read'), tool('Edit'), ...denied('q2', 'tool', { tool: 'Edit', input: {} }),
      step('brokenAgent', { kind: 'subagent', name: 'Rev', description: '', status: 'failed' }), step('refusedAgent', { kind: 'subagent', name: 'Rev', description: '', status: 'failed', startedAt: 3, endedAt: 4 }),
      ...denied('q3', 'tool', { tool: 'Agent', input: {} }),
      { type: 'turnEnded', turnId: 'no:1', status: { status: 'completed' }, durationMs: 1 },
      // The same command in the next turn, which nobody asked about.
      { type: 'userMessage', itemId: 'no:2:0', text: 'again', attachments: [] },
      ran('later', 'rm -rf build'),
    ] }] } as never);
    const rows = () => rowsOf(chatWire().store('no').get());
    await vi.waitFor(() => expect(rows().at(-1)?.key).toBe('steps:later'));
    mounted = await mount(React.createElement('div', null, ...rows().map((one) => React.createElement(cards.ChatRowView, { key: one.key, threadId: 'no', row: one, expanded: true }))));
    const hasError = (id: string) => !!(q(`chat-step-${id}`)?.querySelector('.chat-step-line__failed') ?? q(`chat-row-${id}`)?.querySelector('.ui-chip--danger'));
    expect(['failed', 'refused', 'later', 'Read', 'Edit', 'brokenAgent', 'refusedAgent'].map(hasError)).toEqual([true, false, true, true, false, true, false]);
    // Nor in what the step opens.
    const steps = [...document.querySelectorAll('.chat-step')];
    expect(steps.map((el) => [el.querySelector('.chat-step__name')!.textContent, el.classList.contains('chat-step--danger'), !!el.querySelector('.ui-badge')])).toEqual([['Read', true, true], ['Edit', false, false]]);
  });

  it('shows no error on a question the user stopped the turn at', async () => {
    vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId: 'stop', events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
    await chatWire().setVisible('stop');
    const call = (id: string, resultSummary: string | null) => ({ type: 'itemCompleted', item: { id, turnId: 'stop:1', startedAt: 1, endedAt: Date.now(), kind: 'toolCall', server: null, name: id, inputSummary: '', resultSummary, isError: true } });
    chatWire().push({ seq: 1, threads: [{ threadId: 'stop', events: [
      { type: 'userMessage', itemId: 'stop:1:0', text: 'hi', attachments: [] },
      call('Read', 'no such file'), call('AskUserQuestion', null),
      { type: 'turnEnded', turnId: 'stop:1', status: { status: 'interrupted' }, durationMs: 1 },
    ] }] } as never);
    const rows = () => rowsOf(chatWire().store('stop').get());
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    mounted = await mount(React.createElement('div', null, ...rows().map((one) => React.createElement(cards.ChatRowView, { key: one.key, threadId: 'stop', row: one, expanded: true }))));
    expect([...document.querySelectorAll('.chat-step')].map((el) => [el.classList.contains('chat-step--danger'), !!el.querySelector('.ui-badge')])).toEqual([[true, true], [false, false]]);
  });

  it('never takes a step that failed for the one the user refused', async () => {
    const { refusedSteps } = await import(/* @vite-ignore */ `${src}agent/cards/stepOutcome`);
    const call = (id: string, name: string, inputSummary = '{}', more: object = {}) => item({ kind: 'toolCall', server: null, name, inputSummary, resultSummary: null, isError: true, ...more }, id);
    const edit = (id: string, more: object = {}) => call(id, 'Edit', 'a.ts', more);
    const answered = (kind: string, details: unknown, outcome: string, summary = '') => ({ kind: 'approval', request: { requestId: 'q', kind, summary, details, options: [] }, outcome: { optionId: 'x', kind: outcome, by: 'user' } });
    const file = (outcome = 'deny') => answered('fileChange', { changes: [change({ path: 'a.ts' })] }, outcome, 'a.ts');
    const tool = (name: string, outcome = 'deny') => answered('tool', { tool: name, input: {} }, outcome);
    const sure = (...entries: unknown[]) => [...refusedSteps(entries)].map((one: any) => one.id);
    const read = call('read', 'Read');
    // Calls of one message: all of them are there before the first request.
    expect(sure(edit('edit'), read, file())).toEqual(['edit']);
    expect(sure(call('db', 'query', '{}', { server: 'db' }), read, tool('mcp__db__query'))).toEqual(['db']);
    expect(sure(call('plan', 'ExitPlanMode'), read, answered('plan', '1. x', 'deny', '1. x'))).toEqual(['plan']);
    // An ACP agent has only the title of the call, a server that asks through Codex only its own name.
    expect(sure(call('acp', 'Edit a.ts'), read, answered('fileChange', { changes: [], paths: [] }, 'deny', 'Edit a.ts'))).toEqual(['acp']);
    expect(sure(call('form', 'query', '{}', { server: 'db' }), read, answered('tool', { server: 'db' }, 'deny', 'Sign in'))).toEqual(['form']);
    // The refused edit has not ended yet.
    expect(sure(item({ kind: 'fileChange', changes: [change({ path: 'a.ts' })] }), read, file())).toEqual([]);
    expect(sure(call('one', 'One'), read, tool('Gone'))).toEqual([]);
    // Two that look the same: one was allowed and failed, or both were refused, or the first had ended before the other began.
    expect(sure(edit('e1'), edit('e2'), file('allowOnce'), file())).toEqual([]);
    expect(sure(edit('e1'), edit('e2'), file(), file())).toEqual(['e1', 'e2']);
    expect(sure(edit('e1'), edit('e2', { startedAt: 3, endedAt: 4 }), file())).toEqual(['e2']);
  });

  it('formats durations and tokens without empty fields', () => {
    expect(text.formatDuration(850)).toBe('850 ms');
    expect(text.formatDuration(12_300)).toBe('12 s');
    expect(text.formatDuration(59_700)).toBe('1 min');
    expect(text.formatDuration(184_000)).toBe('3 min 4 s');
    expect(text.formatDuration(3_780_000)).toBe('1 h 3 min');
    const none = { inputUncached: null, inputCached: null, cacheWrite5m: null, cacheWrite1h: null, output: null, reasoning: null };
    expect(text.formatTokens({ inputUncached: 1200, inputCached: null, cacheWrite5m: null, cacheWrite1h: null, output: 340, reasoning: null })).toBe('1.2k in · 340 out');
    expect(text.formatTokens(none)).toBe('');
    // Cache writes are new input and reasoning is output, as on the Usage page.
    const all = { inputUncached: 1000, inputCached: 8100, cacheWrite5m: 150, cacheWrite1h: 50, output: 300, reasoning: 40 };
    expect(text.formatTokens(all)).toBe('1.2k in · 340 out · 8.1k cached');
    expect(text.formatTokens(all, 'pl').replace(/\u00a0/g, ' ')).toBe('1,2 tys. wejścia · 340 wyjścia · 8,1 tys. z cache');
  });

  it('reads terminal output as plain text', () => {
    expect(text.plainOutput('\x1b[1;31mFAIL\x1b[0m a\r\n10%\r55%\r100%\r\n\x1b]0;title\x07done\r\n\n')).toBe('FAIL a\n100%\ndone');
  });

  it('says a step in one line, and shows how a command ended once it is open, with its folder only when it is another one', async () => {
    mounted = await mount(row('steps', item(command())));
    expect(mounted.container.textContent).toBe('Ran the tests');
    await open();
    expect(q(`chat-step-toggle-i${nextId}`).getAttribute('aria-expanded')).toBe('true');
    expect(mounted.container.textContent).toContain('npm test');
    expect(mounted.container.textContent).toContain('Exit code 0');
    expect(mounted.container.textContent).toContain('1 s');
    expect(q('chat-output-more')).toBeNull();
    expect(mounted.container.textContent).not.toContain('C:\\p');
    await mounted.unmount();
    mounted = await mount(row('steps', item(command({ cwd: 'C:\\p\\api', exitCode: null, outputTail: '' }))));
    await open();
    expect(mounted.container.textContent).toContain('api');
    expect(mounted.container.textContent).not.toContain('Exit code');
    expect(mounted.container.querySelector('pre, .ui-spinner')).toBeNull();
    await mounted.unmount();
    mounted = await mount(row('steps', streaming(command({ exitCode: null, durationMs: null }))));
    // The live line alone says that something moves.
    expect(mounted.container.querySelector('.ui-spinner')).toBeNull();
    await open();
    expect(mounted.container.querySelector('.ui-spinner')).not.toBeNull();
  });

  it('shows less in a small window: a line for each step, the names of the changed files, and only copying', async () => {
    const { CompactChat } = await import(/* @vite-ignore */ `${src}agent/cards/threadContext`);
    const small = (el: unknown) => React.createElement(CompactChat, { value: true }, el);
    mounted = await mount(small(row('steps', item(command(), 'c'), item({ kind: 'fileChange', changes: [change(), change({ path: 'docs\\a.md' })] }, 'f'), item({ kind: 'reasoning', text: '' }, 'r'))));
    expect(['c', 'f', 'r'].map((id) => q(`chat-step-${id}`).textContent)).toEqual(['Ran the tests', 'x.ts, a.md', 'Thought']);
    expect(mounted.container.querySelector('button')).toBeNull();
    await mounted.unmount();
    mounted = await mount(small(row('assistant', item({ kind: 'agentMessage', text: 'Done' }, 'a'))));
    expect([...mounted.container.querySelectorAll('button')].map((el) => (el as HTMLElement).dataset.testid)).toEqual(['chat-row-copy-a']);
  });

  it('draws a diff once asked, keeps it open when the row is drawn again, and opens the file', async () => {
    const entry = item({ kind: 'fileChange', changes: [change(), change({ path: 'docs\\a.md', kind: 'delete' }), change({ path: 'big.bin', kind: 'add', unifiedDiff: '', truncated: true })] });
    mounted = await mount(row('steps', entry));
    expect(mounted.container.textContent).toBe('Changed files: 3');
    await open();
    expect(mounted.container.textContent).toContain('src/x.ts');
    expect(mounted.container.textContent).not.toContain('C:/p');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('chat-diff-toggle-0'));
    expect([...mounted.container.querySelectorAll('.git-diff-line')].map((l) => l.textContent)).toEqual(['@@ -7,1 +7,1 @@', '7-old', '7+new']);
    await mounted.unmount();
    mounted = await mount(row('steps', entry));
    expect(mounted.container.querySelectorAll('.git-diff-line')).toHaveLength(3);
    expect(q('chat-open-file-1')).toBeNull(); // deleted
    expect(q('chat-diff-toggle-2')).toBeNull();
    expect(mounted.container.textContent).toContain('Diff truncated');
    await click(q('chat-open-file-0'));
    await click(q('chat-open-file-2'));
    expect(openLocalFile.mock.calls).toEqual([['C:/p/src/x.ts'], ['C:\\p\\big.bin']]);
  });

  it('draws a long diff in parts', async () => {
    const diff = `@@ -1,1 +1,1 @@\n${'-old\n+new\n'.repeat(20_000)}`;
    mounted = await mount(row('steps', item({ kind: 'fileChange', changes: [change({ unifiedDiff: diff })] })));
    // The one file of a change opens with it.
    await open();
    expect(mounted.container.querySelectorAll('.git-diff-line')).toHaveLength(500);
    expect(mounted.container.textContent).not.toContain('Diff truncated');
    for (const lines of [2000, 3500, 4000]) {
      await click(q('chat-diff-more-0'));
      expect(mounted.container.querySelectorAll('.git-diff-line')).toHaveLength(lines);
    }
    expect(q('chat-diff-more-0')).toBeNull();
    expect(mounted.container.textContent).toContain('Diff truncated');
  });

  it('says each step in a line, a thought by its first words, and opens one at a time', async () => {
    mounted = await mount(row('steps',
      item({ kind: 'reasoning', text: 'Think **hard**\nand long' }, 'r'),
      item({ kind: 'toolCall', server: 'unimux', name: 'grids', inputSummary: '{"op":"list"}', resultSummary: 'no such grid', isError: true }, 'k'),
      item({ kind: 'webSearch', query: 'vite 8', results: [{ title: 'Vite', url: 'https://vite.dev/' }, { title: 'Bad', url: 'javascript:alert(1)' }] }, 'w'),
    ));
    expect(q('chat-step-r').textContent).toBe('Think hard');
    expect(q('chat-step-r').className).toContain('thought');
    expect(q('chat-step-k').textContent).toContain('Used unimux/grids');
    expect(mounted.container.textContent).not.toContain('no such grid');
    await click(q('chat-step-toggle-r'));
    expect(mounted.container.querySelector('strong')?.textContent).toBe('hard');
    await click(q('chat-step-toggle-k'));
    expect(mounted.container.querySelector('.chat-step--danger')?.textContent).toContain('no such grid');
    await click(q('chat-step-toggle-w'));
    const [good, ...others] = mounted.container.querySelectorAll('a');
    expect(others).toHaveLength(0);
    await click(good);
    expect(confirmTerminalLink).toHaveBeenCalledWith('https://vite.dev/');
    expect(await axeViolations(mounted.container)).toEqual([]);
  });

  it('names the state of plan steps and subagents', async () => {
    const plan = item({ kind: 'plan', steps: [{ text: 'one', status: 'done' }, { text: 'two', status: 'inProgress' }, { text: 'three', status: 'pending' }] });
    mounted = await mount(row('plan', plan));
    expect(mounted.container.textContent).toContain('1 of 3');
    expect([...mounted.container.querySelectorAll('li title')].map((t) => t.textContent)).toEqual(['done', 'in progress', 'not started']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await mounted.unmount();
    mounted = await mount(row('subagent', item({ kind: 'subagent', name: 'reviewer', description: 'Check it', status: 'failed' })));
    expect(mounted.container.textContent).toBe('reviewererrorCheck it');
  });

  it('says why a turn failed in one sentence, with the raw words and the diagnostics behind a click', async () => {
    const end = { kind: 'turnEnd', turnId: 't:1', status: { status: 'failed', kind: 'process-exited', message: 'exit 3' }, durationMs: 12_000, usage: null };
    mounted = await mount(row('error', end));
    const button = (label: string) => [...mounted!.container.querySelectorAll('button')].find((el) => el.textContent === label)!;
    expect(mounted.container.textContent).toBe('Agent stopped working.Details');
    await click(button('Details'));
    expect(mounted.container.querySelector('pre')!.textContent).toBe('exit 3');
    await click(button('Copy diagnostics'));
    expect(diagnostics).toHaveBeenCalledWith('t');
    expect(clipboardWrite).toHaveBeenCalledWith('report');
    expect(toastRows().map((r: { text: string }) => r.text)).toEqual(['Copied']);
    diagnostics.mockRejectedValueOnce(new Error('gone'));
    await click(button('Copy diagnostics'));
    expect(toastRows().map((r: { tone: string }) => r.tone)).toEqual(['neutral', 'danger']);
  });

  it('names a model as people say it, and a moment by its day', () => {
    const today = new Date(2026, 11, 25).getTime();
    const stamp = (...at: [number, number, number, number, number]) => text.stampText(new Date(...at).getTime(), today, 'pl');
    expect([stamp(2026, 11, 25, 14, 5), stamp(2026, 11, 24, 9, 30), stamp(2026, 10, 3, 9, 30)]).toEqual(['Dziś 14:05', 'Wczoraj 09:30', '3 listopada 09:30']);
    expect(stamp(2025, 10, 3, 9, 30)).toContain('2025');
  });

  it('says a notice of an earlier build in the words it has now', async () => {
    const key = 'Serwer MCP unimux nie działa, więc {provider} nie może zapytać Cię o zgodę: działania, które jej wymagają, zostaną odrzucone. Uruchom serwer w panelu Zespół AI i zacznij nowy wątek.';
    mounted = await mount(row('notice', { kind: 'notice', id: 'notice:0', level: 'warning', key: noticeKey(key), params: { provider: 'Claude' } }));
    expect(mounted.container.textContent).toBe('I cannot ask for your permission right now, so I refuse everything that needs it. Try in a new chat.');
  });

  it('has the way on beside a message of a group that waits for the end of the pause', async () => {
    const { useStore }: any = await import(/* @vite-ignore */ `${src}store`);
    const automation = vi.fn(async () => undefined);
    Object.assign(window.mc, { automation });
    const setHeld = (paused: boolean) => act(async () => useStore.setState((st: any) => ({ s: { ...st.s, automation: { ...st.s.automation, paused } } })));
    const resume = () => mounted!.container.querySelector('button');
    const notice = (key: string) => row('notice', { kind: 'notice', id: 'notice:0', level: 'info', key, params: {} });
    const WAITS = 'Automatyzacja jest wstrzymana. Ta wiadomość czeka, aż ją wznowisz.';
    const field = document.body.appendChild(document.createElement('textarea'));
    (await import(/* @vite-ignore */ `${src}agent/composerField`)).setComposerField(field);
    await setHeld(true);
    try {
      mounted = await mount(notice(WAITS));
      const said = () => mounted!.container.querySelector('[role="status"]')!.textContent;
      expect([resume()!.textContent, said()]).toEqual(['Resume', '']);
      automation.mockRejectedValueOnce(new Error('no'));
      await act(async () => { resume()!.focus(); resume()!.click(); });
      expect([document.activeElement, said()], 'the pause stays').toEqual([resume(), '']);
      automation.mockClear();
      await act(async () => resume()!.click());
      expect(automation.mock.calls).toEqual([['set_paused', { paused: false }]]);
      expect([document.activeElement, said()]).toEqual([field, 'Automations are running again.']);
      await setHeld(false);
      expect(resume(), 'it goes on').toBeNull();
      expect(mounted.container.textContent).toContain('The message waited until automations were resumed.');
      await mounted.unmount();
      await setHeld(true);
      mounted = await mount(notice('Wiadomość trafiła do: {name}.'));
      expect(resume()).toBeNull();
    } finally {
      await setHeld(false);
      (await import(/* @vite-ignore */ `${src}agent/composerField`)).setComposerField(null);
      field.remove();
    }
  });

  it('shows messages and notices', async () => {
    const user = { kind: 'user', id: 'u1', turnId: 't:1', text: 'Fix <b>it</b>\nplease', attachments: [{ kind: 'path', path: 'src/main.rs', mime: null }], at: 1 };
    mounted = await mount(row('user', user));
    expect(mounted.container.textContent).toBe('Fix <b>it</b>\npleasemain.rs');
    await mounted.unmount();
    mounted = await mount(row('notice', { kind: 'notice', id: 'notice:0', level: 'warning', key: 'Sesja zatrzymana po {minutes} min bezczynności. Następna wiadomość ją wznowi.', params: { minutes: '10' } }));
    expect(mounted.container.textContent).toContain('Session stopped after 10 min idle.');
  });

  it('reads its entries from the store and draws again only for another version', async () => {
    const frames: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
    const message = (body: string): ThreadEvent => ({ type: 'itemCompleted', item: { id: 'a1', turnId: 't:1', startedAt: 1, endedAt: 2, kind: 'agentMessage', text: body } });
    const push = (seq: number, body: string) => { chatWire().push({ seq, threads: [{ threadId: 'live', events: [message(body)] }] }); for (const f of frames.splice(0)) f(); };
    vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId: 'live', events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
    await chatWire().setVisible('live');
    push(1, 'first');
    const at = () => rowsOf(chatWire().store('live').get())[0];
    const old = at();
    mounted = await mount(React.createElement(cards.ChatRowView, { threadId: 'live', row: old }));
    expect(q('chat-row-a1').textContent!.trim()).toBe('first');
    push(2, 'second');
    await mounted.rerender(React.createElement(cards.ChatRowView, { threadId: 'live', row: { ...old } }));
    expect(q('chat-row-a1').textContent!.trim()).toBe('first');
    await mounted.rerender(React.createElement(cards.ChatRowView, { threadId: 'live', row: at() }));
    expect(q('chat-row-a1').textContent!.trim()).toBe('second');
  });
});
