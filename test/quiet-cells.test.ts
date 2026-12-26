// @vitest-environment jsdom
// The quiet cells of a grid (1.3.0): what the header says and when, its buttons for the keyboard, the menu of eight rows, the
// numbers for Ctrl+1 to 9, the one line of the queue and the cards that stand in for a terminal.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROFILES } from '../src/shared/profiles';
import type { StartScreen } from '../src/shared/startScreen';
import { defaultState, updateSettings } from '../src/shared/state';
import type { Cell } from '../src/shared/types';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let store: any; let CellView: any; let CellStartCard: any; let PromptQueueBar: any; let SshCellCard: any; let ContextMenuHost: any;
let turns: any; let ssh: any; let terminals: any; let HOLD_MS: number; let queue: any;

beforeAll(async () => {
  const mc: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined), features: async () => ({}), catalog: { list: async () => [], onChanged: () => () => undefined } };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  h = (await import('react')).createElement;
  store = await load('store');
  turns = await load('turnTimer');
  ssh = await load('sshStore');
  queue = await load('promptQueue');
  ({ terminals } = await load('terminals/TerminalManager'));
  ({ CellView } = await load('components/CellView'));
  ({ CellStartCard } = await load('components/CellStartCard'));
  ({ PromptQueueBar } = await load('components/PromptQueueBar'));
  ({ SshCellCard } = await load('components/ssh/SshCellCard'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
  ({ HOLD_MS } = await load('cellNumbers'));
  // The terminal itself is not what is looked at here.
  vi.spyOn(terminals, 'has').mockReturnValue(false);
  vi.spyOn(terminals, 'stage').mockReturnValue(() => undefined);
  vi.spyOn(terminals, 'detach').mockReturnValue(undefined);
}, 60000);

const LAYOUT = { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] };
const HOST = { id: 'h1', label: 'web-1', address: '10.0.0.1', port: 22, username: 'ada', auth: 'password' };
function seed(cell: Partial<Cell> = {}): Cell {
  const made: Cell = { id: 'cell', profileId: 'claude', name: 'Storefront', ...cell };
  const s = updateSettings(defaultState('win32'), { language: 'pl' });
  store.useStore.setState({ s: {
    ...s, profiles: DEFAULT_PROFILES, activeProjectId: 'p', sshHosts: [HOST],
    projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{ id: 't', name: 'T', layout: LAYOUT, cells: [made] }] }],
  } });
  return made;
}

let mounted: Mounted | null = null;
beforeEach(() => {
  store.setUi({ statuses: {}, statusDetails: {}, failures: {}, waits: {}, cellErrors: {}, cliStatus: {}, heldCells: {}, focusedCellId: null });
  turns.useTurns.setState({ marks: {} });
  ssh.useSshStore.setState({ sessions: {}, prompts: {} });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.useRealTimers();
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
const show = async (...nodes: unknown[]) => { mounted = await mount(h('div', null, ...nodes, h(ContextMenuHost))); };
const cellView = (cell: Cell, index = 0) => h(CellView, { cell, index, style: {}, maximized: false });
const ui = (patch: object) => act(async () => store.setUi(patch));
const status = (value: string, more: object = {}) => ui({ statuses: { cell: value }, statusDetails: {}, failures: {}, waits: {}, ...more });
/** The words of the header: the name, then what it says. */
const says = () => [...tid('cell-head-cell')!.querySelectorAll('.cell-state, .cell-turn-time, .cell-restart')].map((el) => el.textContent);
const hasMark = () => tid('cell-head-cell')!.querySelector('.cell-mark') !== null;

describe('the header of a cell', () => {
  it('says nothing at rest and after a finished turn that was read', async () => {
    await show(cellView(seed()));
    expect([says(), hasMark()]).toEqual([[], false]);
    await status('waiting', { waits: { cell: { kind: 'done', since: 1 } } });
    expect([says(), hasMark()]).toEqual([['Gotowe'], true]);
    await ui({ waits: { cell: { kind: 'done', since: 1, seenAt: 2 } } });
    expect([says(), hasMark()]).toEqual([[], false]);
  });

  it('keeps a question and a failure until something follows, also once read', async () => {
    await show(cellView(seed()));
    await status('waiting', { statusDetails: { cell: { kind: 'permission', tool: 'Bash' } }, waits: { cell: { kind: 'permission', since: 1, seenAt: 2 } } });
    expect([says(), hasMark()]).toEqual([['Czeka na zgodę: Bash'], true]);
    expect(tid('cell-head-cell')!.dataset.state).toBe('permission');
  });

  it('shows the time of a turn after 10 s, no word', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    turns.useTurnClock.setState({ now: 1_000_000 });
    turns.useTurns.setState({ marks: { cell: { since: 1_000_000 } } });
    await show(cellView(seed()));
    await status('working');
    expect([says(), hasMark()]).toEqual([[], true]);
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(says()).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(says()).toEqual(['0:12']);
  });

  it('offers an agent that ended its way back', async () => {
    await show(cellView(seed({ session: { cli: 'claude', id: 's' } })));
    await status('exited', { statusDetails: { cell: { kind: 'exit-code', code: 1 } } });
    expect(says()).toEqual(['Uruchom ponownie']);
    expect(tid('cell-restart-cell')!.title).toContain('kod wyjścia 1');
  });

  it('has three buttons, always there for the keyboard', async () => {
    await show(cellView(seed()));
    const buttons = [...tid('cell-head-cell')!.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Claude', 'Więcej', expect.stringContaining('Maksymalizuj'), 'Zamknij komórkę']);
    for (const button of buttons) {
      expect(button.tabIndex).toBe(0);
      button.focus();
      expect(document.activeElement).toBe(button);
    }
    expect(await axeViolations(tid('cell-head-cell')!)).toEqual([]);
  });

  it('tells in the tooltip of an SSH cell why there is no connection', async () => {
    await show(cellView(seed({ ssh: { hostId: 'h1' }, name: undefined })));
    await act(async () => { ssh.useSshStore.setState({ sessions: { cell: { cellId: 'cell', phase: 'error', error: 'timeout' } } }); });
    expect(tid('ssh-host')!.title).toContain('Przekroczono czas połączenia');
    expect(tid('ssh-host')!.textContent).toContain('W1');
  });
});

describe('the menu of a cell', () => {
  const openMenu = async () => { await click(tid('cell-menu-cell')); await act(() => vi.waitFor(() => expect(document.querySelector('.ui-menu')).not.toBeNull())); };
  it('has eight rows at most, the roles behind "Więcej"', async () => {
    await show(cellView(seed({ session: { cli: 'claude', id: 's' } })));
    // A wide header: jsdom measures 0 px, which is a narrow one.
    Object.defineProperty(tid('cell-head-cell'), 'offsetWidth', { value: 600 });
    await openMenu();
    const labels = [...document.querySelectorAll('.ui-menu [role^="menuitem"]')].map((row) => row.textContent ?? '');
    expect(labels.length).toBeLessThanOrEqual(8);
    expect(labels[0]).toContain('Zmień nazwę');
    expect(labels.at(-1)).toContain('Zamknij komórkę');
    expect(labels.join()).not.toMatch(/Koordynator|MCP|Maksymalizuj/);
    await click(tid('cell-more'));
    expect(document.body.textContent).toContain('Koordynator');
    expect(document.body.textContent).not.toContain('MCP');
  });

  it('has the size in a narrow cell, whose header has no room for its button', async () => {
    await show(cellView(seed()));
    await openMenu();
    expect(document.querySelector('.ui-menu')!.textContent).toContain('Maksymalizuj');
  });
});

describe('the numbers of the cells', () => {
  const isShown = () => document.documentElement.hasAttribute('data-cell-numbers');

  it('show while Ctrl alone is held, not in a shortcut', async () => {
    vi.useFakeTimers();
    await show(cellView(seed(), 2));
    expect(tid('cell-head-cell')!.querySelector('.cell-number')!.textContent).toBe('3');
    await press(document.body, 'Control');
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(isShown()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(isShown()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }));
    expect(isShown()).toBe(false);
    await press(document.body, 'Control');
    await press(document.body, 'c', { ctrlKey: true });
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(isShown()).toBe(false);
  });
});

describe('the queue under a cell', () => {
  const items = [{ id: 'q1', text: 'Fix the tests', addedAt: 1 }, { id: 'q2', text: 'Then the docs', addedAt: 2 }] as never;

  it('is one line: how many, the next one and a pause', async () => {
    const cell = seed({ promptQueue: { items } });
    await show(h(PromptQueueBar, { cell }));
    expect(tid('queue-open')!.querySelector('.queue-count')!.textContent).toBe('2 w kolejce');
    expect(tid('queue-open')!.querySelector('.queue-next')!.textContent).toBe('Fix the tests');
    expect([...tid('queue-bar')!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([expect.stringContaining('2 w kolejce'), 'Wstrzymaj kolejkę']);
    await click(tid('queue-open'));
    expect(tid('queue-panel')).not.toBeNull();
    await act(async () => queue.closeQueue());
  });

  it('has a word only when it does not go on by itself', async () => {
    const cell = seed({ promptQueue: { items, paused: 'limit' } });
    await show(h(PromptQueueBar, { cell }));
    expect(tid('queue-open')!.querySelector('.queue-state')!.textContent).toBe('czeka na limit');
    expect(tid('queue-bar')!.querySelector('[aria-label="Wznów kolejkę"]')).not.toBeNull();
  });
});

describe('the cards in a cell', () => {
  const start = (screen: StartScreen) => h(CellStartCard, { cellId: 'cell', cli: 'claude', name: 'Claude Code', screen, onRestart });
  const onRestart = vi.fn();
  const starting = { phase: 'starting', resumed: false } as unknown as StartScreen;

  it('says who starts, and shows the way to the terminal only after 8 s', async () => {
    vi.useFakeTimers();
    seed();
    await show(start(starting));
    expect(tid('cell-start')!.textContent).toBe('Uruchamiam Claude Code…');
    await act(async () => { vi.advanceTimersByTime(7_999); });
    expect(tid('cell-start')!.querySelector('button')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(tid('cell-start')!.querySelector('button')!.textContent).toBe('Pokaż terminal');
  });

  it('gives a click on it to the terminal under it', async () => {
    const focus = vi.spyOn(terminals, 'focus').mockReturnValue(undefined);
    await show(start(starting));
    await act(async () => { tid('cell-start')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
    expect(focus).toHaveBeenCalledWith('cell');
    focus.mockRestore();
  });

  it('turns into what went wrong in one sentence, the output folded', async () => {
    await show(start({ phase: 'failed', code: 1, errorLines: ['Unknown option --x'], tail: ['> claude --x', 'Unknown option --x'] } as unknown as StartScreen));
    expect(tid('cell-start')!.querySelector('.cell-card__title')!.textContent).toBe('Nie udało się uruchomić Claude Code');
    expect(tid('cell-start')!.querySelector('.cell-card__text')!.textContent).toBe('Unknown option --x');
    expect(tid('cell-start-tail')).toBeNull();
    await click(tid('cell-start-toggle'));
    expect(tid('cell-start-tail')!.textContent).toContain('> claude --x');
    expect(tid('cell-start')!.querySelectorAll('.ui-button--primary')).toHaveLength(1);
    await click(tid('cell-start')!.querySelector('.ui-button--primary'));
    expect(onRestart).toHaveBeenCalled();
    expect(await axeViolations(tid('cell-start')!)).toEqual([]);
  });

  it('of an SSH cell without a connection has the host and "Połącz"', async () => {
    await show(h(SshCellCard, { cellId: 'cell', host: HOST, session: undefined, prompt: undefined }));
    expect(tid('ssh-card')!.textContent).toBe('web-1RozłączonoPołącz');
    await mounted!.unmount();
    // A session that is over looks the same.
    await show(h(SshCellCard, { cellId: 'cell', host: HOST, session: { cellId: 'cell', phase: 'closed' }, prompt: undefined }));
    expect(tid('ssh-card')!.textContent).toBe('web-1RozłączonoPołącz');
  });
});

describe('the styles of a cell', () => {
  const file = (path: string) => readFileSync(`src/renderer/src/components/${path}`, 'utf8');
  const FILES = ['terminalCell.css', 'cellCard.css', 'cellStart.css', 'promptQueue.css', 'contextMeter.css', 'ssh/sshBar.css', 'ssh/sshConnect.css'];

  it('cost nothing beside a running terminal: no :has(), no blur, no moving shadow', () => {
    for (const name of FILES) {
      expect([name, file(name).match(/:has\(|backdrop-filter|blur\(|transition:[^;]*shadow/g)]).toEqual([name, null]);
    }
  });

  it('hide the buttons at rest without taking them from the keyboard', () => {
    const css = file('terminalCell.css');
    const atRest = css.match(/\.cell-head \.cell-actions \{[^}]*\}/)![0];
    expect(atRest).toContain('opacity: 0');
    expect(atRest).not.toMatch(/display: none|visibility/);
    expect(css).toContain('.terminal-cell:focus-within .cell-head .cell-actions');
  });
});
