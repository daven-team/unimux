// @vitest-environment jsdom
// 1.3.0: a page that is loaded again (also after a crash), a detached window and a grid that comes back find agents that work or
// ask already. With the real terminals, store and prompt queue: the statuses stay, a waiting prompt goes out by itself once the
// agent sits at its prompt line, and nothing is typed before the window knows what the CLI does or while the CLI asks something.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROFILES } from '../src/shared/profiles';
import { defaultState } from '../src/shared/state';
import type { CellSignals } from '../src/shared/status';
import { statusCountsOf } from '../src/shared/statusCounts';

const base = '../src/renderer/src/';
const LAYOUT = { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] };
const WAIT = { id: 'w', text: 'wait "ci" woke up', auto: true, keep: true };
/** An inbox notice to an agent of a team. */
const NOTICE = { id: 'n', text: 'unimux: new task: read_inbox', auto: true };
const MINE = { id: 'u', text: 'my own' };

let page: Record<string, any>;
let signals: Record<string, CellSignals | null | Promise<CellSignals | null>>;
let handlers: Map<string, Array<(...args: any[]) => void>>;
let pasted: string[][];
const setQuitGuard = vi.fn();
const notify = vi.fn();
/** What the backend kept of the waits of the cells, and what the page reports of them. */
let waits: () => Promise<Array<{ cellId: string; mark: object }>>;
const wait = vi.fn();

/** A new page: every module starts anew, as after a reload. */
async function load(): Promise<void> {
  vi.resetModules();
  handlers = new Map();
  setQuitGuard.mockClear();
  notify.mockClear();
  wait.mockClear();
  const mc: Record<string, unknown> = {
    platform: 'win32', setQuitGuard, notify, detach: { waits: () => waits(), wait, works: async () => [], revealCell: () => undefined }, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
    on: (channel: string, cb: () => void) => { handlers.set(channel, [...(handlers.get(channel) ?? []), cb]); return () => undefined; },
    cellSignals: (id: string, look?: boolean) => Promise.resolve(signals[id] ?? null).then((known) => (look && known ? { ...known, missed: undefined } : known)),
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  const names = ['store', 'actions', 'statusFollow', 'promptQueue', 'agentPrompt', 'closeGuard', 'waiting', 'detach', 'ui/Toast', 'terminals/TerminalManager'];
  page = {};
  // One after the other: they import each other in circles.
  for (const name of names) Object.assign(page, await import(/* @vite-ignore */ `${base}${name}`));
  pasted = [];
  vi.spyOn(page.terminals, 'paste').mockImplementation(((id: string, text: string) => { pasted.push([id, text]); }) as never);
}

/** The start of the page as the windows do it, up to the first cells: `queues` by cell id, the cells of `later` are not on screen. */
async function boot(queues: Record<string, { cli?: string; items: object[] }>, later: string[] = []): Promise<void> {
  const cells = Object.entries(queues).map(([id, { cli, items }]) => ({ id, profileId: cli ?? 'claude', ...(items.length ? { promptQueue: { items } } : {}) }));
  const ids = cells.map((c) => c.id);
  page.followCells();
  page.setAliveAtStart(ids);
  page.setUi(await page.knownStatuses(ids, () => true));
  page.useStore.getState().init({ revision: 1, state: {
    ...defaultState('win32'), profiles: [...DEFAULT_PROFILES, { ...DEFAULT_PROFILES[0], id: 'gemini', cli: 'gemini' }], activeProjectId: 'p',
    projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{ id: 't', name: 'T', layout: LAYOUT, cells }] }],
  } });
  for (const id of ids) if (!later.includes(id)) page.ensureStarted(id);
}
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const shows = async (id: string, ...rows: string[]) => {
  page.terminals.entries.get(id).term.write(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
  await run(20);
};
const queueOf = (id: string) => page.getS().projects[0].tabs[0].cells.find((c: { id: string }) => c.id === id).promptQueue;
const says = (channel: string, ...args: unknown[]) => { for (const cb of handlers.get(channel) ?? []) cb(...args); };

beforeEach(() => {
  signals = {};
  waits = () => Promise.resolve([]);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
beforeEach(load, 60_000);
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(document, 'hasFocus').mockReturnValue(false); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it('keeps the question of an agent, pauses its queue and types nothing into it', async () => {
  const asked: CellSignals = { up: true, hooked: true, status: 'waiting', reason: 'attention' };
  signals = { cl: asked, cx: asked };
  await boot({ cl: { items: [WAIT] }, cx: { cli: 'codex', items: [WAIT] } });
  await shows('cl', '$ rm x', '❯ 1. Yes, proceed', '  2. No');
  await shows('cx', '$ rm x', '› 1. Yes, proceed', '  2. No');
  page.initPromptQueue();
  await run(20_000);
  expect(page.getUi().statuses).toEqual({ cl: 'waiting', cx: 'waiting' });
  expect([queueOf('cl').paused, queueOf('cx').paused, pasted]).toEqual(['question', 'question', []]);
  // Not even by hand: the Enter would say yes.
  page.sendQueuedNow('cl');
  expect([pasted, queueOf('cl').items.length]).toEqual([[], 1]);
  expect(page.runAgentPrompt({ mode: 'send', queueBusy: false, items: [{ cellId: 'cx', text: 'x' }] })).toEqual({ cx: { state: 'question', result: 'skipped' } });
  expect(page.deliverPrompt('cl', 'x')).toBe(false);
});

it('hears a question that was put while no page was there, and tells the user', async () => {
  signals = { cl: { up: true, hooked: true, status: 'working', missed: [{ event: 'busy', info: { tool: 'Bash' } }, { event: 'notify', info: { need: 'permission', tool: 'Bash', immediate: true } }] } };
  await boot({ cl: { items: [WAIT] } });
  page.initPromptQueue();
  await run(5000);
  expect([page.getUi().statuses.cl, page.getUi().statusDetails.cl, queueOf('cl').paused, pasted]).toEqual(['waiting', { kind: 'permission', tool: 'Bash' }, 'permission', []]);
  expect(notify.mock.calls.map(([notice]) => notice.body)).toEqual([expect.stringMatching(/: (Needs approval: a command|Czeka na zgodę: polecenie)$/)]);
});

it('types nothing before it knows what the CLI does, and holds the hooks until then', async () => {
  let answer: (known: CellSignals | null) => void = () => undefined;
  await boot({ cl: { items: [WAIT] }, cx: { cli: 'codex', items: [WAIT] } }, ['cl', 'cx']);
  // The answer for Codex never comes, though its prompt line shows.
  signals = { cl: new Promise((done) => { answer = done; }), cx: new Promise(() => undefined) };
  for (const id of ['cl', 'cx']) page.ensureStarted(id);
  page.initPromptQueue();
  await shows('cl', '❯ ');
  await shows('cx', '› ');
  await run(10_000);
  expect(page.terminals.promptLine('cx')).toBe('empty');
  expect(page.useQueueRuntime.getState().countdown).toEqual({});
  expect([pasted, page.terminals.isUnknown('cl')]).toEqual([[], true]);
  expect(page.runAgentPrompt({ mode: 'send', queueBusy: false, items: [{ cellId: 'cl', text: 'x' }] }).cl.state).toBe('working');
  says('cell:hook', 'cl', 'notify', { need: 'permission' });
  expect(page.getUi().statuses.cl).toBeUndefined();
  answer({ up: true, hooked: true, status: 'working' });
  await run(5000);
  expect([page.getUi().statuses.cl, queueOf('cl').paused, pasted]).toEqual(['waiting', 'permission', []]);
});

it('leaves a running turn alone, asks before a quit, and sends the prompt after the turn', async () => {
  signals = { cl: { up: true, hooked: true, status: 'working' }, cx: { hooked: true, status: 'working' } };
  await boot({ cl: { items: [WAIT] }, cx: { cli: 'codex', items: [] } }, ['cx']);
  page.initQuitGuard();
  page.initPromptQueue();
  await shows('cl', '✻ Pondering… (12s · esc to interrupt)', '❯ ');
  await run(10_000);
  expect([page.getUi().statuses, setQuitGuard.mock.calls, pasted]).toEqual([{ cl: 'working', cx: 'working' }, [[true]], []]);
  await shows('cl', '❯ ');
  says('cell:hook', 'cl', 'stop');
  await run(3000);
  expect(pasted).toEqual([['cl', WAIT.text]]);
});

it('takes over the running cells of every grid, also in a minimized window, and starts nothing', async () => {
  const spawnCell = vi.fn();
  (window.mc as any).spawnCell = spawnCell;
  const many = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`c${i}`, { items: [] }]));
  signals = {
    ...Object.fromEntries(Object.keys(many).map((id) => [id, { up: true }])),
    // The question came while no page was there, and the CLI says no more.
    asked: { up: true, hooked: true, status: 'working', missed: [{ event: 'notify', info: { need: 'permission', tool: 'Bash', immediate: true } }] },
    // Codex rings for an approval in its terminal only.
    cx: { hooked: true, status: 'working' },
    // No hook ever tells that this one is done.
    gem: { status: 'working' },
  };
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await boot({ ...many, asked: { items: [] }, cx: { cli: 'codex', items: [] }, gem: { cli: 'gemini', items: [] }, new: { items: [] } }, [...Object.keys(many), 'asked', 'cx', 'gem', 'new']);
  page.setAliveAtStart([...Object.keys(many), 'asked', 'cx', 'gem', 'closed']);
  page.takeOverRunning();
  await run(300);
  // Those that work or wait come first.
  expect([page.getUi().statuses.asked, page.getUi().statusDetails.asked]).toEqual(['waiting', { kind: 'permission', tool: 'Bash' }]);
  await run(1000);
  page.terminals.entries.get('cx').term.write('\x1b]9;Approval requested\x07');
  await run(100);
  expect(page.getUi().statuses.cx).toBe('waiting');
  await run(20_000);
  expect(page.getUi().statuses.gem).toBe('waiting');
  expect(notify.mock.calls.map(([notice]) => notice.cellId)).toEqual(['asked', 'cx', 'gem']);
  expect(Object.keys(many).every((id) => page.terminals.has(id))).toBe(true);
  expect([page.isStarted('new'), page.isStarted('closed'), spawnCell.mock.calls]).toEqual([false, false, []]);
});

it('sends the prompt that waits for an agent of a grid that is not on screen', async () => {
  signals = { cl: { up: true } };
  await boot({ cl: { items: [WAIT] } }, ['cl']);
  page.initPromptQueue();
  page.takeOverRunning();
  await run(500);
  await shows('cl', '❯ ');
  await run(20_000);
  expect(pasted).toEqual([['cl', WAIT.text]]);
});

it('takes over the cells of a grid that came back from its window', async () => {
  signals = { cl: { up: true, hooked: true, status: 'working' } };
  await boot({ cl: { items: [] } }, ['cl']);
  page.setAliveAtStart([]);
  page.adoptCells(['cl']);
  await run(500);
  expect(page.terminals.has('cl')).toBe(true);
});

it('sends what waited in the queue when the window started, without any other change', async () => {
  signals = { cl: { up: true }, cx: {}, fresh: { up: true } };
  await boot({ cl: { items: [WAIT] }, cx: { cli: 'codex', items: [WAIT] }, fresh: { items: [WAIT] } }, ['fresh']);
  page.initPromptQueue();
  await run(3000);
  await shows('cl', '❯ ');
  await shows('cx', '› ');
  expect(pasted).toEqual([]);
  await run(6000);
  expect(pasted.map(([id]) => id).sort()).toEqual(['cl', 'cx']);
  // One whose cell starts only later.
  page.ensureStarted('fresh');
  await run(1000);
  await shows('fresh', '❯ ');
  await run(6000);
  expect(pasted.at(-1)).toEqual(['fresh', WAIT.text]);
});

it('sends the next prompt of the user after a turn that ended before, once the prompt line shows', async () => {
  signals = { cl: { up: true, hooked: true, status: 'waiting', reason: 'done' }, cx: { hooked: true, status: 'waiting', reason: 'done' } };
  await boot({ cl: { items: [MINE] }, cx: { cli: 'codex', items: [MINE] } });
  page.initPromptQueue();
  // Its history is not drawn yet, so nobody can tell whether it asks something.
  await run(200);
  expect([page.terminals.isUnknown('cl'), page.deliverPrompt('cl', 'x')]).toEqual([false, false]);
  expect(page.runAgentPrompt({ mode: 'probe', queueBusy: false, items: [{ cellId: 'cl', text: 'x' }] }).cl.state).toBe('working');
  // Codex rings for an approval only once: no page heard it.
  await shows('cx', 'Allow this command?', '› 1. Yes, proceed', '  2. No', '  Press enter to confirm or esc to cancel');
  await run(5000);
  expect([pasted, queueOf('cx').paused, queueOf('cl').paused]).toEqual([[], 'question', undefined]);
  await shows('cl', '❯ ');
  await run(5000);
  expect(pasted).toEqual([['cl', MINE.text]]);
});

it('knows that the CLI ended and its shell is back', async () => {
  signals = { cl: { ended: true } };
  await boot({ cl: { items: [WAIT] } });
  page.initPromptQueue();
  await shows('cl', 'PS C:\\p> ');
  await run(10_000);
  expect([queueOf('cl').paused, pasted]).toEqual(['exited', []]);
  expect(page.runAgentPrompt({ mode: 'probe', queueBusy: false, items: [{ cellId: 'cl', text: 'x' }] }).cl.state).toBe('exited');
});

it('forgets a status that was over before the terminal was taken over', async () => {
  signals = { cl: { up: true, hooked: true, status: 'working' } };
  await boot({ cl: { items: [] } }, ['cl']);
  signals = { cl: { ended: true } };
  page.ensureStarted('cl');
  await run(100);
  expect(page.getUi().statuses.cl).toBe('idle');
  // Its shell would run a prompt as a command.
  expect(page.getUi().statusDetails.cl).toEqual({ kind: 'cli-exited' });
  expect(page.runAgentPrompt({ mode: 'send', queueBusy: false, items: [{ cellId: 'cl', text: 'x' }] }).cl.state).toBe('exited');
  page.setUi({ statusDetails: {} });
  expect([page.deliverPrompt('cl', 'x'), pasted]).toEqual([false, []]);
});

it('types nothing into the shell of an ended agent after the user ran commands there', async () => {
  const states = () => page.runAgentPrompt({ mode: 'send', queueBusy: false, items: ['cl', 'cx'].map((cellId) => ({ cellId, text: 'x' })) });
  const exited = { state: 'exited', result: 'skipped' };
  const write = async (text: string) => { for (const id of ['cl', 'cx']) page.terminals.entries.get(id).term.write(text); await run(50); };
  signals = { cl: { ended: true }, cx: { ended: true } };
  await boot({ cl: { items: [] }, cx: { cli: 'codex', items: [] } });
  page.initPromptQueue();
  await write('\x1b]133;C\x07');
  expect(page.getUi().statusDetails.cl).toEqual({ kind: 'command' });
  // The shell would run what is typed meanwhile as its next command.
  expect([page.deliverPrompt('cl', 'x'), states()]).toEqual([false, { cl: exited, cx: exited }]);
  await write('out\r\n\x1b]133;D;0\x07\x1b]133;A\x07PS C:\\p> ');
  expect([page.getUi().statuses.cl, page.getUi().statusDetails.cl]).toEqual(['idle', undefined]);
  expect([page.deliverPrompt('cl', 'x'), states()]).toEqual([false, { cl: exited, cx: exited }]);
  page.addToQueue('cl', 'x');
  await run(50);
  expect(queueOf('cl').paused).toBe('exited');
  page.sendQueuedNow('cl');
  expect([page.toastRows().at(-1)?.text, pasted]).toEqual(['The cell is not running', []]);
});

it('keeps that the CLI of a cell ended while its shell is used, until the next start', async () => {
  const mark = async (text: string) => { page.terminals.entries.get('cl').term.write(text); await run(50); };
  signals = { cl: { ended: true } };
  await boot({ cl: { items: [] } });
  await run(50);
  expect(page.getUi().endedClis).toEqual({ cl: true });
  await mark('\x1b]133;C\x07');
  await mark('out\r\n\x1b]133;D;0\x07\x1b]133;A\x07PS C:\\p> ');
  expect([page.getUi().statusDetails.cl, page.getUi().endedClis]).toEqual([undefined, { cl: true }]);
  // Nothing else of the cell changes with the new start.
  page.terminals.prepareSpawn('cl');
  expect([page.getUi().statusDetails.cl, page.getUi().endedClis]).toEqual([undefined, {}]);
});

it('sends "send now" to a CLI that the user started by hand after the first one ended, and nothing by itself', async () => {
  signals = { cl: { ended: true } };
  await boot({ cl: { items: [MINE] } });
  page.initPromptQueue();
  const write = async (text: string) => { page.terminals.entries.get('cl').term.write(text); await run(50); };
  await write('\x1b]133;C\x07');
  page.sendQueuedNow('cl');
  expect(pasted).toEqual([]); // some other command: it does not take a paste
  await write('\x1b[?2004h\x1b[2J\x1b[H$ rm x\r\n❯ 1. Yes\r\n  2. No\r\n Enter to confirm');
  page.sendQueuedNow('cl');
  expect(pasted).toEqual([]);
  await write('\x1b[2J\x1b[H❯ ');
  await run(10_000);
  expect([pasted, page.runAgentPrompt({ mode: 'probe', queueBusy: false, items: [{ cellId: 'cl', text: 'x' }] }).cl.state]).toEqual([[], 'exited']);
  page.sendQueuedNow('cl');
  expect(pasted).toEqual([['cl', MINE.text]]);
});

it('keeps a cell ended whose process went before its terminal was taken over', async () => {
  signals = { cl: { up: true, hooked: true, status: 'working' } };
  await boot({ cl: { items: [WAIT] } }, ['cl']);
  page.initPromptQueue();
  page.terminals.ended('cl', 1);
  signals = { cl: null };
  page.ensureStarted('cl');
  await run(1000);
  expect([page.getUi().statuses.cl, page.terminals.isUnknown('cl'), queueOf('cl').paused]).toEqual(['exited', false, 'exited']);
});

it('does not take the own thread of a Codex cell for that of a sub-agent when two turns ended meanwhile', async () => {
  const thread = '0199a213-81c0-7800-8aa1-bbab2a035a53';
  const end = (turnId: string) => ({ event: 'stop' as const, info: { codex: true, threadId: thread, turnId } });
  signals = { cx: { up: true, hooked: true, status: 'working', missed: [end('1'), end('2')] } };
  await boot({ cx: { cli: 'codex', items: [] } });
  await run(5000);
  expect([page.getUi().statuses.cx, page.terminals.entries.get('cx').tracker.threads.isSecondary(thread)]).toEqual(['waiting', false]);
  expect(notify).toHaveBeenCalledTimes(1);
});

it('says why "send now" sends nothing', async () => {
  const said = () => page.toastRows().at(-1)?.text;
  signals = { cl: { up: true, hooked: true, status: 'waiting', reason: 'done' }, cx: { hooked: true, status: 'waiting', reason: 'done' }, off: { ended: true } };
  await boot({ cl: { items: [MINE] }, cx: { cli: 'codex', items: [MINE] }, off: { items: [MINE] } });
  await run(200);
  page.sendQueuedNow('cl');
  expect(said()).toMatch(/^unimux does not know yet/);
  await shows('cx', 'Allow this command?', '› 1. Yes, proceed', '  2. No');
  page.sendQueuedNow('cx');
  expect(said()).toMatch(/^The agent is waiting for your answer/);
  page.sendQueuedNow('off');
  expect(said()).toBe('The cell is not running');
  expect(pasted).toEqual([]);
});

it('keeps since when a cell waits and that the user has seen it', async () => {
  const kept = { done: { kind: 'done', since: 1000, seenAt: 2000 }, asks: { kind: 'permission', tool: 'Bash', since: 1500 } };
  signals = { done: { up: true, hooked: true, status: 'waiting', reason: 'done' }, asks: { up: true, hooked: true, status: 'waiting', reason: 'attention' } };
  waits = () => new Promise((answer) => { setTimeout(() => answer(Object.entries(kept).map(([cellId, mark]) => ({ cellId, mark }))), 5); });
  await boot({ done: { items: [] }, asks: { items: [] } });
  page.initWaitTracking();
  await run(1000);
  expect(page.getUi().waits).toEqual(kept);
  expect([wait.mock.calls, page.currentWaiting().map((e: { cellId: string }) => e.cellId)]).toEqual([[], ['asks']]);
  // The next wait is a new one.
  says('cell:hook', 'asks', 'busy', { answered: true });
  says('cell:hook', 'asks', 'notify', { need: 'input', immediate: true });
  await run(10);
  expect(wait.mock.calls.at(-1)).toEqual(['asks', { kind: 'input', since: expect.any(Number) }]);
  expect(page.getUi().waits.asks.since).toBeGreaterThan(1500);
});

it('keeps why a turn ended, and that it was read, over a reload', async () => {
  const kept = {
    stopped: { kind: 'interrupted', since: 1000, seenAt: 2000 }, limit: { kind: 'limit', error: 'rate_limit', since: 1000, seenAt: 2000 }, asks: { kind: 'permission', tool: 'Bash', since: 1500 },
  };
  const at: CellSignals = { up: true, hooked: true, status: 'waiting' };
  signals = { stopped: { ...at, reason: 'done' }, limit: { ...at, reason: 'error', error: 'rate_limit' }, asks: { ...at, reason: 'attention' } };
  waits = () => Promise.resolve(Object.entries(kept).map(([cellId, mark]) => ({ cellId, mark })));
  await boot({ stopped: { items: [] }, limit: { items: [] }, asks: { items: [] } });
  page.initWaitTracking();
  await run(1000);
  expect(page.getUi().waits).toEqual(kept);
  // The user says no: the turn ends without any more work.
  says('cell:hook', 'asks', 'stop');
  says('cell:hook', 'stopped', 'prompt');
  says('cell:hook', 'stopped', 'stop');
  await run(3000);
  expect([page.getUi().waits.asks, page.getUi().waits.stopped]).toEqual([{ kind: 'done', since: expect.any(Number) }, { kind: 'done', since: expect.any(Number) }]);
});

describe('a grid that was in its own window', () => {
  const away = (to: boolean) => page.update((s: object) => ({ ...s, detachedWindows: to ? [{ id: 'w1', target: { kind: 'grid', projectId: 'p', tabId: 't' } }] : [] }));
  const cells = ['cl', 'stopped', 'limit', 'asks'];
  const boxes = Object.fromEntries(cells.map((id) => [id, { items: [] }]));
  const start = async () => {
    signals = Object.fromEntries(cells.map((id) => [id, { up: true, hooked: true, status: 'working' }]));
    await boot(boxes);
    page.initWaitTracking();
    page.followDetachedStatuses();
    page.initDetachFollow();
    await run(100);
  };
  const back = async () => {
    says('detach:returned', { id: 'w1', target: { kind: 'grid', projectId: 'p', tabId: 't' }, docs: [], alive: cells });
    away(false);
  };
  const states = () => ({ ...statusCountsOf(page.getS().projects, page.getUi().statuses, page.getUi().waits).t });

  it('does not bring back a permission that was given there', async () => {
    await start();
    says('cell:hook', 'cl', 'notify', { need: 'permission', tool: 'Bash', immediate: true });
    await run(100);
    expect(page.getUi().waits.cl).toMatchObject({ kind: 'permission', tool: 'Bash' });
    away(true);
    await run(100);
    says('detach:status', 'cl', 'working');
    says('detach:wait', 'cl', null);
    await run(100);
    says('detach:status', 'cl', 'waiting');
    says('detach:wait', 'cl', { kind: 'done', since: 5000, seenAt: 6000 });
    await run(100);
    signals = { ...signals, cl: { up: true, hooked: true, status: 'waiting', reason: 'done' } };
    await back();
    await run(5000);
    expect(page.getUi().statusDetails.cl).toBeUndefined();
    expect(page.getUi().waits.cl).toEqual({ kind: 'done', since: 5000, seenAt: 6000 });
    expect(states()).toMatchObject({ needsYou: 0, unread: 0 });
  });

  it('keeps what the window said of its cells, before and after their terminals are taken over', async () => {
    await start();
    away(true);
    await run(100);
    const marks = { stopped: { kind: 'interrupted', since: 5000, seenAt: 6000 }, limit: { kind: 'limit', error: 'rate_limit', since: 5000, seenAt: 6000 }, asks: { kind: 'permission', tool: 'Bash', since: 5000 } };
    for (const [id, mark] of Object.entries(marks)) { says('detach:status', id, 'waiting'); says('detach:wait', id, mark); }
    await run(100);
    const at: CellSignals = { up: true, hooked: true, status: 'waiting' };
    signals = { ...signals, stopped: { ...at, reason: 'done' }, limit: { ...at, reason: 'error', error: 'rate_limit' }, asks: { ...at, reason: 'attention' } };
    await back();
    await run(1);
    expect(page.getUi().waits).toEqual(marks);
    await run(5000);
    expect(page.getUi().waits).toEqual(marks);
    expect(states()).toMatchObject({ needsYou: 1, limit: 0, unread: 0 });
  });
});

it('goes past a muted cell on the way to the next one that waits', async () => {
  signals = Object.fromEntries(['a', 'b', 'c'].map((id) => [id, { up: true, hooked: true, status: 'waiting', reason: 'attention' }]));
  waits = () => Promise.resolve(['a', 'b', 'c'].map((cellId, i) => ({ cellId, mark: { kind: 'question', since: 1000 + i } })));
  await boot({ a: { items: [] }, b: { items: [] }, c: { items: [] } });
  page.update((s: any) => ({ ...s, projects: s.projects.map((p: any) => ({ ...p, tabs: p.tabs.map((t: any) => ({ ...t, cells: t.cells.map((c: any) => (c.id === 'b' ? { ...c, muted: true } : c)) })) })) }));
  page.initWaitTracking();
  await run(100);
  page.setUi({ focusedCellId: 'a' });
  const steps = [1, 1, -1].map((dir) => { page.stepToWaiting(dir); return page.getUi().focusedCellId; });
  expect(steps).toEqual(['c', 'a', 'c']);
});

it('a window of its own says which of its cells are in front of the user, and that they no longer are', async () => {
  window.history.replaceState({}, '', '?detached=w1');
  try {
    await load();
    signals = Object.fromEntries(['x', 'y'].map((id) => [id, { up: true, hooked: true, status: 'waiting', reason: 'attention' }]));
    const mark = { kind: 'question', since: 1000 };
    waits = () => Promise.resolve(['x', 'y'].map((cellId) => ({ cellId, mark })));
    await boot({ x: { items: [] }, y: { items: [] } });
    page.update((s: object) => ({ ...s, detachedWindows: [{ id: 'w1', target: { kind: 'grid', projectId: 'p', tabId: 't' } }] }));
    page.initWaitTracking();
    await run(10);
    expect(wait.mock.calls).toEqual([]);
    // Pages of other tests may still listen to this window: only its own cells are looked at.
    const said = async (change: () => void) => { wait.mockClear(); change(); await run(10); return Object.fromEntries(wait.mock.calls.filter(([id]) => 'xy'.includes(id)).map(([id, told]) => [id, told?.inFront === true])); };
    const focus = (has: boolean) => () => { vi.mocked(document.hasFocus).mockReturnValue(has); window.dispatchEvent(new Event(has ? 'focus' : 'blur')); };
    expect(await said(focus(true))).toEqual({ x: true, y: true });
    expect(await said(() => page.setUi({ maximizedCellId: 'y' }))).toEqual({ x: false });
    expect(await said(focus(false))).toEqual({ y: false });
  } finally {
    window.history.replaceState({}, '', window.location.pathname);
  }
});

it('follows the waits also when the backend does not say what it kept', async () => {
  waits = () => Promise.reject(new Error('gone'));
  signals = { cl: { up: true, hooked: true, status: 'waiting', reason: 'done' } };
  await boot({ cl: { items: [] } });
  page.initWaitTracking();
  await run(10);
  expect(page.getUi().waits.cl.kind).toBe('done');
});

it('sends what waits in the queue after a restart, whatever the old CLI had asked', async () => {
  const asked: CellSignals = { up: true, hooked: true, status: 'waiting', reason: 'attention' };
  const ids = ['cl', 'team', 'told', 'own', 'held'];
  signals = Object.fromEntries(ids.map((id) => [id, asked]));
  await boot({ cl: { items: [WAIT] }, team: { items: [WAIT, NOTICE] }, told: { items: [NOTICE] }, own: { items: [WAIT, NOTICE, MINE] }, held: { items: [WAIT, NOTICE] } });
  page.initPromptQueue();
  await run(1000);
  page.pauseCellQueue('held');
  expect(ids.map((id) => queueOf(id).paused)).toEqual(['question', 'question', 'question', 'question', 'user']);
  for (const id of ids) {
    says('cell:restarted', id, false);
    says('cell:hook', id, 'session', { source: 'resume' });
    await shows(id, 'Do you trust the files in this folder?', '❯ 1. Yes, proceed', '  2. No, exit');
  }
  await run(10_000);
  expect([ids.map((id) => queueOf(id).paused), pasted]).toEqual([[undefined, undefined, undefined, 'question', 'user'], []]);
  for (const id of ids) await shows(id, '❯ ');
  await run(10_000);
  expect([...pasted].sort()).toEqual([['cl', WAIT.text], ['team', WAIT.text], ['told', NOTICE.text]]);
  pasted.length = 0;
  says('cell:hook', 'team', 'prompt');
  says('cell:hook', 'team', 'stop');
  await run(3000);
  expect(pasted).toEqual([['team', NOTICE.text]]);
  expect([queueOf('own').paused, queueOf('held').paused]).toEqual(['question', 'user']);
});

describe('continue after another login', () => {
  const HINT = ['❯ continue', '──────', '  Press Enter to continue after reset'];
  const usage = (email: string, usedPercent = 20) => says('usage:state', { providers: [{
    accountId: 'claude:main', provider: 'claude', status: 'ok', active: true, source: 'live', fetchedAt: Date.now(), email,
    windows: [{ id: '5h', usedPercent, resetsAt: Date.now() / 1000 + 3600 }],
  }] });
  let submit: any;
  beforeEach(() => { submit = vi.spyOn(page.terminals, 'submit').mockImplementation(() => undefined); });

  it('goes out once the new login has room, under the hint of Claude Code', async () => {
    vi.mocked(page.terminals.paste).mockRestore(); // the real one counts as typing
    signals = { cl: { up: true } };
    await boot({ cl: { items: [] } });
    says('cell:hook', 'cl', 'fail', { error: 'rate_limit' });
    await shows('cl', ...HINT);
    usage('a@x.io', 100);
    says('cell:hook', 'cl', 'notify', { need: 'input', loginChanged: true });
    await run(1000);
    expect([submit.mock.calls, page.getUi().statusDetails.cl]).toEqual([[], { kind: 'input' }]);
    usage('b@x.io');
    await run(1000);
    expect(submit.mock.calls).toEqual([['cl']]);
  });

  it('reaches a cell that stopped before the reload, also when the first try came too early', async () => {
    signals = { cl: { up: true, hooked: true, status: 'waiting', reason: 'error', error: 'rate_limit' } };
    await boot({ cl: { items: [] } });
    usage('a@x.io', 100);
    await run(100);
    // Its history is not drawn yet.
    usage('b@x.io');
    await run(1000);
    expect(pasted).toEqual([]);
    await shows('cl', ...HINT);
    usage('b@x.io');
    await run(1000);
    expect([pasted, submit.mock.calls]).toEqual([[['cl', 'continue']], [['cl']]]);
    usage('b@x.io');
    await run(1000);
    expect(pasted.length).toBe(1);
  });

  it('goes out before an event that waits, which follows the turn, but not before a prompt of the user', async () => {
    const stopped: CellSignals = { up: true, hooked: true, status: 'waiting', reason: 'error', error: 'rate_limit' };
    signals = { cl: stopped, told: stopped, own: stopped };
    await boot({ cl: { items: [WAIT] }, told: { items: [WAIT] }, own: { items: [WAIT, MINE] } });
    page.initPromptQueue();
    for (const id of ['cl', 'told', 'own']) await shows(id, '❯ 1. Fix the tests', '  ⎿  You\'ve hit your session limit', '', '❯ ');
    await run(1000);
    expect(['cl', 'told', 'own'].map((id) => queueOf(id).paused)).toEqual(['limit', 'limit', 'limit']);
    usage('a@x.io', 100);
    // Claude Code says so itself: the same answer.
    says('cell:hook', 'told', 'notify', { need: 'input', loginChanged: true });
    usage('b@x.io');
    await run(1000);
    expect([...pasted].sort()).toEqual([['cl', 'continue'], ['told', 'continue']]);
    pasted.length = 0;
    for (const id of ['cl', 'told']) says('cell:hook', id, 'prompt');
    await run(5000);
    expect(pasted).toEqual([]);
    for (const id of ['cl', 'told']) says('cell:hook', id, 'stop');
    await run(3000);
    expect([...pasted].sort()).toEqual([['cl', WAIT.text], ['told', WAIT.text]]);
    expect([queueOf('cl'), queueOf('own').paused, submit.mock.calls.length]).toEqual([undefined, 'limit', 2]);
  });

  it('presses Esc at the limit menu once for a switch', async () => {
    const pressKey = vi.spyOn(page.terminals, 'pressKey');
    signals = { cl: { up: true, hooked: true, status: 'waiting', reason: 'error', error: 'rate_limit' } };
    await boot({ cl: { items: [] } });
    await shows('cl', 'What do you want to do?', '❯ 1. Stop and wait for limit to reset', '  2. Wait here, then continue');
    usage('a@x.io', 100);
    usage('b@x.io');
    await run(5000);
    usage('b@x.io');
    await run(5000);
    expect([pressKey.mock.calls, pasted]).toEqual([[['cl', 'Escape']], []]);
    await shows('cl', '❯ ');
    usage('b@x.io');
    await run(1000);
    expect([pressKey.mock.calls.length, pasted]).toEqual([1, [['cl', 'continue']]]);
  });
});

it('follows the cells before the first of them shows, in both kinds of windows', () => {
  const read = (file: string) => readFileSync(resolve('src/renderer/src', file), 'utf8');
  for (const file of ['App.tsx', 'components/DetachedApp.tsx']) {
    const source = read(file);
    const boots = source.slice(source.indexOf('async function boot'));
    const early = file === 'App.tsx' ? boots.indexOf('listenEarly()') : boots.indexOf('followCells(');
    expect(source).toContain('followCells(');
    expect(early, file).toBeGreaterThan(0);
    expect(early, file).toBeLessThan(boots.indexOf('.init(snapshot)'));
  }
  const listens = read('App.tsx');
  expect(listens.slice(listens.indexOf('function listenEarly')).split('\n}')[0]).toMatch(/followCells\([\s\S]*followDetachedStatuses\(/);
  expect(listens).toMatch(/await knownStatuses\([\s\S]*\.init\(snapshot\);[\s\S]*bootStep\(initQuitGuard\);[\s\S]*bootStep\(takeOverRunning\);[\s\S]*await bootRest/);
});
