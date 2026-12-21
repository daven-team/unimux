// @vitest-environment jsdom
// The new grid dialog, the prompt to many agents, the conversation export and the find bar on the design system (1.3.0): their
// hooks, keyboard, focus and layers.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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

beforeAll(async () => {
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, getUsage: async () => ({ providers: [] }), isGitRepo: async () => true,
    applyStateEdit: async (edit: { id: string }) => ({ revision: 1, editId: edit.id }), agentPrompt: async () => ({}),
    // The answered revision never moves on, so the store may ask for the full state: it never comes.
    loadSnapshot: () => new Promise(() => undefined),
    conversations: { exportData: async () => exported },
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
  const open = () => show({ kind: 'grid', projectId: 'p' });

  it('opens on the chosen size, is accessible and closes on Esc', async () => {
    await open();
    const dialog = tid('dialog-grid')!;
    expect([dialog.getAttribute('role'), dialog.getAttribute('aria-modal'), document.activeElement?.getAttribute('role'), document.activeElement?.textContent]).toEqual(['dialog', 'true', 'radio', '2×2']);
    for (const part of ['title', 'close', 'body', 'foot', 'cells', 'save-template', 'cancel', 'create']) expect(tid(`dialog-grid-${part}`), part).not.toBeNull();
    expect(await axeViolations(dialog)).toEqual([]);
    await press(document.activeElement!, 'Escape');
    expect(store.getUi().modal).toBeNull();
  });

  it('the ready layouts and the row editor change the grid', async () => {
    await open();
    const size = () => tid('dialog-grid-size')!.textContent;
    const checked = () => all('[role="radio"][aria-checked="true"]').map((r) => r.textContent);
    await press(document.activeElement!, 'ArrowRight');
    expect([size(), checked()]).toEqual(['3 × 2', ['3×2']]);
    const rows = () => all('[data-testid="dialog-grid-row-count"] input') as HTMLInputElement[];
    await press(rows()[1], 'ArrowDown');
    expect([size(), checked(), rows().map((r) => r.value)]).toEqual(['3+2', ['3+2'], ['3', '2']]);
    await click(tid('dialog-grid-body')!.querySelectorAll('.grid-dialog-row')[0].querySelectorAll('button')[0]);
    expect([size(), checked()]).toEqual(['2 × 2', ['2×2']]);
  });

  it('merges the cells marked in the preview', async () => {
    await open();
    const cells = () => all('[data-testid="dialog-grid-preview"] > button');
    const merge = tid('dialog-grid-merge') as HTMLButtonElement;
    expect([cells().length, merge.disabled]).toEqual([4, true]);
    await click(cells()[0]);
    await click(cells()[1]);
    expect(cells().map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false', 'false']);
    await click(merge);
    expect([cells().length, all('[role="radio"][aria-checked="true"]')]).toEqual([3, []]);
  });

  it('a template fills the cells, and Enter in the tab name opens the grid', async () => {
    await open();
    await click(tid('grid-template-chip')!);
    const dirs = () => (all('[data-testid="dialog-grid-cell-dir"]') as HTMLInputElement[]).map((i) => i.value);
    expect([dirs(), all('[data-testid="role-select"]').map((r) => r.dataset.role), (tid('dialog-grid-name') as HTMLInputElement).value]).toEqual([['api', ''], ['worker', ''], 'Pair']);
    await press(tid('dialog-grid-name')!, 'Enter');
    await vi.waitFor(() => expect(openTab).toHaveBeenCalled());
    expect([openTab.mock.calls[0][0], openTab.mock.calls[0][3], store.getUi().modal]).toEqual(['p', 'Pair', null]);
  });

  it('the role and snippet menus set the cell, and Esc in a menu leaves the dialog open', async () => {
    await open();
    await click(tid('role-select')!);
    await press(document.activeElement!, 'Escape');
    expect([tid('context-menu'), !!tid('dialog-grid')]).toEqual([null, true]);
    await click(tid('role-select')!);
    const items = all('[data-testid="context-menu-item"]');
    expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    await click(items[1]);
    expect(tid('role-select')!.dataset.role).toBe('coordinator');
    await click(tid('dialog-grid-cell-prompt')!.parentElement!.querySelector('button')!);
    await click(tid('context-menu-item')!);
    expect((tid('dialog-grid-cell-prompt') as HTMLInputElement).value).toBe('Review the diff');
  });

  it('the worktree check of all cells shows a mixed state', async () => {
    await open();
    const every = () => tid('dialog-grid-worktree-all')!.getAttribute('aria-checked');
    const each = () => all('[data-testid="dialog-grid-cell-worktree"]').map((c) => c.getAttribute('aria-checked'));
    expect(every()).toBe('false');
    await click(tid('dialog-grid-cell-worktree')!);
    expect([every(), each()]).toEqual(['mixed', ['true', 'false', 'false', 'false']]);
    await click(tid('dialog-grid-worktree-all')!);
    expect([every(), each()]).toEqual(['true', ['true', 'true', 'true', 'true']]);
  });
});

describe('the install window over the new grid dialog', () => {
  it('opens above the dialog from its missing CLI notice, takes the keyboard and goes first on Esc', async () => {
    await act(async () => { store.setUi({ cliStatus: { claude: { state: 'missing' } } }); });
    await show({ kind: 'grid', projectId: 'p' });
    const install = tid('dialog-grid-missing')!.querySelector('button')!;
    install.focus();
    await click(install);
    const overlay = tid('dialog-install')!.closest<HTMLElement>('[data-testid="modal-overlay"]')!;
    const scrim = tid('dialog-grid')!.parentElement!;
    // The same layer (jsdom has no stylesheet, so the rule is read from the file) and later in the body: it paints above.
    const css = readFileSync('src/renderer/src/components/modals.css', 'utf8');
    expect(css).toMatch(/\.modals-scrim\.is-over-dialogs \{ z-index: var\(--z-dialog\); \}/);
    expect([overlay.classList.contains('is-over-dialogs'), overlay.parentElement === document.body, scrim.parentElement === document.body]).toEqual([true, true, true]);
    expect(scrim.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(tid('dialog-install'));
    await press(document.activeElement!, 'Escape');
    expect([tid('dialog-install'), !!tid('dialog-grid'), document.activeElement === install]).toEqual([null, true, true]);
    await act(async () => { store.setUi({ cliStatus: {} }); });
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

  it('the count and the steps are one group that can go under the field in a narrow cell', async () => {
    const input = await find();
    const nav = tid('find-count')!.parentElement!;
    expect([nav.contains(button('prev')), nav.contains(button('next')), nav.contains(button('close')), nav.contains(input)]).toEqual([true, true, true, false]);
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
