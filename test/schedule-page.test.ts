// @vitest-environment jsdom
// The Schedule page and the dialog of a routine (1.3.0, plan 10).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEntry } from '../src/shared/catalog';
import { translate } from '../src/shared/i18n';
import type { Routine, RoutineRun, RoutineView } from '../src/shared/routines';
import { axeViolations, mount, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

type Answer = { ok: boolean; error?: string };
const routines = {
  list: vi.fn<() => Promise<RoutineView[]>>(),
  save: vi.fn<(routine: Routine) => Promise<Answer>>(),
  remove: vi.fn<(id: string) => Promise<Answer>>(),
  runNow: vi.fn<(id: string) => Promise<Answer>>(),
  history: vi.fn<(id: string) => Promise<RoutineRun[]>>(),
};
const listeners = new Map<string, Set<() => void>>();
const entry = (agentRef: string, more: object = {}): AgentEntry =>
  ({ agentRef, scope: 'builtin', editable: false, def: { name: agentRef.split(':')[1] }, ...more }) as unknown as AgentEntry;
const agents = [
  entry('builtin:claude'),
  entry('builtin:codex', { def: { name: 'codex', unimux: { provider: 'codex' } } }),
  entry('builtin:antigravity', { def: { name: 'antigravity', unimux: { provider: 'antigravity' } } }),
];
const mc: Record<string, unknown> = {
  platform: 'win32',
  routines,
  waits: { list: async () => [], close: async () => ({ ok: true }) },
  chat: { list: async () => [] },
  catalog: { list: async () => agents },
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: () => void) => {
    const set = listeners.get(channel) ?? new Set();
    listeners.set(channel, set.add(cb));
    return () => set.delete(cb);
  },
};

const HOUR = 3_600_000;
const view = (id: string, more: Partial<RoutineView> = {}): RoutineView => ({
  id, name: id, enabled: true, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'p' }, prompt: 'Check the build.',
  schedule: { kind: 'daily', time: '09:00' }, timezone: 'local', missedPolicy: 'skip', limitPolicy: 'waitForReset', quiet: false, maxRunsPerDay: 24,
  createdAt: 1, updatedAt: 1, nextRuns: [], lastRun: null, ...more,
});
const en = (key: string, params?: Record<string, string | number>) => translate('en', key as never, params);

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let page: any; let ui: any; let store: any; let toasts: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  Element.prototype.scrollIntoView = () => {};
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [page, ui, store, toasts] = await Promise.all([load('routines/SchedulePage'), load('ui'), load('store'), load('ui/Toast')]);
  h = (await import('react')).createElement;
}, 60000);

let mounted: Mounted | null = null;
beforeEach(() => {
  routines.list.mockReset().mockResolvedValue([]);
  routines.history.mockReset().mockResolvedValue([]);
  for (const call of [routines.save, routines.remove, routines.runNow]) call.mockReset().mockResolvedValue({ ok: true });
});
afterEach(async () => { await mounted?.unmount(); mounted = null; toasts.clearToasts(); });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const field = (id: string) => ($(id)!.matches('input, textarea') ? $(id)! : $(id)!.querySelector('input, textarea')!) as HTMLInputElement;
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });

/** The pages of the rail need the feature. */
async function enableAgentMode() {
  mc.features = async () => ({ agentMode: true });
  await (await import(/* @vite-ignore */ `${base}features`)).loadFeatures();
}

async function show(list: RoutineView[], settings: object = { routinesEnabled: true }) {
  routines.list.mockResolvedValue(list);
  store.useStore.setState((st: any) => ({
    s: {
      ...st.s,
      activeProjectId: 'p',
      projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }],
      profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888' }, { id: 'c1', name: 'Claude CLI', cli: 'claude', args: '', color: '#888' }],
      settings: { ...st.s.settings, language: 'en', routinesEnabled: undefined, ...settings },
    },
  }));
  mounted = await mount(h('div', null, h(page.SchedulePage), h(ui.ContextMenuHost), h(ui.ConfirmHost)));
  await settle();
}
/** Chooses an option of a `Select` as the user does. */
async function choose(id: string, value: string) {
  await click(id);
  await click(`select-option-${value}`);
}

describe('Schedule page', () => {
  it('shows the opt-in when routines are off', async () => {
    await show([], {});
    expect($('schedule-opt-in')!.textContent).toContain('The schedule runs agents without you and uses your subscription.');
    expect($('schedule-empty')).not.toBeNull();
    await click('schedule-turn-on');
    expect(store.getS().settings.routinesEnabled).toBe(true);
    expect($('schedule-opt-in')).toBeNull();
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('promises no run while the schedule is off', async () => {
    await show([view('r', { nextRuns: [Date.now() + HOUR] })], {});
    expect($('routine-row-r')).not.toBeNull();
    expect($('routine-next-r')).toBeNull();
    expect($('schedule-week')).toBeNull();
  });

  it('shows the week, the routines and their state', async () => {
    const lastRun: RoutineRun = { id: 'x', routineId: 'busy', dueAt: Date.now() - HOUR, status: 'skipped', reason: 'overlap' };
    await show([
      view('daily', { nextRuns: [Date.now() + 60_000] }),
      view('busy', { target: { kind: 'cell', projectId: 'gone', profileId: 'c1', cellMode: 'reuse' }, nextRuns: Array.from({ length: 50 }, (_, i) => Date.now() + i * 600_000), lastRun }),
    ]);
    expect(document.querySelectorAll('[data-testid^="schedule-day-"]')).toHaveLength(7);
    expect($('schedule-week')!.textContent).toContain('daily');
    expect($('schedule-week-cut')!.textContent).toContain('busy');
    expect($('schedule-week-cut')!.textContent).not.toContain('daily');
    const row = $('routine-row-busy')!;
    expect(row.textContent).toContain('Every day at 09:00');
    expect(row.textContent).toContain(`Claude CLI \u00b7 ${en('Usunięty projekt')}`);
    expect(row.textContent).toContain('The previous run was still going on.');
    expect($('routine-status-busy')!.dataset.status).toBe('skipped');
    expect($('routine-status-daily')).toBeNull();
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('opens on the routine of a clicked notification', async () => {
    const { openNotice } = await import(/* @vite-ignore */ `${base}openNotice`);
    const { forgetWanted } = await import(/* @vite-ignore */ `${base}routines/openRuns`);
    await enableAgentMode();
    openNotice({ kind: 'routine', routineId: 'b' });
    expect(store.getUi().railView).toBe('schedule');
    await show([view('a'), view('b')]);
    expect($('routine-history-b')).not.toBeNull();
    expect($('routine-history-a')).toBeNull();
    expect(document.activeElement).toBe($('routine-history-toggle-b'));
    // It was brought up once: the user may close it.
    await click('routine-history-toggle-b');
    expect($('routine-history-b')).toBeNull();
    await act(async () => { openNotice({ kind: 'routine', routineId: 'gone' });
      openNotice({ kind: 'thread', threadId: 'gone' }); });
    await settle();
    expect(toasts.toastRows().map(({ text }: any) => text).sort()).toEqual(['This routine no longer exists.', 'This thread no longer exists.']);
    forgetWanted();
  });

  it('names the agent of a routine as the user knows it, also in another project, and follows its file', async () => {
    const list = vi.spyOn(mc.catalog as { list: (id?: string) => Promise<AgentEntry[]> }, 'list');
    const own = (agentRef: string, displayName: string) => entry(agentRef, { scope: agentRef.split(':')[0], problems: [], editable: true, def: { name: 'x', unimux: { displayName } } });
    let fast = 'Reviewer';
    list.mockImplementation(async (id) => [...agents, own('unimux:rev-fast', fast), own('unimux:rev-slow', 'Reviewer'), ...(id === 'q' ? [own('project:q:qa', 'QA friend')] : [])]);
    const of = (id: string, agentRef: string) => view(id, { target: { kind: 'agent', agentRef, projectId: 'p' } });
    try {
      await show([of('a', 'unimux:rev-fast'), of('b', 'project:q:qa'), of('c', 'builtin:codex'), of('d', 'user:gone')]);
      const row = (id: string) => $(`routine-row-${id}`)!.textContent;
      expect(row('a')).toContain('Reviewer (rev-fast, unimux) \u00b7 Shop');
      expect(row('b')).toContain('QA friend \u00b7 Shop');
      expect(row('c')).toContain('Codex \u00b7 Shop');
      expect(row('d')).toContain('gone (unavailable) \u00b7 Shop');
      fast = 'Quick one';
      await act(async () => { for (const cb of listeners.get('catalog:changed') ?? []) cb(); });
      expect(row('a')).toContain('Quick one \u00b7 Shop');
      await click('routine-new');
      await settle();
      await click('routine-agent');
      expect($('select-option-unimux:rev-slow')!.textContent).toBe('Reviewer');
    } finally {
      list.mockRestore();
    }
  });

  it('turns a routine off, runs it, and tells why it could not', async () => {
    await show([view('r')]);
    await click('routine-enable-r');
    const saved = routines.save.mock.calls[0][0];
    expect(saved).toMatchObject({ id: 'r', enabled: false });
    expect(saved).not.toHaveProperty('nextRuns');
    expect(saved).not.toHaveProperty('lastRun');
    routines.runNow.mockResolvedValue({ ok: false, error: 'Automatyzacja jest wstrzymana.' });
    await click('routine-run-r');
    expect(routines.runNow).toHaveBeenCalledWith('r');
    expect(toasts.toastRows().at(-1).text).toBe(en('Automatyzacja jest wstrzymana.'));
  });

  it('copies a routine as one that is off, and deletes it after a question', async () => {
    await show([view('r')]);
    await click('routine-menu-r');
    await click('routine-menu-duplicate');
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ id: '', name: en('{name} (kopia)', { name: 'r' }), enabled: false }));
    await click('routine-menu-r');
    await click('routine-menu-remove');
    expect(routines.remove).not.toHaveBeenCalled();
    await click('confirm-ok');
    await settle();
    expect(routines.remove).toHaveBeenCalledWith('r');
  });

  it('shows the last runs first and follows their changes', async () => {
    const run = (id: string, more: Partial<RoutineRun> = {}): RoutineRun => ({ id, routineId: 'r', dueAt: Date.now(), status: 'completed', ...more });
    routines.history.mockResolvedValue([run('old'), run('new', { status: 'waitingForReset', resumeAt: Date.now() + HOUR, threadId: 't' })]);
    await show([view('r')]);
    await click('routine-history-toggle-r');
    await settle();
    const ids = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="routine-history-run-"]')].map((el) => el.dataset.testid!.slice('routine-history-run-'.length));
    expect(ids()).toEqual(['new', 'old']);
    expect($('routine-history-run-new')!.textContent).toContain('Waiting for the limit reset');
    expect($('routine-history-run-new')!.textContent).toContain('Resumes: ');
    expect($('routine-history-thread-new')).not.toBeNull();
    expect($('routine-history-thread-old')).toBeNull();
    routines.history.mockResolvedValue([]);
    await act(async () => { for (const cb of listeners.get('routines:changed') ?? []) cb(); });
    expect(ids()).toEqual([]);
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('says what a prompt waits for in its cell', async () => {
    routines.history.mockResolvedValue([{ id: 'new', routineId: 'r', dueAt: 1, status: 'queued', cellId: 'k' }]);
    await show([view('r')]);
    const cell = { id: 'k', profileId: 'c1', promptQueue: { items: [{ id: 'new', text: 'Go.', auto: true }], paused: 'question' } };
    await act(async () => store.useStore.setState((st: any) => ({
      s: { ...st.s, projects: [{ ...st.s.projects[0], tabs: [{ id: 't', name: 'T', layout: { cols: 1, rows: 1 }, cells: [cell] }] }] },
    })));
    await click('routine-history-toggle-r');
    await settle();
    expect($('routine-history-run-new')!.textContent).toContain('The queue of the cell is paused: the agent asked a question.');
  });
});

describe('dialog of a routine', () => {
  it('saves a new routine for Claude', async () => {
    await show([]);
    await click('routine-new');
    await settle();
    await typeInto(field('routine-name'), ' Build ');
    await typeInto(field('routine-prompt'), 'Check the build.');
    await click('routine-kind-weekly');
    await choose('routine-weekday', '5');
    await typeInto(field('routine-time'), '07:30');
    await typeInto(field('routine-script'), 'node\n  check me.mjs \n\n');
    await click('routine-quiet');
    expect(await axeViolations($('dialog-routine')!)).toEqual([]);
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith({
      id: '', name: 'Build', enabled: true, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'p' }, prompt: 'Check the build.',
      schedule: { kind: 'weekly', day: 5, time: '07:30' }, timezone: 'local', missedPolicy: 'skip', limitPolicy: 'waitForReset',
      checkScript: { argv: ['node', 'check me.mjs'], projectId: 'p' }, quiet: true, maxRunsPerDay: 24, createdAt: 0, updatedAt: 0,
    });
    expect($('dialog-routine')).toBeNull();
  });

  it("offers the user's own providers", async () => {
    const own = ['custom-lab', 'endpoint-local'].map((id) => entry(`builtin:${id}`, { def: { name: id, unimux: { provider: id } } }));
    agents.push(...own);
    try {
      await show([]);
      await click('routine-new');
      await settle();
      await choose('routine-agent', 'builtin:custom-lab');
      await click('routine-agent');
      expect($('select-option-builtin:endpoint-local')).not.toBeNull();
      await click('select-option-builtin:custom-lab');
      await typeInto(field('routine-name'), 'Build');
      await typeInto(field('routine-prompt'), 'x');
      await click('routine-save');
      await settle();
      expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ target: { kind: 'agent', agentRef: 'builtin:custom-lab', projectId: 'p' } }));
    } finally {
      agents.splice(-own.length);
    }
  });

  it('keeps the dialog open with the error of a save', async () => {
    await show([]);
    routines.save.mockResolvedValue({ ok: false, error: 'Interwał musi mieć od 10 minut do 7 dni.' });
    await click('routine-new');
    await settle();
    await click('routine-save');
    await settle();
    expect($('routine-error')!.textContent).toContain(en('Interwał musi mieć od 10 minut do 7 dni.'));
    await click('routine-kind-once');
    expect($('routine-error')).toBeNull();
    await typeInto(field('routine-at'), '2020-01-01T09:00');
    await click('routine-save');
    expect($('routine-error')!.textContent).toContain('Enter a date and a time in the future.');
    expect(routines.save).toHaveBeenCalledOnce();
  });

  it('says that the routine changed while its dialog was open', async () => {
    await show([view('r', { updatedAt: 7 })]);
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
    const changed = 'To zadanie zmieniło się w międzyczasie. Otwórz je ponownie i wprowadź zmiany jeszcze raz.';
    routines.save.mockResolvedValue({ ok: false, error: changed });
    await click('routine-save');
    await settle();
    // The app compares it with the time of the routine it has.
    expect(routines.save.mock.calls[0][0].updatedAt).toBe(7);
    expect($('routine-error')!.textContent).toContain('This routine has changed in the meantime.');
  });

  it('changes an existing routine and keeps what the form does not show', async () => {
    const script = { argv: ['node', '-e', 'a\nb', ''], projectId: 'q' };
    await show([view('r', { target: { kind: 'cell', projectId: 'p', profileId: 'c1', cellMode: 'reuse' }, schedule: { kind: 'interval', minutes: 90, anchor: 12 }, checkScript: script, cellId: 'k', enabled: false })]);
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
    expect($('routine-quiet')).toBeNull();
    await click('routine-cell-new');
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({
      id: 'r', enabled: false, target: { kind: 'cell', projectId: 'p', profileId: 'c1', cellMode: 'new' }, schedule: { kind: 'interval', minutes: 90, anchor: 12 }, checkScript: script, cellId: 'k',
    }));
  });

  it('offers another account only where the provider allows the switch', async () => {
    const other = () => $('select-option-otherAccount')!;
    const isDisabled = () => other().matches('[aria-disabled="true"], :disabled');
    await show([view('r', { target: { kind: 'agent', agentRef: 'builtin:antigravity', projectId: 'p' }, limitPolicy: 'otherAccount' })]);
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
    expect($('dialog-routine')!.textContent).toContain('Accounts of this provider cannot be switched automatically.');
    await click('routine-limit');
    expect(isDisabled()).toBe(true);
    await click('routine-limit');
    await choose('routine-agent', 'builtin:claude');
    await click('routine-limit');
    expect(isDisabled()).toBe(false);
    await click('select-option-otherAccount');
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ limitPolicy: 'otherAccount' }));
  });

  it('asks before it drops changes', async () => {
    await show([]);
    await click('routine-new');
    await click('routine-cancel');
    expect($('dialog-routine')).toBeNull();
    await click('routine-new');
    await typeInto(field('routine-name'), 'Build');
    await click('routine-cancel');
    expect($('confirm-ok')).not.toBeNull();
    await click('confirm-ok');
    await settle();
    expect($('dialog-routine')).toBeNull();
    expect(routines.save).not.toHaveBeenCalled();
  });
});
