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
      threads: [thread('down', { status: 'error', updatedAt: 4 }), thread('failed', { updatedAt: 3, unseenFailure: 'provider' }), thread('again', { status: 'working' })],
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

  it('keeps a failure nobody saw under Needs you without its model, and lets one that was seen go', () => {
    const ids = idsOf(boardSections({
      now: 100,
      threads: [thread('unseen', { status: 'stopped', unread: 1, unseenFailure: 'process-exited' }), thread('limit', { unseenFailure: 'limit' }), thread('seen', { status: 'stopped' })],
      cells: [],
      held: { seen: { queued: 0, limited: false, failed: 'process-exited' } },
    }));
    expect([ids('needsYou'), ids('waiting'), ids('unread'), ids('done')]).toEqual([['unseen'], ['limit'], [], ['seen']]);
  });

  it('knows from the index alone what stands still until the user goes on', () => {
    const queue = { queued: 2, limited: false, failed: 'provider' as const };
    const all = [
      // Its turn failed, the user saw that, and messages wait.
      thread('failed', { status: 'stopped', standstill: 'queue', updatedAt: 9 }), thread('cut', { status: 'stopped', standstill: 'cut-off', updatedAt: 8 }),
      thread('limit', { standstill: 'limit' }), thread('between', { updatedAt: 1 }), thread('again', { status: 'working', standstill: 'queue' }),
    ];
    const of = (held?: object) => idsOf(boardSections({ now: 100, threads: all, cells: [], held: held as any }));
    for (const ids of [of(), of({ failed: queue, limit: { queued: 1, limited: true } })]) {
      expect([ids('needsYou'), ids('working'), ids('waiting')]).toEqual([['failed', 'cut'], ['again'], ['limit']]);
    }
    // The queue of a loaded chat that goes on by itself.
    expect(of({ between: { queued: 1, limited: false } })('waiting')).toContain('between');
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

it('says why the queue of a loaded chat stands still', () => {
  const turn = (status: object): any[] => [{ type: 'turnStarted', turnId: 'a:1', origin: 'user' }, { type: 'turnEnded', turnId: 'a:1', status, durationMs: 1 }];
  const queue = { type: 'queueChanged', items: [{ id: 'q', text: 'x', attachments: [], createdAt: 1 }] };
  const wait = (...events: any[]) => heldState(applyEvents(createThreadModel('a'), events, { visible: true })).wait;
  const stopped = turn({ status: 'interrupted' });
  expect(wait(...stopped, queue)).toBe('Zatrzymano, kolejka czeka na Ciebie');
  expect(wait(...turn({ status: 'completed' }), queue)).toBe('Kolejka czeka na Ciebie');
  expect(wait(...stopped)).toBeUndefined();
  expect(wait(...stopped, queue, { type: 'turnStarted', turnId: 'a:2', origin: 'user' })).toBeUndefined();
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let ui: any; let wire: any; let Board: any;
let mounted: Mounted;
let threads: any[] = [];
const list = vi.fn();
const read = vi.fn(async (threadId: string): Promise<any> => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }));
const workflows = { list: vi.fn(async (): Promise<any[]> => [{ id: 'w', name: 'Release' }]), runs: vi.fn(async (): Promise<any[]> => []) };
const definition = (name: string, icon: string) => ({ name, description: '', color: null, unimux: { icon, displayName: 'Ala' } });
const catalog = { list: vi.fn(async (projectId?: string): Promise<any[]> => [{ agentRef: `project:${projectId}:ala`, projectId, scope: 'project', editable: true, problems: [], def: definition('ala', projectId === 'p2' ? 'frog' : 'owl') }]) };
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
        catalog,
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

  it('shows who needs the user from both modes, with the face or the provider mark, the reason and the place', async () => {
    await upsert(thread('ask', { needsYou: true, status: 'needsYou', provider: 'codex', agentRef: 'builtin:codex', costUsd: 1.84, costPartial: true, updatedAt: Date.now() }), thread('lost', { projectId: 'gone', needsYou: true }));
    expect(entriesIn('needsYou')).toEqual(['thread-ask', 'cell-c1']);
    expect(entriesIn('working')).toEqual(['cell-c2']);
    const [asking, planner] = [q('board-entry-thread-ask'), q('board-entry-cell-c1')];
    expect([asking.querySelector('[data-agent-icon]')?.getAttribute('data-agent-icon'), planner.querySelector('[data-provider-icon]')?.getAttribute('data-provider-icon')]).toEqual(['robot', 'claude']);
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

  it('shows the same limit the same way for a cell and for a chat, once and not as an error', async () => {
    await act(async () => store.setUi({ waits: { c1: { kind: 'limit', error: 'usage-limit', since: Date.now() } } }));
    await upsert(thread('lim', { standstill: 'limit' }));
    expect(entriesIn('waiting').sort()).toEqual(['cell-c1', 'thread-lim']);
    for (const id of ['cell-c1', 'thread-lim']) {
      const row = q(`board-entry-${id}`);
      const [mark, reason] = [row.querySelector('[data-testid="state-mark"]')!, row.querySelector('.board-entry__reason')!];
      expect([mark.getAttribute('data-state'), mark.getAttribute('aria-hidden'), reason.className, reason.textContent], id).toEqual(['limit', 'true', 'board-entry__reason', 'Usage limit reached']);
    }
    // Without a reason beside it the mark says what it means.
    expect(q('board-entry-cell-c2').querySelector('[data-testid="state-mark"]')!.getAttribute('aria-label')).toBe('Working');
  });

  it('shows every agent awake with the face of its file, also in CLI mode, which reads no list, and of another project', async () => {
    store.update((s: any) => ({ ...s, projects: [...s.projects, { ...s.projects[0], id: 'p2', name: 'Blog', tabs: [] }] }));
    await upsert(
      thread('new', { unread: 2 }), thread('bad', { unseenFailure: 'provider' }),
      thread('here', { agentRef: 'project:p:ala', unread: 1 }), thread('there', { agentRef: 'project:p2:ala', projectId: 'p2', unread: 1 }), thread('broke', { agentRef: 'project:p2:ala', projectId: 'p2', unseenFailure: 'provider' }),
    );
    const face = (id: string) => { const el = q(`board-entry-thread-${id}`).querySelector<HTMLElement>('.agent-avatar')!; return [el.dataset.agentIcon, el.dataset.mood]; };
    expect(['new', 'bad', 'here', 'there', 'broke'].map(face)).toEqual([['cat', 'done'], ['cat', 'worried'], ['owl', 'done'], ['frog', 'done'], ['frog', 'worried']]);
    expect(q('board-entry-thread-there').textContent).toContain('Ala · Blog');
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

  it('puts a thread away from its menu', async () => {
    const { ContextMenuHost } = await import(/* @vite-ignore */ `${src}ui/ContextMenu`);
    const host = await mount(React.createElement(ContextMenuHost));
    const archive = vi.fn(async () => ({ ok: true }));
    (window as any).mc.chat.archive = archive;
    await upsert(thread('ask', { needsYou: true, agentRef: 'unimux:gone' }));
    await act(async () => { q('board-entry-thread-ask').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await click(q('thread-menu-archive'));
    expect(archive.mock.calls).toEqual([['ask', true]]);
    await host.unmount();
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

  it('says why a thread stands under Needs you after its turn failed where nobody saw it', async () => {
    await upsert(thread('bad', { unseenFailure: 'provider' }));
    expect(entriesIn('needsYou')).toContain('thread-bad');
    expect(q('board-entry-thread-bad').textContent).toContain('Provider error');
    expect(q('board-entry-thread-bad').querySelector('[data-state="error"]')).not.toBeNull();
  });

  it('says why a chat stands there with an error the user saw, or with a question of its running session', async () => {
    await upsert(thread('out', { status: 'error', failure: 'auth' }), thread('old', { status: 'error' }), thread('asks', { status: 'needsYou', needsYou: true }));
    expect(q('board-entry-thread-out').textContent).toContain('Sign-in to the provider required');
    // An earlier build did not note why.
    expect(q('board-entry-thread-old').textContent).toContain('Provider error');
    expect(q('board-entry-thread-asks').textContent).toContain('The agent waits for your answer');
  });

  it('has on its tile the count of its first column', async () => {
    const { BoardBadge } = await import(/* @vite-ignore */ `${src}agent/BoardBadge`);
    const tile = await mount(React.createElement(BoardBadge));
    const label = () => tile.container.querySelector('[data-testid="rail-badge"]')?.getAttribute('aria-label');
    expect(label()).toBe('Needs you: 1');
    await upsert(thread('ask', { needsYou: true }), thread('bad', { unseenFailure: 'provider' }), thread('new', { unread: 1 }), thread('lost', { projectId: 'gone', needsYou: true }));
    expect(entriesIn('needsYou')).toHaveLength(3);
    expect(label()).toBe('Needs you: 3');
    await tile.unmount();
  });

  it('keeps a failed chat with a queue under Needs you after the user saw it, on the tile too', async () => {
    const { BoardBadge } = await import(/* @vite-ignore */ `${src}agent/BoardBadge`);
    const tile = await mount(React.createElement(BoardBadge));
    const label = () => tile.container.querySelector('[data-testid="rail-badge"]')?.getAttribute('aria-label');
    await upsert(thread('seen', { status: 'stopped', standstill: 'queue' }), thread('cut', { status: 'stopped', standstill: 'cut-off' }));
    expect([entriesIn('needsYou').length, label()]).toEqual([3, 'Needs you: 3']);
    expect(q('board-entry-thread-seen').textContent).toContain('The queue waits for you');
    expect(q('board-entry-thread-cut').textContent).toContain('The work was cut off when unimux closed');
    // With its messages loaded the row says more, and stays where it is.
    await act(async () => { await wire.chatWire().setVisible('seen'); });
    await act(async () => {
      wire.chatWire().push({ seq: 1, threads: [{ threadId: 'seen', events: [
        { type: 'turnStarted', turnId: 'seen:1', origin: 'user' }, { type: 'turnEnded', turnId: 'seen:1', status: { status: 'failed', kind: 'provider', message: '' }, durationMs: 1 },
        { type: 'queueChanged', items: [{ id: 'q', text: 'x', attachments: [], createdAt: 1 }] },
      ] }] });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect([entriesIn('needsYou').length, label()]).toEqual([3, 'Needs you: 3']);
    expect(q('board-entry-thread-seen').textContent).toContain('Provider error');
    await tile.unmount();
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
    expect(entriesIn('waiting')).toEqual(['thread-late']);
    await upsert(thread('late', { unread: 1, standstill: 'queue' }));
    expect(entriesIn('needsYou')).toContain('thread-late');
    expect(q('board-entry-thread-late').querySelector('[data-state="ask"]')).not.toBeNull();
    // The face says the same as the mark beside it.
    expect(q('board-entry-thread-late').querySelector('.agent-avatar')!.getAttribute('data-mood')).toBe('waiting');
  });
});
