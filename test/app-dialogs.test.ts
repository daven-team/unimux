// @vitest-environment jsdom
// The app dialogs on the Dialog primitive (1.3.0, components/Modals.tsx): their hooks, keys, focus and layers.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let store: any; let Modals: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  const sessions = [{ cli: 'claude', id: 's1', title: 'Fix the login', updatedAt: Date.now(), cwd: 'C:/p' }];
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, listSessions: async () => sessions, getUsage: async () => ({ providers: [] }),
    applyStateEdit: async (edit: { id: string }) => ({ revision: 1, editId: edit.id }),
    // The answered revision never moves on, so the store may ask for the full state: it never comes.
    loadSnapshot: () => new Promise(() => undefined),
    installOptions: async () => ({ cli: 'claude', options: [] }), installCurrent: async () => null,
  };
  const noNews = async () => ({ entries: [], stale: false });
  vi.stubGlobal('mc', new Proxy({ getChangelog: noNews, savedChangelog: noNews, ...answers } as Record<string, unknown>, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  ({ Modals } = await import(/* @vite-ignore */ `${base}components/Modals`));
}, 60000);

afterEach(async () => {
  await act(async () => { store.setUi({ dialog: null, modal: null, install: null }); });
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const start = async () => { mounted = await mount(h(Modals)); };
const ask = async <T>(run: () => Promise<T>): Promise<{ answer: Promise<T> }> => {
  let answer!: Promise<T>;
  await act(async () => { answer = run(); });
  return { answer };
};
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const seedProject = () => act(async () => {
  store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'p', snippets: [], projects: [{
    id: 'p', name: 'Alpha', path: 'C:/p', color: '#3b82f6', tabs: [],
    archive: [{ id: 'old', name: 'Old grid', closedAt: Date.now(), layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: 'c', profileId: 'shell' }] }],
  }] } }));
});

describe('the prompt', () => {
  it('selects its value, submits on Enter and gives null on Esc', async () => {
    await start();
    const first = await ask<string | null>(() => store.askText('Name', 'old'));
    const input = tid('dialog-prompt-input') as HTMLInputElement;
    expect([document.activeElement === input, input.selectionStart, input.selectionEnd]).toEqual([true, 0, 3]);
    expect([tid('dialog-prompt')!.getAttribute('role'), tid('dialog-prompt-title')!.textContent, !!tid('dialog-prompt-foot')]).toEqual(['dialog', 'Name', true]);
    expect(await axeViolations(tid('dialog-prompt')!)).toEqual([]);
    await typeInto(input, 'new');
    // The focus is back on the opener before the keypress of the same Enter, which would click it again.
    let prevented = false;
    const seen = (e: Event) => { prevented = e.defaultPrevented; };
    window.addEventListener('keydown', seen, { once: true });
    await press(input, 'Enter');
    expect(prevented).toBe(true);
    expect(await first.answer).toBe('new');
    const second = await ask<string | null>(() => store.askText('Name'));
    await press(tid('dialog-prompt-input')!, 'Escape');
    expect([await second.answer, tid('dialog-prompt')]).toEqual([null, null]);
  });
});

describe('the confirm', () => {
  it('one plain answer opens on that answer', async () => {
    await start();
    const { answer } = await ask(() => store.askChoice('Push?', 'to origin', [{ label: 'Push', value: 'push', primary: true }]));
    expect(document.activeElement).toBe(tid('confirm-ok'));
    expect([tid('dialog-confirm-title')!.textContent, tid('dialog-confirm-body')!.textContent, tid('dialog-confirm-foot')!.querySelectorAll('button').length]).toEqual(['Push?', 'to origin', 2]);
    await click(tid('confirm-ok')!);
    expect(await answer).toBe('push');
  });

  it('the cross says what it does when closing the question decides something', async () => {
    await start();
    const cross = () => tid('dialog-confirm-close')!.getAttribute('aria-label');
    const actions = [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }];
    await ask(() => store.askChoice('T', '', actions, { cancelLabel: null, closeLabel: 'Keep it' }));
    expect(cross()).toBe('Keep it');
    await ask(() => store.askChoice('T', '', actions, { cancelLabel: null }));
    expect(cross()).toBe('Zamknij');
  });

  it('a removal opens on Cancel and keeps its hooks', async () => {
    await start();
    const { answer } = await ask(() => store.askChoice('Remove?', 'All of it.', [{ label: 'Remove', value: 'yes', danger: true }]));
    expect(document.activeElement).toBe(tid('confirm-cancel'));
    const ok = tid('confirm-ok')!;
    expect([ok.dataset.value, ok.dataset.danger, ok.className.includes('ui-button--danger')]).toEqual(['yes', 'true', true]);
    await click(tid('confirm-cancel')!);
    expect(await answer).toBeNull();
  });

  it('shows the address, the check and the left action, and passes the check on', async () => {
    await start();
    const { answer } = await ask(() => store.askChoiceChecked('Open?', '', [
      { label: 'Copy', value: 'copy', side: 'left' }, { label: 'Open', value: 'open', primary: true, hint: 'Enter' },
    ], 'Trust it', { url: 'https://example.com/x' }));
    expect(document.activeElement).toBe(tid('confirm-ok'));
    expect(tid('dialog-confirm-body')!.querySelector('b')!.textContent).toBe('example.com');
    expect([...tid('dialog-confirm-foot')!.querySelectorAll<HTMLElement>('button')].map((b) => b.dataset.testid)).toEqual(['confirm-action-copy', 'confirm-cancel', 'confirm-ok']);
    expect(await axeViolations(tid('dialog-confirm')!)).toEqual([]);
    await click(tid('dialog-confirm-check')!);
    await click(tid('confirm-ok')!);
    expect(await answer).toEqual({ value: 'open', checked: true });
  });
});

describe('layers', () => {
  it('Esc closes a question over the install over the sign-in one by one, and never a running install', async () => {
    await start();
    await act(async () => { store.setUi({ modal: { kind: 'changelog' } }); });
    await vi.waitFor(() => expect(tid('dialog-changelog')).not.toBeNull());
    await act(async () => { store.setUi({ install: { cli: 'claude', locked: false } }); });
    expect([!!tid('dialog-changelog'), !!tid('dialog-install')]).toEqual([true, true]);
    await ask(() => store.askChoice('Stop?', '', [{ label: 'Stop', value: 'stop', danger: true }]));
    const open = () => { const ui = store.getUi(); return [!!ui.dialog, !!ui.install, !!ui.modal]; };
    await press(document.body, 'Escape');
    expect(open()).toEqual([false, true, true]);
    await act(async () => { store.setUi({ install: { cli: 'claude', locked: true } }); });
    await press(document.body, 'Escape');
    expect(open()).toEqual([false, true, true]);
    await act(async () => { store.setUi({ install: { cli: 'claude', locked: false } }); });
    await press(document.body, 'Escape');
    expect(open()).toEqual([false, false, true]);
    await press(document.body, 'Escape');
    expect(open()).toEqual([false, false, false]);
  });
});

describe('the snippet variables', () => {
  it('fills the preview and submits on Enter', async () => {
    await start();
    const { answer } = await ask(() => store.askSnippetValues('Send', 'Review {{what}}', [{ name: 'what', value: '' }], []));
    const input = document.querySelector<HTMLInputElement>('[data-var="what"]')!;
    expect(document.activeElement).toBe(input);
    await typeInto(input, 'the diff');
    expect(tid('dialog-snippet-vars')!.querySelector('pre')!.textContent).toBe('Review the diff');
    expect(await axeViolations(tid('dialog-snippet-vars')!)).toEqual([]);
    await press(input, 'Enter');
    expect(await answer).toEqual({ what: 'the diff' });
  });
});

describe('the history', () => {
  it('lists the conversations and the closed grids, and Esc clears the query, then closes it', async () => {
    await seedProject();
    await start();
    await act(async () => { store.setUi({ modal: { kind: 'history', projectId: 'p' } }); });
    const dialog = tid('dialog-history')!;
    await vi.waitFor(() => expect(dialog.textContent).toContain('Fix the login'));
    const badges = () => [...dialog.querySelectorAll('[role="listitem"] .ui-badge, [role="listitem"] .ui-chip')].map((el) => el.textContent);
    expect(badges()).toEqual(['Claude Code']);
    expect(document.activeElement).toBe(dialog.querySelector('input'));
    expect(await axeViolations(dialog)).toEqual([]);
    await click(dialog.querySelectorAll('[role="tab"]')[1]);
    expect([...dialog.querySelectorAll('[role="listitem"]')].map((r) => r.querySelector('.ui-item-title')!.textContent)).toEqual(['Old grid']);
    expect(badges()).toEqual(['Terminal']);
    expect(await axeViolations(dialog)).toEqual([]);
    await typeInto(dialog.querySelector('input')!, 'zzz');
    // Like in every search field: the first Esc clears it, the next one closes.
    await press(dialog.querySelector('input')!, 'Escape');
    expect([dialog.querySelector('input')!.value, store.getUi().modal?.kind]).toEqual(['', 'history']);
    await press(dialog.querySelector('input')!, 'Escape');
    expect(store.getUi().modal).toBeNull();
  });

  it('shows what is taken from it, also when it stands over Settings', async () => {
    await seedProject();
    await start();
    await act(async () => { store.setUi({ settingsActive: true, modal: { kind: 'history', projectId: 'p' } }); });
    await click(tid('dialog-history')!.querySelectorAll('[role="tab"]')[1]);
    expect(store.getUi().settingsActive).toBe(true);
    await click(tid('dialog-history')!.querySelector('[role="listitem"]')!);
    expect(store.getUi()).toMatchObject({ settingsActive: false, modal: null });
    expect(store.getS().projects[0].tabs).toHaveLength(1);
  });
});

describe('the editors', () => {
  it('the project editor saves on the save shortcut and on Enter in the name', async () => {
    await seedProject();
    await start();
    const open = () => act(async () => { store.setUi({ modal: { kind: 'project', projectId: 'p' } }); });
    await open();
    const dialog = tid('dialog-project')!;
    const name = dialog.querySelector<HTMLInputElement>('#project-name')!;
    expect(document.activeElement).toBe(name);
    expect(await axeViolations(dialog)).toEqual([]);
    // The initial in a colour, or a picture of the user: no wall of emoji.
    expect([dialog.querySelector('.modals-icons'), /\p{Extended_Pictographic}/u.test(dialog.textContent!)]).toEqual([null, false]);
    await typeInto(name, 'Beta');
    const colors = dialog.querySelectorAll('.ui-swatch');
    await click(colors[1]);
    expect([...colors].filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([colors[1]]);
    await press(colors[1], 'Enter', { ctrlKey: true, code: 'Enter' });
    expect([store.useStore.getState().s.projects[0].name, store.getUi().modal]).toEqual(['Beta', null]);
    await open();
    await typeInto(document.querySelector<HTMLInputElement>('#project-name')!, 'Gamma');
    await press(document.querySelector('#project-name')!, 'Enter');
    expect(store.useStore.getState().s.projects[0].name).toBe('Gamma');
  });
});
