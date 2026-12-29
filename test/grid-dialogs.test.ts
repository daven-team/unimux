// @vitest-environment jsdom
// The new grid dialog, the prompt to many agents, the conversation export and the find bar on the design system (1.3.0): their
// hooks, keyboard, focus and layers.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
const openTab = vi.hoisted(() => vi.fn());
vi.mock('../src/renderer/src/actions', async (original) => ({ ...(await original<Record<string, unknown>>()), openTab }));
let h: any; let store: any; let Modals: any; let FindWidget: any; let ContextMenuHost: any;
let mounted: Mounted | null = null;
const exported = {
  ok: true, title: 'Fix the login', startedAt: 0, capped: false, cli: 'claude',
  items: [{ kind: 'user', text: 'Hello' }, { kind: 'tool', name: 'Bash', detail: 'npm test' }],
};

/** What an agent runs on, by its reference. */
const specs: Record<string, unknown> = { 'unimux:rev': { ok: true, spec: { provider: 'codex' } } };
let launchSpec = async (ref: string): Promise<unknown> => specs[ref] ?? { ok: false };
const agent = (agentRef: string, name: string) => ({ agentRef, scope: 'unimux', editable: true, problems: [], def: { name, description: '', unimux: { provider: 'codex', displayName: name } } });

/** The own agents of the user. */
let own: unknown[] = [];

beforeAll(async () => {
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, getUsage: async () => ({ providers: [] }), isGitRepo: async () => true,
    applyStateEdit: async (edit: { id: string }) => ({ revision: 1, editId: edit.id }), agentPrompt: async () => ({}),
    // The answered revision never moves on, so the store may ask for the full state: it never comes.
    loadSnapshot: () => new Promise(() => undefined),
    conversations: { exportData: async () => exported },
    catalog: { list: async () => own, launchSpec: (ref: string) => launchSpec(ref), onChanged: () => () => undefined },
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  ({ Modals } = await import(/* @vite-ignore */ `${base}components/Modals`));
  ({ FindWidget } = await import(/* @vite-ignore */ `${base}components/FindWidget`));
  ({ ContextMenuHost } = await import(/* @vite-ignore */ `${base}ui/ContextMenu`));
  const area = (col: number) => ({ col, row: 0, colSpan: 1, rowSpan: 1 });
  store.useStore.setState((st: any) => ({ s: {
    ...st.s, activeProjectId: 'p', snippets: [{ id: 'sn', name: 'Review', text: 'Review the diff' }],
    profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }, { id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }],
    settings: { ...st.s.settings, lastProfileId: 'claude' },
    presets: [{ id: 't', name: 'Pair', layout: { cols: 2, rows: 1, areas: [area(0), area(1)] }, cells: [{ profileId: 'claude', worktree: false, name: 'Api', dir: 'api', role: 'worker' }, { profileId: 'shell', worktree: false }] }],
    projects: [{ id: 'p', name: 'Alpha', path: 'C:/p', color: '#3b82f6', archive: [], activeTabId: 'g', tabs: [{
      id: 'g', name: 'Grid', layout: { cols: 2, rows: 1, areas: [area(0), area(1)] }, cells: [{ id: 'c1', name: 'Agent', profileId: 'claude' }, { id: 'c2', profileId: 'shell' }],
    }] }],
  } }));
}, 60000);

afterEach(async () => {
  await act(async () => { store.setUi({ dialog: null, modal: null }); });
  await mounted?.unmount();
  mounted = null;
  openTab.mockClear();
  document.body.innerHTML = '';
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const show = async (modal: unknown) => {
  mounted ??= await mount(h('div', null, h(Modals), h(ContextMenuHost)));
  await act(async () => { store.setUi({ modal }); });
};

describe('the new grid dialog', () => {
  const open = async () => {
    localStorage.clear();
    await show({ kind: 'grid', projectId: 'p' });
  };
  const values = (id: string) => (all(`[data-testid="${id}"]`) as HTMLInputElement[]).map((i) => i.value);
  const counts = () => all('[data-testid="dialog-grid-counts"] [role="radio"]');
  const chosen = () => counts().filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent);
  const cells = () => all('[data-testid="dialog-grid-cell"]');
  const who = () => cells().map((c) => c.getAttribute('aria-label')!.split(': ')[1]);
  /** Opens a menu, which reads the own agents first, and chooses in it. */
  const choose = async (button: Element, label: string) => {
    await click(button);
    await act(async () => { await vi.waitFor(() => expect(tid('context-menu')).not.toBeNull()); });
    await click(all('[data-testid="context-menu"] [role^="menuitem"]').find((i) => i.textContent!.startsWith(label))!);
  };

  it('asks how many and who, and folds the rest', async () => {
    await open();
    const dialog = tid('dialog-grid')!;
    expect([dialog.getAttribute('role'), dialog.getAttribute('aria-modal'), document.activeElement === tid('dialog-grid-count-4')]).toEqual(['dialog', 'true', true]);
    expect([counts().map((r) => r.textContent), chosen(), who()]).toEqual([['1', '2', '3', '4', '6', '9'], ['4'], ['Claude', 'Claude', 'Claude', 'Claude']]);
    for (const folded of ['names', 'own']) expect(tid(`dialog-grid-${folded}`)!.getAttribute('aria-expanded'), folded).toBe('false');
    expect([tid('dialog-grid-cells'), tid('dialog-grid-picker'), tid('dialog-grid-mark')]).toEqual([null, null, null]);
    expect(dialog.querySelectorAll('.ui-button--primary').length).toBe(1);
    expect(await axeViolations(dialog)).toEqual([]);
    await click(tid('dialog-grid-names')!);
    await click(tid('dialog-grid-cells-more')!);
    await click(tid('dialog-grid-own')!);
    expect(await axeViolations(dialog)).toEqual([]);
    await press(document.activeElement!, 'Escape');
    expect(store.getUi().modal).toBeNull();
  });

  it('starts with the count of the last grid, never with its template', async () => {
    await open();
    await press(document.activeElement!, 'ArrowRight');
    expect([chosen(), cells().length]).toEqual([['6'], 6]);
    // Opened over Settings from the palette: the grid is not made under them.
    store.setUi({ settingsActive: true });
    await click(tid('dialog-grid-create')!);
    await vi.waitFor(() => expect(openTab).toHaveBeenCalled());
    expect(store.getUi().settingsActive).toBe(false);
    await show({ kind: 'grid', projectId: 'p' });
    expect(chosen()).toEqual(['6']);
    await click(tid('grid-template-chip')!);
    await click(tid('dialog-grid-create')!);
    await vi.waitFor(() => expect(openTab).toHaveBeenCalledTimes(2));
    await show({ kind: 'grid', projectId: 'p' });
    expect([chosen(), who()[0]]).toEqual([['6'], 'Claude']);
  });

  it('chooses who works in all cells at once and in one by a press on it', async () => {
    await open();
    await choose(tid('dialog-grid-who')!, 'PowerShell');
    expect(new Set(who())).toEqual(new Set(['PowerShell']));
    await choose(cells()[1], 'Claude');
    expect([who(), tid('dialog-grid-who')!.textContent]).toEqual([['PowerShell', 'Claude', 'PowerShell', 'PowerShell'], 'Different ones']);
    await click(tid('dialog-grid-create')!);
    await vi.waitFor(() => expect(openTab).toHaveBeenCalled());
    expect(openTab.mock.calls[0][2].map((c: any) => c.profileId)).toEqual(['shell', 'claude', 'shell', 'shell']);
  });

  it('an own agent brings the profile of its provider, and one that cannot start changes nothing', async () => {
    own = [agent('unimux:rev', 'Reviewer'), agent('unimux:bad', 'Broken')];
    await open();
    await choose(cells()[0], 'Broken');
    await act(async () => { await vi.waitFor(() => expect(who()[0]).toBe('Claude')); });
    await choose(cells()[0], 'Reviewer');
    await act(async () => { await vi.waitFor(() => expect(who()[0]).toBe('Reviewer')); });
    await click(tid('dialog-grid-create')!);
    await vi.waitFor(() => expect(openTab).toHaveBeenCalled());
    const first = openTab.mock.calls[0][2][0];
    expect([first.agentRef, store.getS().profiles.find((p: any) => p.id === first.profileId).cli]).toEqual(['unimux:rev', 'codex']);
    own = [];
  });

  describe('an own agent whose file takes its time', () => {
    let tell: (spec: unknown) => void = () => undefined;
    const usual = launchSpec;
    beforeEach(() => {
      own = [agent('unimux:rev', 'Reviewer')];
      launchSpec = () => new Promise((resolve) => { tell = resolve; });
    });
    afterEach(() => { launchSpec = usual; own = []; });
    const answer = (spec: unknown) => act(async () => { tell(spec); await new Promise((resolve) => setTimeout(resolve, 0)); });
    const opened = () => openTab.mock.calls[0]?.[2].map((c: any) => c.agentRef ?? c.profileId);

    it('shows at once, and the grid opens with it and not with the one before', async () => {
      await open();
      await choose(cells()[0], 'Reviewer');
      expect(who()[0]).toBe('Reviewer');
      await click(tid('dialog-grid-create')!);
      expect([openTab.mock.calls.length, !!tid('dialog-grid')]).toEqual([0, true]);
      await answer({ ok: true, spec: { provider: 'codex' } });
      await vi.waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
      expect(opened()).toEqual(['unimux:rev', 'claude', 'claude', 'claude']);
    });

    it('never takes the place of what was chosen later', async () => {
      await open();
      await choose(tid('dialog-grid-who')!, 'Reviewer');
      await choose(cells()[1], 'PowerShell');
      await answer({ ok: true, spec: { provider: 'codex' } });
      expect(who()).toEqual(['Reviewer', 'PowerShell', 'Reviewer', 'Reviewer']);
    });

    it('leaves the one before, and the window open, when it cannot start', async () => {
      await open();
      await choose(cells()[0], 'Reviewer');
      await click(tid('dialog-grid-create')!);
      await answer({ ok: false });
      expect([who()[0], openTab.mock.calls.length, !!tid('dialog-grid')]).toEqual(['Claude', 0, true]);
    });
  });

  it('a count and another agent leave nothing of a template that no field shows', async () => {
    const before = store.getS().presets;
    const saved = { profileId: 'claude', worktree: false, role: 'coordinator', model: 'haiku', muted: true, color: '#ff0000', prompt: 'Lead it' };
    act(() => store.useStore.setState((st: any) => ({ s: { ...st.s, presets: [{ ...before[0], cells: [saved, saved] }] } })));
    try {
      await open();
      await click(tid('grid-template-chip')!);
      await choose(cells()[1], 'PowerShell');
      await click(tid('dialog-grid-create')!);
      await vi.waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
      // The template is still the one that is chosen: its own cell keeps what it says, the other agent is a fresh one.
      expect(openTab.mock.calls[0][2].map((c: any) => [c.role, c.model])).toEqual([['coordinator', 'haiku'], [undefined, undefined]]);
      await open();
      await click(tid('grid-template-chip')!);
      await click(tid('dialog-grid-count-1')!);
      await click(tid('dialog-grid-create')!);
      await vi.waitFor(() => expect(openTab).toHaveBeenCalledTimes(2));
      expect(JSON.parse(JSON.stringify(openTab.mock.calls[1][2]))).toEqual([{ profileId: 'claude', worktree: false, prompt: 'Lead it' }]);
    } finally { act(() => store.useStore.setState((st: any) => ({ s: { ...st.s, presets: before } }))); }
  });

  it('shows a task only on the cell of an agent, and has it again when an agent is chosen', async () => {
    await open();
    await click(tid('dialog-grid-names')!);
    await typeInto(tid('dialog-grid-cell-prompt') as HTMLInputElement, 'Fix the tests');
    const task = () => cells()[0].querySelector('.grid-dialog-cell-task')?.textContent ?? null;
    expect(task()).toBe('Fix the tests');
    await choose(cells()[0], 'PowerShell');
    expect([task(), cells()[0].title]).toEqual([null, '']);
    await choose(cells()[0], 'Claude');
    expect(task()).toBe('Fix the tests');
  });

  it('numbers the rows of the table and the cells of the preview alike', async () => {
    await open();
    const numbers = (of: string) => all(of).map((el) => el.textContent);
    expect(numbers('.grid-dialog-number')).toEqual([]);
    await click(tid('dialog-grid-names')!);
    expect([numbers('.grid-cells-number'), numbers('.grid-dialog-number')]).toEqual([['1', '2', '3', '4'], ['1', '2', '3', '4']]);
  });

  it('has a column for tasks only while an agent is in a cell', async () => {
    const lastWas = (lastProfileId: string) => act(async () => { store.useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, lastProfileId } } })); });
    const seen = () => [[...tid('dialog-grid-cells')!.querySelectorAll('.grid-dialog-label')].map((el) => el.textContent), all('[data-testid="dialog-grid-cell-prompt"]').length];
    await lastWas('shell');
    try {
      await open();
      await click(tid('dialog-grid-names')!);
      expect(seen()).toEqual([['Who', 'Name'], 0]);
      await click(tid('grid-template-chip')!);
      expect(seen()).toEqual([['Who', 'Name', 'Task'], 1]);
    } finally { await lastWas('claude'); }
  });

  it('the rows and the merge of an own layout change the grid', async () => {
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView');
    await open();
    await click(tid('dialog-grid-own')!);
    expect(shown.mock.contexts.at(-1), 'what a press opens comes into view').toBe(tid('dialog-grid-own')!.parentElement);
    shown.mockRestore();
    const rows = () => all('[data-testid="dialog-grid-row-count"] input') as HTMLInputElement[];
    await press(rows()[1], 'ArrowUp');
    expect([rows().map((r) => r.value), chosen(), cells().length]).toEqual([['2', '3'], [], 5]);
    await press(rows()[1], 'ArrowDown');
    expect([chosen(), cells().length]).toEqual([['4'], 4]);
    const merge = () => tid('dialog-grid-merge') as HTMLButtonElement;
    const marks = () => all('[data-testid="dialog-grid-mark"]');
    expect([merge().disabled, tid('dialog-grid-split')]).toEqual([true, null]);
    // What the marks are for is said where they are, also to who cannot reach a button that is off.
    expect(document.getElementById(marks()[0].getAttribute('aria-describedby')!)!.textContent).toBe('Select the cells that should become one');
    await click(marks()[0]);
    await click(marks()[1]);
    await click(merge());
    expect([cells().length, chosen(), marks().map((m) => m.getAttribute('aria-checked'))]).toEqual([3, [], ['false', 'false', 'false']]);
    await click(tid('dialog-grid-split')!);
    expect(cells().length).toBe(4);
    await click(tid('dialog-grid-picker')!.children[7]);
    expect(rows().map((r) => r.value)).toEqual(['3', '3']);
  });

  it('a template fills the cells with their roles unseen, and Enter in a name opens the grid under its name', async () => {
    await open();
    await click(tid('grid-template-chip')!);
    expect([tid('grid-template-chip')!.getAttribute('aria-pressed'), who(), tid('dialog-grid')!.textContent!.includes('Worker')]).toEqual(['true', ['Api, Claude', 'PowerShell'], false]);
    await click(tid('dialog-grid-names')!);
    await click(tid('dialog-grid-cells-more')!);
    expect([values('dialog-grid-cell-name'), values('dialog-grid-cell-dir')]).toEqual([['Api', ''], ['api', '']]);
    await press(tid('dialog-grid-cell-name')!, 'Enter');
    await vi.waitFor(() => expect(openTab).toHaveBeenCalled());
    const [project, , opened, name] = openTab.mock.calls[0];
    expect([project, name, opened.map((c: any) => c.role), store.getUi().modal]).toEqual(['p', 'Pair', ['worker', undefined], null]);
  });

  it('a ready count after a template takes its name away, not its cells', async () => {
    await open();
    await click(tid('grid-template-chip')!);
    await click(tid('dialog-grid-count-1')!);
    await click(tid('dialog-grid-create')!);
    await vi.waitFor(() => expect(openTab).toHaveBeenCalled());
    expect([openTab.mock.calls[0][2].length, openTab.mock.calls[0][3]]).toEqual([1, undefined]);
  });

  it('a saved prompt goes to one cell or to all agents, and Esc in a menu leaves the dialog open', async () => {
    await open();
    await choose(cells()[3], 'PowerShell');
    await click(tid('dialog-grid-names')!);
    await click(tid('dialog-grid-cell-snippet')!);
    await press(document.activeElement!, 'Escape');
    expect([tid('context-menu'), !!tid('dialog-grid')]).toEqual([null, true]);
    await choose(tid('dialog-grid-cell-snippet')!, 'Review');
    expect(values('dialog-grid-cell-prompt')).toEqual(['Review the diff', '', '']);
    await choose(tid('dialog-grid-prompt-all')!, 'Review');
    expect(values('dialog-grid-cell-prompt')).toEqual(Array(3).fill('Review the diff'));
  });

  it('the copies of all cells show a mixed state', async () => {
    await open();
    await click(tid('dialog-grid-names')!);
    await click(tid('dialog-grid-cells-more')!);
    const every = () => tid('dialog-grid-worktree-all')!.getAttribute('aria-checked');
    const each = () => all('[data-testid="dialog-grid-cell-worktree"]').map((c) => c.getAttribute('aria-checked'));
    expect(every()).toBe('false');
    await click(tid('dialog-grid-cell-worktree')!);
    expect([every(), each()]).toEqual(['mixed', ['true', 'false', 'false', 'false']]);
    await click(tid('dialog-grid-worktree-all')!);
    expect([every(), each()]).toEqual(['true', ['true', 'true', 'true', 'true']]);
  });

  it('a program that is not installed is said in the menu and stops nothing: its cell shows how to install it', async () => {
    await act(async () => { store.setUi({ cliStatus: { claude: { state: 'missing' } } }); });
    await open();
    await click(tid('dialog-grid-who')!);
    await act(async () => { await vi.waitFor(() => expect(tid('context-menu')).not.toBeNull()); });
    expect(all('[data-testid="grid-who-profile"]')[0].textContent).toBe('Claudenot installed');
    await press(document.activeElement!, 'Escape');
    await click(tid('dialog-grid-create')!);
    await vi.waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    await act(async () => { store.setUi({ cliStatus: {} }); });
  });

  it('saves the cells as a template from "..."', async () => {
    await open();
    await click(tid('dialog-grid-more')!);
    await click(tid('dialog-grid-save-template')!);
    await typeInto(tid('dialog-prompt')!.querySelector('input')!, 'Mine');
    await press(document.activeElement!, 'Enter');
    // For every project, without another question: the menu of the template keeps it to one.
    const saved = () => store.getS().presets.find((p: any) => p.name === 'Mine');
    expect([saved().cells.length, saved().projectId]).toEqual([4, undefined]);
    const { templateMenuItems } = await import(/* @vite-ignore */ `${base}templates`);
    const scope = () => (templateMenuItems(saved(), 'p') as any[]).find((item) => /everywhere|only-here/.test(item.id));
    expect(scope().label).toBe('Show only in this project');
    await act(async () => { scope().onSelect(); });
    expect([saved().projectId, scope().label]).toEqual(['p', 'Show in all projects']);
    await act(async () => { scope().onSelect(); });
    expect(saved().projectId).toBeUndefined();
    await act(async () => { store.useStore.setState((st: any) => ({ s: { ...st.s, presets: st.s.presets.filter((p: any) => p.name !== 'Mine') } })); });
  });
});

describe('the prompt to many agents', () => {
  it('opens on the prompt, counts the checked agents and closes on Esc with text in it', async () => {
    await show({ kind: 'agentPrompt', tabId: 'g' });
    const dialog = tid('dialog-agent-prompt')!;
    const text = tid('agent-prompt-text') as HTMLTextAreaElement;
    expect([document.activeElement === text, all('[data-testid^="agent-prompt-row-"]').length, tid('agent-prompt-name')!.textContent]).toEqual([true, 1, 'Agent']);
    expect(await axeViolations(dialog)).toEqual([]);
    const row = tid('agent-prompt-row-c1')!;
    expect([tid('agent-prompt-check')!.getAttribute('aria-checked'), row.dataset.state === 'off']).toEqual(['true', false]);
    await click(tid('agent-prompt-check')!);
    expect([tid('agent-prompt-check')!.getAttribute('aria-checked'), row.dataset.state, tid('agent-prompt-action')!.textContent]).toEqual(['false', 'off', '']);
    await typeInto(text, 'Run {{what}}');
    expect(tid('agent-prompt-vars')!.getAttribute('aria-checked')).toBe('true');
    await press(text, 'Escape');
    expect(store.getUi().modal).toBeNull();
  });
});

describe('the conversation export', () => {
  it('adds the tool calls on request and goes back to the search it came from', async () => {
    await show({ kind: 'convExport', source: { cli: 'claude', id: 'x' }, back: 'conversations' });
    await vi.waitFor(() => expect(tid('conv-export-preview')).not.toBeNull());
    expect(await axeViolations(tid('dialog-conv-export')!)).toEqual([]);
    expect(tid('conv-export-preview')!.textContent).not.toContain('npm test');
    await click(tid('conv-export-tools')!);
    expect([tid('conv-export-tools')!.getAttribute('aria-checked'), tid('conv-export-preview')!.textContent!.includes('npm test')]).toEqual(['true', true]);
    await press(document.activeElement!, 'Escape');
    expect(store.getUi().modal).toEqual({ kind: 'conversations', restore: true });
  });
});

describe('the find bar', () => {
  const calls = { onQuery: vi.fn(), onToggle: vi.fn(), onNext: vi.fn(), onPrev: vi.fn(), onClose: vi.fn() };
  const props = { query: 'abc', toggles: { caseSensitive: true, wholeWord: false, regexp: false }, current: 0, total: 3, focusFind: 1, ...calls };
  const find = async (more: Record<string, unknown> = {}) => {
    for (const fn of Object.values(calls)) fn.mockClear();
    mounted = await mount(h(FindWidget, { ...props, ...more }));
    return tid('find-widget')!.querySelector('input')!;
  };
  const button = (name: string) => tid('find-widget')!.querySelector<HTMLButtonElement>(`[data-find="${name}"]`)!;

  it('Enter, Shift+Enter, F3 and Alt+C work from the field', async () => {
    const input = await find();
    expect([document.activeElement === input, input.selectionStart, input.selectionEnd]).toEqual([true, 0, 3]);
    await press(input, 'Enter');
    await press(input, 'Enter', { shiftKey: true });
    await press(input, 'F3');
    expect([calls.onNext.mock.calls.length, calls.onPrev.mock.calls.length]).toEqual([2, 1]);
    await press(input, 'c', { altKey: true, code: 'KeyC' });
    expect(calls.onToggle).toHaveBeenCalledWith('caseSensitive');
    expect([button('caseSensitive'), button('wholeWord')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(await axeViolations(tid('find-widget')!)).toEqual([]);
  });

  it('Esc closes the bar at once, also with text in the field and from a button', async () => {
    const input = await find();
    await press(input, 'Escape');
    expect([calls.onClose.mock.calls.length, calls.onQuery.mock.calls.length, input.value]).toEqual([1, 0, 'abc']);
    await press(button('next'), 'Escape');
    expect(calls.onClose).toHaveBeenCalledTimes(2);
  });

  it('the count stands in the field, and the steps are one group that can go under it in a narrow cell', async () => {
    const input = await find();
    const nav = button('prev').parentElement!;
    expect([nav.contains(button('next')), nav.contains(button('close')), nav.contains(input), nav.contains(tid('find-count'))]).toEqual([true, true, false, false]);
    expect(input.closest('.find-field')!.contains(tid('find-count'))).toBe(true);
  });

  it('without matches the steps are off and the count is marked', async () => {
    await find({ total: 0, current: null });
    expect([button('next').disabled, button('prev').disabled, tid('find-count')!.dataset.empty]).toEqual([true, true, 'true']);
  });

  it('the replace row replaces on Enter and all on Ctrl+Alt+Enter', async () => {
    const replace = { open: true, value: 'x', onValue: vi.fn(), onOpen: vi.fn(), onReplace: vi.fn(), onReplaceAll: vi.fn() };
    await find({ replace, focusReplace: 1 });
    const field = tid('find-widget')!.querySelectorAll('input')[1];
    expect(document.activeElement).toBe(field);
    await press(field, 'Enter');
    await press(field, 'Enter', { ctrlKey: true, altKey: true });
    expect([replace.onReplace.mock.calls.length, replace.onReplaceAll.mock.calls.length]).toEqual([1, 1]);
    expect(button('expand').getAttribute('aria-expanded')).toBe('true');
    await click(button('expand'));
    expect(replace.onOpen).toHaveBeenCalledWith(false);
  });
});
