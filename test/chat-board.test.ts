// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { boardSections, heldState } from '../src/renderer/src/agent/boardSections';
import { applyEvents, createThreadModel } from '../src/renderer/src/agent/threadModel';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

const thread = (id: string, o: Record<string, unknown> = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', provider: 'claude', title: id, status: 'idle', archived: false, unread: 0, needsYou: false, updatedAt: 10, createdAt: 1, ...o }) as any;
const cell = (cellId: string, o: Record<string, unknown> = {}) => ({ cellId, projectId: 'p', tabId: 't', title: cellId, agent: true, status: 'idle', wait: undefined, queued: 0, updatedAt: 10, ...o }) as any;
const idsOf = (s: ReturnType<typeof boardSections>) => (k: keyof typeof s) => s[k].map((e: any) => e.threadId ?? e.cellId);

describe('threads board', () => {
  it('sorts threads and CLI cells into the five sections', () => {
    const s = boardSections({
      now: 100,
      threads: [thread('ask', { needsYou: true }), thread('run', { status: 'working' }), thread('new', { unread: 2 }), thread('old'), thread('gone', { archived: true })],
      cells: [
        cell('q', { status: 'waiting', wait: { kind: 'question', since: 5 } }),
        cell('w', { status: 'working' }),
        cell('lim', { status: 'waiting', wait: { kind: 'limit', since: 5, seenAt: 6 }, updatedAt: -Infinity }),
        cell('fin', { status: 'waiting', wait: { kind: 'done', since: 7 } }),
        cell('sh', { agent: false, status: 'working' }),
      ],
    });
    const ids = idsOf(s);
    expect(ids('needsYou').sort()).toEqual(['ask', 'q']);
    expect(ids('working').sort()).toEqual(['run', 'w']);
    expect(ids('waiting')).toEqual(['lim']);
    expect(ids('unread').sort()).toEqual(['fin', 'new']);
    expect(ids('done')).toEqual(['old']);
  });

  it('takes the first section that fits, the newest entry first', () => {
    const ids = idsOf(boardSections({
      now: 100,
      threads: [thread('both', { needsYou: true, status: 'working', unread: 3 }), thread('bad', { status: 'error', updatedAt: 20 }), thread('up', { status: 'resuming', unread: 1 })],
      cells: [
        cell('crash', { status: 'exited', wait: { kind: 'failed', since: 30 }, updatedAt: 30 }),
        cell('seenCrash', { status: 'exited', wait: { kind: 'failed', since: 30, seenAt: 31 }, updatedAt: 30 }),
        cell('stopped', { status: 'waiting', wait: { kind: 'interrupted', since: 5 } }),
      ],
    }));
    expect(ids('needsYou')).toEqual(['crash', 'bad', 'both']);
    expect(ids('working')).toEqual(['up']);
    expect(ids('unread')).toEqual(['stopped']);
    expect(ids('done')).toEqual(['seenCrash']);
  });

  it('holds what has a queue or hit a limit as waiting, also with unread messages', () => {
    const ids = idsOf(boardSections({
      now: 100,
      threads: [thread('queue', { unread: 1 }), thread('limit', { unread: 1, updatedAt: 9 }), thread('fresh', { unread: 1 }), thread('busy', { status: 'working' })],
      cells: [cell('next', { queued: 1, updatedAt: 1 })],
      held: { queue: { queued: 2, limited: false }, limit: { queued: 0, limited: true }, fresh: { queued: 0, limited: false }, busy: { queued: 1, limited: false } },
    }));
    expect(ids('waiting')).toEqual(['queue', 'limit', 'next']);
    expect(ids('unread')).toEqual(['fresh']);
    expect(ids('working')).toEqual(['busy']);
  });

  it('shows an unread cell as unread whatever waits in its queue, and no queue of an agent that is gone', () => {
    const ids = idsOf(boardSections({
      now: 100,
      threads: [],
      cells: [
        cell('fin', { status: 'waiting', wait: { kind: 'done', since: 7 }, queued: 2 }),
        cell('stopped', { status: 'waiting', wait: { kind: 'interrupted', since: 5 }, queued: 1, updatedAt: 9 }),
        cell('seen', { status: 'waiting', wait: { kind: 'done', since: 7, seenAt: 8 }, queued: 1 }),
        cell('gone', { status: 'exited', queued: 3 }),
        cell('limit', { status: 'waiting', wait: { kind: 'limit', since: 7 }, queued: 1, updatedAt: 9 }),
      ],
    }));
    expect(ids('unread')).toEqual(['fin', 'stopped']);
    expect(ids('waiting')).toEqual(['seen', 'limit']);
    expect(ids('done')).toEqual(['gone']);
  });

  it('puts what stopped with an error under Needs you, also with prompts left in its queue', () => {
    const failed = { kind: 'error', error: 'server_error', since: 30 };
    const ids = idsOf(boardSections({
      now: 100,
      threads: [thread('down', { status: 'error', updatedAt: 4 }), thread('failed', { updatedAt: 3 }), thread('again', { status: 'working' })],
      cells: [
        cell('err', { status: 'waiting', wait: failed, queued: 1, updatedAt: 9 }),
        cell('seenErr', { status: 'waiting', wait: { ...failed, seenAt: 31 }, queued: 1, updatedAt: 8 }),
        cell('readErr', { status: 'waiting', wait: { ...failed, seenAt: 31 } }),
      ],
      held: { failed: { queued: 1, limited: false, failed: 'provider' }, again: { queued: 1, limited: false, failed: 'provider' } },
    }));
    expect(ids('needsYou')).toEqual(['err', 'seenErr', 'down', 'failed']);
    expect(ids('working')).toEqual(['again']);
    expect(ids('waiting')).toEqual([]);
    expect(ids('done')).toEqual(['readErr']);
  });

  it('has the workflow runs that wait for a decision under Needs you, by when they began to wait', () => {
    const run = (runId: string, at: number) => ({ runId, workflowId: 'w', projectId: 'p', title: 'Release', question: 'Go?', at });
    const { needsYou } = boardSections({ now: 100, threads: [thread('ask', { needsYou: true })], cells: [], runs: [run('early', 5), run('late', 20)] });
    expect(needsYou.map((e) => (e.kind === 'run' ? e.run.runId : e.kind))).toEqual(['late', 'thread', 'early']);
  });

  it('forgets finished cells after a day and keeps threads until they are archived', () => {
    const day = 24 * 60 * 60 * 1000;
    const now = 100 * day;
    const s = boardSections({ now, threads: [thread('old', { updatedAt: 1 })], cells: [cell('today', { updatedAt: now - day + 1 }), cell('before', { updatedAt: now - day }), cell('never', { updatedAt: 0 })] });
    expect(idsOf(s)('done')).toEqual(['today', 'old']);
  });

  it('reads the queue and a limit from the last turn of the model', () => {
    const turn = (n: number, status: object) => [{ type: 'turnStarted', turnId: `a:${n}`, origin: 'user' }, { type: 'turnEnded', turnId: `a:${n}`, status, durationMs: 1 }] as any[];
    const limit = { status: 'failed', kind: 'limit', message: '' };
    const model = (events: any[]) => applyEvents(createThreadModel('a'), events, { visible: true });
    expect(heldState(createThreadModel('a'))).toEqual({ queued: 0, limited: false });
    expect(heldState(model([...turn(1, { status: 'completed' }), ...turn(2, limit), { type: 'queueChanged', items: [{ id: 'q', text: 'x', attachments: [], createdAt: 1 }] }]))).toMatchObject({ queued: 1, limited: true });
    expect(heldState(model([...turn(1, limit), ...turn(2, { status: 'completed' })])).limited).toBe(false);
    expect(heldState(model(turn(1, { status: 'failed', kind: 'process-exited', message: '' })))).toEqual({ queued: 0, limited: false, failed: 'process-exited' });
  });
});

describe('what a chat leaves to the user', () => {
  const turn = (n: number, status: object): any[] => [
    { type: 'turnStarted', turnId: `a:${n}`, origin: 'user' }, { type: 'userMessage', itemId: `a:${n}:0`, text: 'go', attachments: [] }, { type: 'turnEnded', turnId: `a:${n}`, status, durationMs: 1 },
  ];
  const queue = { type: 'queueChanged', items: [{ id: 'q', text: 'x', attachments: [], createdAt: 1 }] };
  const crashed = { type: 'sessionEnded', reason: 'crashed' };
  const stopped = turn(1, { status: 'interrupted' });
  const held = (...events: any[]) => heldState(applyEvents(createThreadModel('a'), events, { visible: true }));
  const placeOf = (state: ReturnType<typeof held>, more = {}) => Object.entries(boardSections({ now: 1, threads: [thread('a', { unread: 1, ...more })], cells: [], held: { a: state } })).find(([, entries]) => entries.length > 0)![0];

  it('is under Needs you: a queue that stands still, and work that the end of unimux cut off', () => {
    const waits: [ReturnType<typeof held>, string][] = [
      [held(...stopped, queue), 'Zatrzymano, kolejka czeka na Ciebie'],
      [held(...turn(1, { status: 'completed' }), queue), 'Kolejka czeka na Ciebie'],
      [held(...stopped, crashed), 'Praca została przerwana, gdy unimux się zamknął'],
      [held(...stopped, crashed, queue), 'Praca została przerwana, gdy unimux się zamknął'],
    ];
    for (const [state, wait] of waits) expect([state.wait, placeOf(state)]).toEqual([wait, 'needsYou']);
  });

  it('is not there after a plain stop, while the agent works, and while a limit holds the queue', () => {
    expect(placeOf(held(...stopped))).toBe('unread');
    const next = [{ type: 'turnStarted', turnId: 'a:2', origin: 'user' }];
    for (const state of [held(...stopped, queue, ...next), held(...stopped, crashed, ...next)]) {
      expect(state.wait).toBeUndefined();
      expect(placeOf(state, { status: 'working' })).toBe('working');
    }
    expect(held(...stopped, crashed, ...turn(2, { status: 'completed' })).wait).toBeUndefined();
    expect(placeOf(held(...turn(1, { status: 'failed', kind: 'limit', message: '' }), queue))).toBe('waiting');
  });
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let ui: any; let wire: any; let Board: any;
let mounted: Mounted;
let threads: any[] = [];
const list = vi.fn();
const read = vi.fn(async (threadId: string): Promise<any> => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }));
const workflows = { list: vi.fn(async (): Promise<any[]> => [{ id: 'w', name: 'Release' }]), runs: vi.fn(async (): Promise<any[]> => []) };
const listeners: Record<string, Array<(change: any) => void>> = {};
const emit = (channel: string, ...args: any[]) => act(async () => { for (const cb of listeners[channel] ?? []) (cb as any)(...args); });
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const entriesIn = (section: string) => [...q(`board-section-${section}`).querySelectorAll('[data-testid^="board-entry-"]')].map((el) => el.getAttribute('data-testid')!.replace('board-entry-', ''));
const upsert = (...next: any[]) => { threads.push(...next); return emit('chat:threads', { upserts: next, removed: [] }); };

describe('ThreadsBoard', () => {
  beforeAll(async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Object.assign(window, {
      mc: {
        platform: 'win32',
        features: async () => ({ agentMode: true }),
        on: (channel: string, cb: (change: unknown) => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
        chat: { list, visible: vi.fn(), read },
        workflows,
        detach: { revealCell: vi.fn(), focus: vi.fn() },
        applyStateEdit: () => new Promise(() => undefined),
      },
    });
    list.mockResolvedValue([]);
    React = await import('react');
    const load = (path: string) => import(/* @vite-ignore */ src + path);
    store = await load('store');
    ui = await load('agent/agentUi');
    wire = await load('agent/wire');
    ({ ThreadsBoard: Board } = await load('agent/ThreadsBoard'));
    await (await load('features')).loadFeatures();
  });

  beforeEach(async () => {
    const now = Date.now();
    ui.useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null, rightPanel: null, composerSeed: null });
    store.update((s: any) => ({
      ...s,
      settings: { ...s.settings, language: 'en', appMode: 'cli', agentMode: undefined },
      projects: [{
        ...s.projects[0], id: 'p', name: 'Shop', path: 'C:\\p', activeTabId: 't', archive: [],
        tabs: [{ id: 't', name: 'Backend', layout: { areas: [[0, 1, 2]], cols: [1, 1, 1], rows: [1] }, cells: [{ id: 'c1', profileId: 'claude', name: 'Planner' }, { id: 'c2', profileId: 'codex', name: 'Tests' }, { id: 'c3', profileId: 'shell', name: 'Shell' }] }],
      }],
      activeProjectId: 'p',
    }));
    store.setUi({ railView: 'threads', settingsActive: false, statuses: { c1: 'waiting', c2: 'working', c3: 'working' }, waits: { c1: { kind: 'permission', tool: 'Bash', since: now - 5 * 60_000 } } });
    mounted = await mount(React.createElement(Board));
  });
  afterEach(async () => {
    await mounted.unmount();
    await emit('chat:threads', { upserts: [], removed: threads.map((t) => t.id) });
    threads = [];
  });

  it('shows who needs the user from both modes, with the real provider mark, the reason and the place', async () => {
    await upsert(thread('ask', { needsYou: true, status: 'needsYou', provider: 'codex', agentRef: 'builtin:codex', costUsd: 1.84, costPartial: true, updatedAt: Date.now() }), thread('lost', { projectId: 'gone', needsYou: true }));
    expect(entriesIn('needsYou')).toEqual(['thread-ask', 'cell-c1']);
    expect(entriesIn('working')).toEqual(['cell-c2']);
    const [asking, planner] = [q('board-entry-thread-ask'), q('board-entry-cell-c1')];
    expect([asking, planner].map((el) => el.querySelector('[data-provider-icon]')?.getAttribute('data-provider-icon'))).toEqual(['codex', 'claude']);
    expect(asking.textContent).toContain('Codex · Shop');
    expect(asking.textContent).toContain('≥ $1.84');
    expect(planner.textContent).toContain('CLI cell · Backend · Shop');
    expect(planner.textContent).toContain('Bash');
    expect(planner.textContent).toContain('5 min');
    expect(q('board-section-needsYou').querySelector('.ui-badge')?.getAttribute('title')).toBe('Needs you: 2');
    expect(q('board-section-unread').textContent).toBe('UnreadNothing here');
    expect(await axeViolations(q('threads-board'))).toEqual([]);
  });

  it('says that a question waits, also when the agent of the chat does not', async () => {
    await upsert(thread('left', { needsYou: true, openQuestions: 1, updatedAt: Date.now() }));
    expect(entriesIn('needsYou')).toEqual(['thread-left', 'cell-c1']);
    expect(q('board-entry-thread-left').textContent).toContain('A question waits for your answer');
  });

  it('lists a chat whose agent asks whether it may show a file from elsewhere, until the question is over', async () => {
    const { receiveDialog } = await import(/* @vite-ignore */ `${src}mcpDialogs`);
    await upsert(thread('show', { status: 'working', updatedAt: Date.now() }));
    expect(entriesIn('needsYou')).toEqual(['cell-c1']);
    const asks = (id: string, target: string) => ({ id, cell: 'thread:show', cellName: 'Claude', actionKey: 'pokazać w czacie coś spoza projektu: {target}', target });
    await act(async () => { receiveDialog('confirm', asks('1', 'C:\\Downloads\\plan.pdf')); receiveDialog('confirm', asks('2', 'C:\\b.txt')); });
    expect(entriesIn('needsYou')).toEqual(['thread-show', 'cell-c1']);
    expect(q('board-entry-thread-show').textContent).toContain('C:\\Downloads\\plan.pdf');
    expect(q('board-entry-thread-show').textContent).not.toContain('b.txt');
    await act(async () => { receiveDialog('confirm', { id: '1', done: true }); });
    expect(q('board-entry-thread-show').textContent).toContain('b.txt');
    await act(async () => { receiveDialog('confirm', { id: '2', done: true }); });
    expect(entriesIn('needsYou')).toEqual(['cell-c1']);
    expect(entriesIn('working')).toContain('thread-show');
  });

  it('lists a workflow run that waits for an approval until it is decided, and opens it without deciding', async () => {
    const { ApprovalsBadge } = await import(/* @vite-ignore */ `${src}routines/ApprovalsBadge`);
    const tile = await mount(React.createElement(ApprovalsBadge));
    const run = (runId: string, more = {}) => ({ runId, workflowId: 'w', projectId: 'p', status: 'waitingApproval', currentStep: 'q', startedAt: 1, log: [{ stepId: 'q', status: 'running', startedAt: Date.now() - 7.5 * 60_000, output: 'Publish 1.3.0?' }], ...more });
    workflows.runs.mockResolvedValue([run('r'), run('gone', { projectId: 'gone' }), run('newer', { readOnly: true }), run('busy', { status: 'waitingTurn' })]);
    await emit('workflows:run', run('r'));
    expect(entriesIn('needsYou')).toEqual(['cell-c1', 'run-r']);
    const row = q('board-entry-run-r');
    for (const text of ['Release', 'Publish 1.3.0?', 'Workflow · Shop', '7 min']) expect(row.textContent).toContain(text);
    expect(row.querySelectorAll('button')).toHaveLength(0);
    expect(tile.container.querySelector('[data-testid="rail-badge"]')?.getAttribute('aria-label')).toBe('Workflows waiting for your approval: 1');
    expect(await axeViolations(q('threads-board'))).toEqual([]);
    await press(row, 'Enter');
    expect(store.getUi().railView).toBe('workflows');
    // Its decision ends the wait.
    workflows.runs.mockResolvedValue([run('r', { status: 'completed' })]);
    await emit('workflows:run', run('r', { status: 'completed' }));
    expect(q('board-entry-run-r')).toBeNull();
    expect(tile.container.textContent).toBe('');
    await tile.unmount();
  });

  it('keeps finished entries folded until they are asked for', async () => {
    await upsert(thread('old'));
    const toggle = q('board-done-toggle');
    expect([toggle.getAttribute('aria-expanded'), entriesIn('done')]).toEqual(['false', []]);
    await click(toggle);
    expect([toggle.getAttribute('aria-expanded'), entriesIn('done')]).toEqual(['true', ['thread-old']]);
    expect(await axeViolations(q('threads-board'))).toEqual([]);
  });

  it('opens a thread in Agent mode and a cell in CLI mode', async () => {
    await upsert(thread('ask', { needsYou: true }));
    await press(q('board-entry-thread-ask'), 'Enter');
    expect(store.getS().settings.appMode).toBe('agent');
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('ask');
    expect(store.getUi().railView).toBeNull();
    store.setUi({ railView: 'threads' });
    await click(q('board-entry-cell-c1'));
    expect(store.getS().settings.appMode).toBe('cli');
    expect(store.getUi()).toMatchObject({ focusedCellId: 'c1', railView: null });
  });

  it('moves a loaded thread to Waiting when its turn ends on a limit', async () => {
    await act(async () => { await wire.chatWire().setVisible('lim'); });
    const batch = (seq: number, events: object[]) => act(async () => {
      wire.chatWire().push({ seq, threads: [{ threadId: 'lim', events }] });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await batch(1, [{ type: 'turnStarted', turnId: 'lim:1', origin: 'user' }]);
    await upsert(thread('lim', { unread: 1 }));
    expect(entriesIn('unread')).toEqual(['thread-lim']);
    await batch(2, [{ type: 'turnEnded', turnId: 'lim:1', status: { status: 'failed', kind: 'limit', message: '' }, durationMs: 1 }]);
    expect(entriesIn('waiting')).toEqual(['thread-lim']);
    expect(q('board-entry-thread-lim').textContent).toContain('Usage limit reached');
  });

  it('says why a loaded thread stands under Needs you after its turn failed', async () => {
    await act(async () => { await wire.chatWire().setVisible('bad'); });
    await upsert(thread('bad'));
    await act(async () => {
      wire.chatWire().push({ seq: 1, threads: [{ threadId: 'bad', events: [{ type: 'turnStarted', turnId: 'bad:1', origin: 'user' }, { type: 'turnEnded', turnId: 'bad:1', status: { status: 'failed', kind: 'provider', message: '' }, durationMs: 1 }] }] });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(entriesIn('needsYou')).toContain('thread-bad');
    expect(q('board-entry-thread-bad').textContent).toContain('Provider error');
  });

  it('counts the queue of a thread whose messages arrive after the board opened', async () => {
    let answer = (_: any) => {};
    read.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const shown = wire.chatWire().setVisible('late');
    await upsert(thread('late', { unread: 1 }));
    expect(entriesIn('unread')).toEqual(['thread-late']);
    const event = { type: 'queueChanged', items: [{ id: 'q', text: 'x', attachments: [], createdAt: 1 }] };
    await act(async () => {
      answer({ ok: true, page: { threadId: 'late', events: [{ seq: 1, at: 1, event }], cursor: null, hasOlder: false, wireSeq: 0 } });
      await shown;
    });
    expect(entriesIn('needsYou')).toContain('thread-late');
    expect(q('board-entry-thread-late').textContent).toContain('The queue waits for you');
    expect(q('board-entry-thread-late').querySelector('.agent-mark--needsYou')).not.toBeNull();
  });
});
