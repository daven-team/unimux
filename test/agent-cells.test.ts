// @vitest-environment jsdom
// Catalog agents in CLI cells (1.3.0): where one starts, what the spawn request carries and what the cell's menu offers.
import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, AgentEntry } from '../src/shared/catalog';
import type { ProviderId } from '../src/shared/providers';
import { DEFAULT_PROFILES } from '../src/shared/profiles';
import { defaultState, updateSettings } from '../src/shared/state';
import type { Cell, Profile } from '../src/shared/types';

const spawnCell = vi.fn<(request: Record<string, unknown>) => Promise<object>>();
const launchSpec = vi.fn<(agentRef: string, projectId: string) => Promise<object>>();
const cellSignals = vi.fn<(cellId: string) => Promise<object | null>>();
const reportDraft = vi.fn();
const reportEntered = vi.fn();
const reportInterrupted = vi.fn();
const list = vi.fn<(projectId: string) => Promise<AgentEntry[]>>();

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let store: any; let actions: any; let cells: any;

const GEMINI: Profile = { id: 'gemini-profile', name: 'Gemini', cli: 'gemini', args: '', color: '#888888' };
const PROFILES: Profile[] = [{ ...DEFAULT_PROFILES[0], id: 'claude-review' }, ...DEFAULT_PROFILES, GEMINI];

beforeAll(async () => {
  const mc: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, spawnCell, cellSignals, reportDraft, reportEntered, reportInterrupted, killCell: () => undefined, applyStateEdit: () => new Promise(() => undefined),
    catalog: { launchSpec, list },
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  store = await import(/* @vite-ignore */ `${base}store`);
  actions = await import(/* @vite-ignore */ `${base}actions`);
  cells = await import(/* @vite-ignore */ `${base}catalog/agentCells`);
}, 60000);

const LAYOUT = { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] };
function seed(cell: Partial<Cell> | null = {}): void {
  const tabs = cell ? [{ id: 't', name: 'T', layout: LAYOUT, cells: [{ id: 'cell', profileId: 'claude', ...cell }] }] : [];
  store.useStore.setState({ s: {
    ...updateSettings(defaultState('win32'), { language: 'pl', providers: { gemini: { enabled: true }, qwen: { enabled: true } } }),
    profiles: PROFILES, activeProjectId: 'p',
    projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#3b82f6', archive: [], activeTabId: cell ? 't' : null, tabs }],
  } });
  store.setUi({ cliStatus: {}, heldCells: {}, cellErrors: {}, toasts: [] });
}
const grid = (): Cell[] => store.getS().projects[0].tabs.flatMap((t: { cells: Cell[] }) => t.cells);
const runsOn = (provider: string) => launchSpec.mockResolvedValue({ ok: true, spec: { provider } });
const start = (...args: unknown[]) => act(async () => cells.startAgentInCell(...args)) as Promise<boolean>;

beforeEach(() => {
  spawnCell.mockReset().mockResolvedValue({ ok: true });
  launchSpec.mockReset();
  list.mockReset();
  runsOn('claude');
  seed();
});

describe('the profile of a provider', () => {
  const profileForProvider = (profiles: readonly Profile[], provider: ProviderId): string | null => cells.profileForProvider(profiles, provider);
  it('picks the provider profile', () => expect(profileForProvider(PROFILES, 'codex')).toBe('codex'));
  it('prefers the one named after the provider, else takes its first', () => {
    expect(profileForProvider(PROFILES, 'claude')).toBe('claude');
    expect(profileForProvider(PROFILES, 'gemini')).toBe('gemini-profile');
  });
  it('refuses providers without a CLI mode', () => {
    expect(profileForProvider(PROFILES, 'devin-without-tui' as ProviderId)).toBeNull();
    expect(profileForProvider([...PROFILES, { ...GEMINI, id: 'antigravity', cli: 'antigravity' }], 'antigravity')).toBeNull();
  });
});

describe('starting an agent', () => {
  it('adds a cell to the active grid', async () => {
    runsOn('codex');
    expect(await start('unimux:reviewer', 'p')).toBe(true);
    expect(launchSpec).toHaveBeenCalledWith('unimux:reviewer', 'p');
    expect(grid()).toHaveLength(2);
    expect(grid()[1]).toMatchObject({ profileId: 'codex', agentRef: 'unimux:reviewer' });
    expect(store.getUi().focusedCellId).toBe(grid()[1].id);
  });

  it('makes the first grid of a project and the profile a provider lacks', async () => {
    seed(null);
    runsOn('qwen');
    expect(await start('unimux:reviewer', 'p')).toBe(true);
    expect(grid()).toHaveLength(1);
    expect(grid()[0]).toMatchObject({ profileId: 'qwen', agentRef: 'unimux:reviewer' });
  });

  it('starts nothing for a broken agent, a provider without a CLI mode or a full grid', async () => {
    launchSpec.mockResolvedValue({ ok: false, code: 'invalid' });
    expect(await start('unimux:bad', 'p')).toBe(false);
    launchSpec.mockRejectedValue(new Error('gone'));
    expect(await start('unimux:bad', 'p')).toBe(false);
    for (const provider of ['antigravity', 'grok']) {
      runsOn(provider);
      expect(await start('unimux:reviewer', 'p')).toBe(false);
    }
    expect(grid()).toHaveLength(1);
    store.update((s: any) => ({ ...s, projects: s.projects.map((p: any) => ({ ...p, tabs: p.tabs.map((t: any) => ({ ...t, cells: Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, profileId: 'claude' })) })) })) }));
    runsOn('claude');
    expect(await start('unimux:reviewer', 'p')).toBe(false);
    expect(grid()).toHaveLength(20);
  });

  it('takes over a cell in a new conversation and says so to the app', async () => {
    seed({ session: { cli: 'claude', id: 'old' } });
    runsOn('codex');
    expect(await start('project:p:reviewer', 'p', { cellId: 'cell' })).toBe(true);
    expect(grid()[0]).toMatchObject({ profileId: 'codex', agentRef: 'project:p:reviewer' });
    expect(spawnCell).toHaveBeenCalledTimes(1);
    expect(spawnCell.mock.calls[0][0]).toMatchObject({ cellId: 'cell', mode: 'new', agentRef: 'project:p:reviewer', sessionId: undefined });
    // Another profile is no agent any more.
    await act(async () => { actions.changeCellProfile('cell', 'claude'); });
    expect(grid()[0].agentRef).toBeUndefined();
  });

  it('leaves an SSH cell alone', async () => {
    seed({ ssh: { hostId: 'h' } });
    expect(await start('unimux:reviewer', 'p', { cellId: 'cell' })).toBe(false);
    expect(spawnCell).not.toHaveBeenCalled();
  });

  it('leaves a cell "Stop all agents" stopped before its start to the user, with its prompt', async () => {
    const early = (id: string) => seed({ id, startupPrompt: 'Start.' });
    // The stop comes while the start is on its way.
    early('late');
    spawnCell.mockResolvedValue({ ok: true, stopped: true });
    await act(async () => { actions.ensureStarted('late'); });
    expect(spawnCell.mock.calls[0][0]).toMatchObject({ cellId: 'late', byItself: true });
    expect(grid()[0].startupPrompt).toBe('Start.');
    // It comes before the window asks for the start.
    early('early');
    spawnCell.mockClear().mockResolvedValue({ ok: true });
    await act(async () => { actions.cellStopped('early'); actions.ensureStarted('early'); });
    expect(spawnCell).not.toHaveBeenCalled();
    await act(async () => { await actions.spawnCell('early', 'new'); });
    expect(spawnCell.mock.calls[0][0]).toMatchObject({ cellId: 'early', startupPrompt: 'Start.' });
    expect(spawnCell.mock.calls[0][0].byItself).toBeUndefined();
  });

  it('queues the instructions a CLI cannot take, once', async () => {
    seed({ profileId: 'gemini-profile', agentRef: 'unimux:reviewer', startupPrompt: 'Start.' });
    spawnCell.mockResolvedValue({ ok: true, promptViaQueue: true, queuedPrompt: 'Review.\n\nStart.', queuedInstructions: 7 });
    await act(async () => { await actions.spawnCell('cell', 'new'); });
    expect(grid()[0].promptQueue?.items.map((item) => item.text)).toEqual(['Review.\n\nStart.']);
    expect(grid()[0].startupPrompt).toBeUndefined();
    // They changed before the prompt went out: a skill was turned off.
    spawnCell.mockResolvedValue({ ok: true, promptViaQueue: true, queuedPrompt: 'Look.', queuedInstructions: 5 });
    for (let i = 0; i < 2; i++) await act(async () => { await actions.spawnCell('cell', 'new'); });
    expect(grid()[0].promptQueue?.items.map((item) => item.text)).toEqual(['Look.\n\nStart.']);
  });
});

describe('a CLI that was started with its prompt', () => {
  it('is known to the terminal, unless it only resumed', async () => {
    const { terminals } = await import(/* @vite-ignore */ `${base}terminals/TerminalManager`);
    const given = vi.spyOn(terminals, 'promptGiven');
    seed({ profileId: 'codex', startupPrompt: 'Run the tests.' });
    spawnCell.mockResolvedValue({ ok: true, startedWithPrompt: true });
    await act(async () => { await actions.spawnCell('cell', 'new'); });
    expect(given.mock.calls).toEqual([['cell', false]]);
    expect(grid()[0].startupPrompt).toBeUndefined();
    spawnCell.mockResolvedValue({ ok: true, startedWithPrompt: false });
    await act(async () => { await actions.spawnCell('cell', 'resume'); });
    expect(given).toHaveBeenCalledTimes(1);
    // A role cell goes on with its tasks in the old conversation.
    seed({ profileId: 'codex', session: { cli: 'codex', id: 'old', confirmed: true } });
    spawnCell.mockResolvedValue({ ok: true, startedWithPrompt: true });
    await act(async () => { await actions.spawnCell('cell', 'resume'); });
    expect(given.mock.lastCall).toEqual(['cell', true]);
  });
});

describe('a cell whose terminal this window takes over', () => {
  it('goes on from what the window before knew, without an alert', async () => {
    const { terminals } = await import(/* @vite-ignore */ `${base}terminals/TerminalManager`);
    const heard = vi.fn();
    terminals.onStatus(heard);
    seed({ id: 'moved', profileId: 'claude' });
    cellSignals.mockResolvedValue({ up: true, hooked: true, draft: true, status: 'waiting', reason: 'done' });
    actions.setAliveAtStart(['moved']);
    await act(async () => { actions.ensureStarted('moved'); });
    expect(cellSignals).toHaveBeenCalledWith('moved');
    expect(spawnCell).not.toHaveBeenCalled();
    expect([terminals.status('moved'), terminals.hooked('moved')]).toEqual(['waiting', true]);
    expect(heard.mock.calls.map(([, status, prev, cause]) => [status, prev, cause])).toEqual([['waiting', 'idle', 'heuristic']]);
    expect(terminals.typedAt('moved')).toBeGreaterThan(0);
  });

  it('tells the backend of a text without Enter', async () => {
    const { terminals } = await import(/* @vite-ignore */ `${base}terminals/TerminalManager`);
    seed({ id: 'typed', profileId: 'claude' });
    actions.setAliveAtStart(['typed']);
    cellSignals.mockResolvedValue(null);
    await act(async () => { actions.ensureStarted('typed'); });
    terminals.paste('typed', 'fix', false, { focus: false });
    terminals.paste('typed', ' the tests', false, { focus: false });
    terminals.submit('typed');
    expect(reportDraft.mock.calls).toEqual([['typed', true], ['typed', false]]);
    expect(reportEntered.mock.calls, 'unimux sent it').toEqual([['typed', false]]);
  });

  it('only the Enter of the user after a text of theirs is a word to the agent', async () => {
    seed({ id: 'own' });
    cellSignals.mockResolvedValue(null);
    await act(async () => { actions.ensureStarted('own'); });
    const { terminals } = await import(/* @vite-ignore */ `${base}terminals/TerminalManager`);
    const type = (data: string) => (terminals as any).entries.get('own').term.input(data, true);
    reportEntered.mockClear();
    // A menu is no text, nor is a paste with line breaks.
    type('\x1b[B'); type('\r');
    type('\x1b[200~one\rtwo\x1b[201~');
    expect(reportEntered).not.toHaveBeenCalled();
    type('\r');
    expect(reportEntered.mock.calls).toEqual([['own', true]]);
    type('\r');
    type('fix'); type(' it'); type('\r');
    expect(reportEntered.mock.calls).toEqual([['own', true], ['own', true]]);
    // What unimux pasted and sent is its own, and what it left for the user to send is theirs.
    terminals.paste('own', 'a task\nof two lines', false, { focus: false });
    terminals.submit('own');
    expect(reportEntered).toHaveBeenLastCalledWith('own', false);
    terminals.paste('own', 'a prompt', false, { focus: false });
    type('\r');
    expect(reportEntered).toHaveBeenLastCalledWith('own', true);
    expect(reportEntered).toHaveBeenCalledTimes(4);
  });

  it('an answer to the CLI and a text that is gone again are no word to the agent', async () => {
    seed({ id: 'menu', profileId: 'claude' });
    cellSignals.mockResolvedValue(null);
    await act(async () => { actions.ensureStarted('menu'); });
    const { terminals } = await import(/* @vite-ignore */ `${base}terminals/TerminalManager`);
    const type = (...keys: string[]) => keys.forEach((key) => (terminals as any).entries.get('menu').term.input(key, true));
    reportEntered.mockClear();
    // Of a CLI that says nothing a digit is an answer.
    type('1', '\r');
    for (const gone of [['a', 'b', '\x7f', '\x7f'], ['a', 'b', '\x1b'], ['a', 'b', '\x03'], ['a', 'b', '\x15'], ['\x1b[200~ab\x1b[201~', '\x17'], ['\x7f', '\x7f', 'a', 'b', '\x7f\x7f']]) type(...gone, '\r');
    expect(reportEntered).not.toHaveBeenCalled();
    type('a', 'b', 'c', '\x7f', '\r');
    expect(reportEntered).toHaveBeenCalledTimes(1);
    // What answers a question of the CLI, however long it is.
    terminals.hook('menu', 'prompt');
    terminals.hook('menu', 'notify', { kind: 'question', immediate: true });
    type('2', 'b', 'l', 'u', 'e', '\r');
    expect(reportEntered).toHaveBeenCalledTimes(1);
    terminals.hook('menu', 'notify', { kind: 'question', immediate: true });
    type('2');
    terminals.hook('menu', 'stop');
    type('g', 'o', '\r');
    expect(reportEntered).toHaveBeenCalledTimes(2);
    // After Esc at a question they write to the agent again.
    terminals.hook('menu', 'notify', { kind: 'question', immediate: true });
    type('\x1b', 'g', 'o', '\r');
    expect(reportEntered).toHaveBeenCalledTimes(3);
  });

  it('tells of every key that breaks a turn off', async () => {
    seed({ id: 'broken', profileId: 'claude' });
    cellSignals.mockResolvedValue(null);
    await act(async () => { actions.ensureStarted('broken'); });
    const { terminals } = await import(/* @vite-ignore */ `${base}terminals/TerminalManager`);
    const { term } = (terminals as any).entries.get('broken');
    reportInterrupted.mockClear();
    term.input('\x1b[A', true);
    term.input('x', true);
    expect(reportInterrupted).not.toHaveBeenCalled();
    term.input('\x1b', true);
    term.input('\x03', true);
    expect(reportInterrupted.mock.calls).toEqual([['broken'], ['broken']]);
    // The button for all agents of a grid presses the same key.
    store.setUi({ statuses: { broken: 'working' } });
    (await import(/* @vite-ignore */ `${base}gridActions`)).interruptGridAgents('p', 't');
    expect(reportInterrupted).toHaveBeenCalledTimes(3);
  });
});

describe('the menu of a cell', () => {
  const entry = (agentRef: string, provider: string | null = null, o: Partial<AgentEntry> = {}): AgentEntry => ({
    agentRef, scope: agentRef.split(':')[0] as AgentEntry['scope'], projectId: null, path: null, hash: '', readByClaude: false, problems: [], editable: true,
    def: { name: 'x', unimux: provider && { provider } } as unknown as AgentDefinition, ...o,
  });

  it('offers the user\'s agents a cell can run', async () => {
    list.mockResolvedValue([
      entry('builtin:claude', 'claude', { editable: false }), entry('unimux:reviewer'), entry('user:reviewer'), entry('project:p:deploy', 'codex'),
      entry('user:broken', null, { editable: false }), entry('unimux:no-cli', 'antigravity'),
    ]);
    const agents = await cells.cellAgents('p');
    expect(agents.map((a: any) => [a.agentRef, a.name, a.place])).toEqual([
      ['project:p:deploy', 'deploy', undefined], ['unimux:reviewer', 'reviewer', 'unimux'], ['user:reviewer', 'reviewer', 'Dla mnie'],
    ]);
    const { start: rows, drop } = cells.agentChoices({ id: 'cell', agentRef: 'user:reviewer' }, 'p', agents);
    expect(drop.testId).toBe('cell-agent-none');
    expect(rows.filter((i: any) => i.checked).map((i: any) => i.id)).toEqual(['user:reviewer']);
    // Without an answer the ones last read stay.
    list.mockRejectedValue(new Error('gone'));
    expect(await cells.cellAgents('p')).toEqual(agents);
  });

  it('calls an agent by the name its file gives it, also when it does not start', async () => {
    const named = (agentRef: string, displayName: string) => entry(agentRef, null, { def: { name: 'x', unimux: { provider: null, displayName } } as unknown as AgentDefinition });
    list.mockResolvedValue([entry('builtin:codex', 'codex', { editable: false }), named('unimux:rev-fast', 'Reviewer'), named('unimux:rev-slow', 'reviewer'), named('user:qa', 'QA friend'), named('user:mine', 'Codex')]);
    const agents = await cells.cellAgents('p');
    expect(Object.fromEntries(agents.map((a: any) => [a.agentRef, [a.name, a.place]]))).toEqual({
      'unimux:rev-fast': ['Reviewer', 'rev-fast, unimux'], 'unimux:rev-slow': ['reviewer', 'rev-slow, unimux'], 'user:qa': ['QA friend', undefined], 'user:mine': ['Codex', 'mine, Dla mnie'],
    });
    launchSpec.mockResolvedValue({ ok: false, code: 'invalid' });
    expect(await start('user:qa', 'p')).toBe(false);
    const { toastRows } = await import(/* @vite-ignore */ `${base}ui/Toast`);
    expect(toastRows().at(-1).text).toContain('QA friend');
  });

  it('is not there without agents, and lets a cell drop one whose file is gone', async () => {
    expect(cells.agentChoices({ id: 'cell' }, 'p', [])).toEqual({ start: [], drop: null });
    seed({ agentRef: 'unimux:gone', session: { cli: 'claude', id: 'old' } });
    const { start: rows, drop } = cells.agentChoices(grid()[0], 'p', []);
    expect([rows, drop.testId]).toEqual([[], 'cell-agent-none']);
    await act(async () => { drop.onSelect(); });
    expect(grid()[0].agentRef).toBeUndefined();
    expect(spawnCell.mock.calls[0][0]).toMatchObject({ mode: 'resume', sessionId: 'old', agentRef: undefined });
  });
});
