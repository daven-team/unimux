// @vitest-environment jsdom
// The "Zespół AI" panel on the design system (1.3.0, plan 02 DS-6.6): Tabs with counts, tasks, threads and agents as Items, the
// stuck tasks in a Callout. Mounted over the real store and a stub of the bridge; the logic is in test/team-panel.test.ts.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const focusCell = vi.fn();
let exit: object | undefined;
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, holdFits: () => () => undefined, focus: () => undefined, detail: (id: string) => (id === 'api' ? exit : undefined), onDetail: () => () => undefined } }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));
vi.mock('../src/renderer/src/actions', () => ({ focusCell, restartAgentWithTasks: vi.fn() }));

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let Panel: any; let store: any; let react: any;
const threadListeners: Array<(change: unknown) => void> = [];
const catalog = vi.fn(async (): Promise<unknown[]> => []);
const automation = vi.fn(async (operation: string, _args?: unknown): Promise<unknown> => (operation === 'list_agents' ? [{ cellId: 'lead', status: 'working' }, { cellId: 'api', status: 'ready' }] : {}));

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', on: (channel: string, cb: (change: unknown) => void) => { if (channel === 'chat:threads') threadListeners.push(cb); return () => undefined; }, applyStateEdit: () => new Promise(() => undefined), features: async () => ({}), automation, catalog: { list: catalog },
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  store = await load('store');
  Panel = (await load('components/AutomationPanel')).AutomationPanel;
  react = await import('react');
}, 60000);

const now = Date.now();
const task = (id: string, status: string, cellId = 'api', extra = {}) => ({ id, projectId: 'p', cellId, fromCellId: 'lead', title: `Task ${id}`, prompt: `Do ${id}`, status, delivery: 'native', createdAt: now - 600_000, updatedAt: now - 600_000, ...extra });
const message = (id: string, extra = {}) => ({ id, projectId: 'p', toCellId: 'api', fromCellId: 'lead', text: `Text ${id}`, delivery: 'native', createdAt: now - 60_000, ...extra });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (prefix: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`)];
let mounted: Mounted | null = null;

async function show({ tasks = [], messages = [], events = [], paused = false, running = true }: { tasks?: unknown[]; messages?: unknown[]; events?: unknown[]; paused?: boolean; running?: boolean } = {}) {
  await act(async () => {
    store.update((s: any) => ({
      ...s, settings: { ...s.settings, language: 'pl' }, activeProjectId: 'p', automation: { paused, tasks, messages, events },
      profiles: [{ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }],
      projects: [{ id: 'p', name: 'Sklep', path: 'C:\\p', color: '#3b82f6', archive: [], activeTabId: 'g', tabs: [{ id: 'g', name: 'Zespół', layout: { cols: 2, rows: 1, areas: [] },
        cells: [{ id: 'lead', name: 'Lead', profileId: 'claude', role: 'coordinator' }, { id: 'api', name: 'API', profileId: 'claude', role: 'worker' }] }] }],
    }));
    store.setUi({ mcpInfo: { running, connectedCellIds: ['lead', 'api'], configuredCellIds: ['lead', 'api'] } });
  });
  mounted = await mount(react.createElement(Panel));
  await act(async () => { await Promise.resolve(); });
  return mounted.container;
}
/** The threads of Agent mode: `list` is what the index reads, `change` what it is told later. */
function threadsOf(own: Record<string, object>) {
  const threads: Record<string, object> = Object.fromEntries(Object.entries(own).map(([id, t]) => [id, { id, title: id, projectId: 'p', status: 'idle', archived: false, needsYou: false, createdAt: 1, updatedAt: 1, ...t }]));
  const list = vi.fn(async (): Promise<unknown[]> => Object.values(threads));
  Object.assign((window as any).mc, { chat: { list } });
  const change = (parts: Record<string, object>, removed: string[] = []) => act(async () => {
    const upserts = Object.entries(parts).map(([id, part]) => (threads[id] = { ...threads[id], ...part }));
    for (const tell of threadListeners) tell({ upserts, removed });
  });
  return { list, change };
}
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };

beforeEach(() => { automation.mockClear(); focusCell.mockClear(); localStorage.clear(); });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('AutomationPanel', () => {
  it('has the views as Tabs with their counts and keeps the arrow keys', async () => {
    const box = await show({ tasks: [task('a', 'in_progress'), task('b', 'queued')], messages: [message('m')] });
    const tabs = [...box.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((t) => t.dataset.testid)).toEqual(['team-tab-tasks', 'team-tab-messages', 'team-tab-agents', 'team-tab-activity']);
    expect(tabs.map((t) => t.textContent)).toEqual(['Zadania2', 'Wiadomości1', 'Agenci2', 'Aktywność']);
    expect(tabs[1]!.querySelector('.ui-badge')!.classList.contains('ui-chip--accent')).toBe(true);
    await press(tabs[0]!, 'ArrowRight');
    expect(get('team-tab-messages')!.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(get('team-tab-messages'));
  });

  it('groups the tasks in lists of items, opens one and moves the choice with the arrows across the groups', async () => {
    const box = await show({ tasks: [task('a', 'in_progress'), task('b', 'queued'), task('c', 'completed')] });
    expect(all('team-group-toggle-').map((g) => g.textContent)).toEqual(['W trakcie1', 'Otwarte1', 'Zakończone1']);
    expect(all('team-group-toggle-').map((g) => g.getAttribute('aria-expanded'))).toEqual(['true', 'true', 'false']);
    const row = get('team-task-a')!;
    expect(row.classList.contains('ui-item')).toBe(true);
    expect(row.getAttribute('role')).toBe('listitem');
    expect(row.textContent).toContain('W trakcie od 10 min');
    await click(row);
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(get('team-detail')!.textContent).toContain('Do a');
    row.focus();
    await press(row, 'ArrowDown');
    expect(document.activeElement).toBe(get('team-task-b'));
    expect(get('team-detail')!.getAttribute('aria-label')).toBe('Task b');
    await press(get('team-task-b')!, 'ArrowDown');
    expect(get('team-task-b')!.getAttribute('aria-current')).toBe('true');
    expect(await axeViolations(box)).toEqual([]);
    await click(get('team-detail-close')!);
    expect(get('team-detail')).toBeNull();
  });

  it('names a task nobody works on in a danger Callout with the fixes', async () => {
    const box = await show({ tasks: [task('a', 'in_progress', 'gone')] });
    const banner = get('team-stuck')!;
    expect(banner.classList.contains('ui-callout--danger')).toBe(true);
    expect(banner.getAttribute('role')).toBe('alert');
    expect(get('team-stuck-title')!.textContent).toBe('Zadanie stoi: agent nie działa');
    expect(get('team-stuck-row-gone')!.textContent).toContain('Agent zamknięty');
    expect([...get('team-stuck-row-gone')!.querySelectorAll('.ui-button')].map((b) => b.textContent)).toEqual(['Przydziel ponownie', 'Anuluj zadanie']);
    await click(get('team-task-a')!);
    expect(get('team-stuck-callout')!.classList.contains('ui-callout--danger')).toBe(true);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('names the thread of a channel member by its agent and calls its task stuck only when nobody will do it', async () => {
    const { change, list } = threadsOf({ t1: { agentRef: 'unimux:ala', provider: 'pi', status: 'working' }, lead: { agentRef: 'builtin:copilot', provider: 'copilot' } });
    const all = await list();
    let answer!: (threads: unknown[]) => void;
    list.mockReturnValueOnce(new Promise((done) => { answer = done; }));
    list.mockClear();
    await show({ tasks: [task('c', 'queued')] });
    expect(list, 'nothing is about a thread').not.toHaveBeenCalled();
    const tasks = [task('a', 'in_progress', 'thread:t1', { fromCellId: 'thread:lead' }), task('b', 'queued', 'thread:t1')];
    await act(async () => { store.update((s: any) => ({ ...s, automation: { ...s.automation, tasks } })); });
    expect(get('team-stuck'), 'before the threads are read').toBeNull();
    expect(get('team-task-a')!.querySelector('.team-who')!.textContent).toBe('…→…');
    expect(catalog, 'no thread, no file of an agent').not.toHaveBeenCalled();
    catalog.mockResolvedValueOnce([{ agentRef: 'unimux:ala', scope: 'unimux', projectId: null, problems: [], def: { unimux: { displayName: 'Ala z biura' } } }]);
    await act(async () => { answer(all); });
    // Agent mode was not opened: the name its file gives it is read for this list.
    expect(get('team-task-a')!.querySelector('.team-who')!.textContent).toBe('GitHub Copilot→Ala z biura');
    expect([get('team-stuck'), get('team-stuck-tag')]).toEqual([null, null]);
    for (const status of ['idle', 'stopped', 'error']) {
      await change({ t1: { status } });
      expect(get('team-stuck'), status).toBeNull();
    }
    await change({ t1: { status: 'needsYou', needsYou: true } });
    expect([get('team-stuck'), get('team-task-a')!.dataset.stuck]).toEqual([null, 'waiting']);
    await change({ t1: { status: 'idle', needsYou: false, archived: true } });
    expect(get('team-stuck-row-thread:t1')!.textContent).toContain('Ala z biura');
    expect(get('team-stuck-tag')!.title).toBe('Wątek agenta jest w archiwum albo już go nie ma. Przydziel zadanie innemu agentowi albo je anuluj.');
    await change({}, ['t1']);
    expect(get('team-stuck-row-thread:t1')!.textContent).toContain('Agent niedostępny');
    expect([...get('team-stuck')!.querySelectorAll('.ui-button')].map((b) => b.textContent)).toEqual(['Przydziel ponownie', 'Anuluj zadania']);
  });

  it('says why a task was cancelled in the language of the window', async () => {
    await show({ tasks: [task('a', 'cancelled', 'api', { blockedReason: 'The turn was interrupted.' }), task('b', 'blocked', 'api', { blockedReason: 'No key.' })] });
    const said = async (id: string) => { await click(get(id)!); return get('team-detail')!.querySelector('.ui-callout')!.textContent; };
    expect(await said('team-task-b')).toBe('ZablokowaneNo key.');
    await click(get('team-group-toggle-done')!);
    expect(await said('team-task-a')).toBe('AnulowanePraca agenta została przerwana.');
  });

  it('keeps a short name whole next to a long one, which keeps its first letters', async () => {
    await show({ tasks: [task('a', 'in_progress', 'gone', { fromCellId: undefined })] });
    const widths = [...get('team-task-a')!.querySelectorAll<HTMLElement>('.team-name')].map((el) => [el.textContent, el.style.flexShrink, el.style.minWidth]);
    expect(widths, 'the short one does not shrink at all').toEqual([['Ty', '0', ''], ['Agent niedostępny', '', '6ch']]);
  });

  it('assigns a task from the form with Ctrl+Enter and closes it with Escape', async () => {
    await show();
    await click(get('team-new-task')!);
    expect(get('team-new-task')!.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(get('team-compose-title'));
    await typeInto(get('team-compose-title') as HTMLInputElement, 'Check the totals');
    await typeInto(get('team-compose-text') as HTMLTextAreaElement, 'Compare them');
    await press(get('team-compose-text')!, 'Enter', { ctrlKey: true });
    expect(automation).toHaveBeenCalledWith('create_task', { cellId: 'lead', title: 'Check the totals', prompt: 'Compare them' });
    expect(get('team-compose')).toBeNull();
    await click(get('team-new-task')!);
    await press(get('team-compose-title')!, 'Escape');
    expect(get('team-compose')).toBeNull();
  });

  it('lists the threads as items and answers in one', async () => {
    const box = await show({ messages: [message('m')] });
    await click(get('team-tab-messages')!);
    expect(get('team-thread-all')!.getAttribute('aria-current')).toBe('true');
    await click(get('team-thread-agent-api')!);
    expect(get('team-thread-agent-api')!.classList.contains('ui-item')).toBe(true);
    expect(get('team-thread-agent-api')!.getAttribute('aria-current')).toBe('true');
    expect(get('team-messages')!.textContent).toContain('Text m');
    await typeInto(get('team-reply-text') as HTMLTextAreaElement, 'Thanks');
    await click(get('team-reply')!.querySelector<HTMLElement>('button[type=submit]')!);
    expect(automation).toHaveBeenCalledWith('send_message', { toCellId: 'api', text: 'Thanks' });
    expect(await axeViolations(box)).toEqual([]);
  });

  it('lists the agents as items with their state, their MCP badge and the role menu always in reach', async () => {
    const box = await show();
    await click(get('team-tab-agents')!);
    const row = get('team-agent-lead')!;
    expect(row.classList.contains('ui-item')).toBe(true);
    expect(get('team-run-lead')!.textContent).toBe('Pracuje');
    expect(get('team-run-api')!.textContent, 'at rest').toBe('');
    expect(get('team-mcp-lead')!.classList.contains('ui-badge')).toBe(true);
    expect(get('team-mcp-lead')!.textContent).toBe('MCP');
    await click(row.querySelector<HTMLElement>('[aria-label="Otwórz agenta"]')!);
    expect(focusCell).toHaveBeenCalledWith('lead');
    expect(row.querySelector('[data-testid="role-select"]')).not.toBeNull();
    expect(await axeViolations(box)).toEqual([]);
  });

  it('says the same of an agent in both tabs: what its cell waits for, whatever the runtime status of its turn', async () => {
    const runtime = (status: string) => automation.mockImplementation(async (operation) => (operation === 'list_agents' ? [{ cellId: 'lead', status: 'working' }, { cellId: 'api', status }] : {}));
    // Codex, whose every ended turn is `needs_attention`; Claude has it only for a question and a failure.
    runtime('needs_attention');
    try {
      const box = await show({ tasks: [task('a', 'in_progress')] });
      const said = async (mark?: object) => {
        await act(async () => { store.setUi({ waits: mark ? { api: { since: 1, ...mark } } : {} }); });
        const read = (el: HTMLElement | null | undefined) => (el ? [el.querySelector<HTMLElement>('.smark')?.dataset.state ?? null, el.textContent] : null);
        await click(get('team-tab-tasks')!);
        const tag = read(get('team-task-a')!.querySelector<HTMLElement>('[data-testid="team-stuck-tag"]'));
        await click(get('team-tab-agents')!);
        return [read(get('team-run-api')), tag];
      };
      expect(await said()).toEqual([['ask', 'Ma pytanie'], ['ask', 'Czeka na Ciebie']]);
      expect(await said({ kind: 'done' })).toEqual([['done', 'Gotowe'], null]);
      for (const kind of ['done', 'interrupted']) expect(await said({ kind, seenAt: 2 }), kind).toEqual([[null, ''], null]);
      expect(await said({ kind: 'permission', tool: 'Bash', seenAt: 2 })).toEqual([['ask', 'Czeka na zgodę: Bash'], ['ask', 'Czeka na Ciebie']]);
      expect(await axeViolations(box)).toEqual([]);
      for (const seenAt of [undefined, 2]) {
        expect(await said({ kind: 'limit', error: 'rate_limit', seenAt })).toEqual([['limit', 'Osiągnięto limit użycia'], ['limit', 'Osiągnięto limit użycia']]);
        expect(await said({ kind: 'error', error: 'server_error', seenAt })).toEqual([['error', 'Błąd'], ['error', 'Błąd']]);
      }
      await click(get('team-tab-tasks')!);
      await click(get('team-task-a')!);
      expect(get('team-stuck-callout')!.textContent).toContain('błąd serwera');
    } finally { runtime('ready'); act(() => store.setUi({ waits: {} })); }
  });

  it('shows an agent that ended on its own wish with the ring of its cell, and only an exit code as an error', async () => {
    automation.mockImplementation(async (operation) => (operation === 'list_agents' ? [{ cellId: 'lead', status: 'working' }, { cellId: 'api', status: 'exited' }] : {}));
    const shown = async () => {
      await click(get('team-tab-agents')!);
      const el = get('team-run-api')!;
      return [el.querySelector<HTMLElement>('.smark')?.dataset.state, el.textContent, el.classList.contains('is-ended')];
    };
    try {
      await show({ tasks: [task('a', 'in_progress')] });
      expect(await shown()).toEqual(['exited', '', false]);
      expect(get('team-run-api')!.title).toBe('CLI agenta zakończył działanie, więc nikt nie pracuje nad zadaniem.');
      await mounted!.unmount();
      exit = { kind: 'cli-exited', code: 1 };
      await show({ tasks: [task('a', 'in_progress')] });
      expect(await shown()).toEqual(['error', 'Błąd', true]);
    } finally {
      exit = undefined;
      automation.mockImplementation(async (operation) => (operation === 'list_agents' ? [{ cellId: 'lead', status: 'working' }, { cellId: 'api', status: 'ready' }] : {}));
    }
  });

  it('ends a long agent name with an ellipsis and keeps it whole in the tooltip', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/renderer/src/components/teamPanel.css', 'utf8');
    document.head.append(style);
    try {
      const box = await show({ tasks: [task('a', 'in_progress')], messages: [message('m')], events: [{ id: 'e', projectId: 'p', action: 'app_ok', detail: 'x', cellId: 'lead', createdAt: now }] });
      // An ellipsis needs a box of its own around the text: `text-overflow` does nothing for text right in a flex container.
      const names = (scope: string) => [...box.querySelectorAll<HTMLElement>(`${scope} .team-who`)].flatMap((who) => {
        expect([...who.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE)).toEqual([]);
        return [...who.querySelectorAll<HTMLElement>('[title]')].map((el) => {
          const { display, overflow, textOverflow, whiteSpace } = getComputedStyle(el);
          expect([display, overflow, textOverflow, whiteSpace]).toEqual(['block', 'hidden', 'ellipsis', 'nowrap']);
          expect(el.title).toBe(el.textContent);
          return el.title;
        });
      });
      expect(names('[data-testid="team-task-a"]')).toEqual(['Lead', 'API']);
      await click(get('team-task-a')!);
      expect(names('[data-testid="team-detail"]')).toEqual(['Lead', 'API', 'Zespół']);
      await click(get('team-tab-messages')!);
      expect(names('[data-testid="team-messages"]')).toEqual(['Lead', 'API']);
      await click(get('team-tab-activity')!);
      expect(names('.team-event')).toEqual(['Lead']);
    } finally { style.remove(); }
  });

  it('shows the newest message without moving the boxes around the thread', async () => {
    const jump = vi.spyOn(Element.prototype, 'scrollIntoView');
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    try {
      await show({ messages: [message('m')] });
      await click(get('team-tab-messages')!);
      const log = get('team-messages')!;
      const thread = log.parentElement!;
      const body = thread.parentElement!;
      expect(body.className).toBe('team-body is-messages');
      expect([log.scrollTop, thread.scrollTop, body.scrollTop]).toEqual([500, 500, 0]);
      log.scrollTop = thread.scrollTop = 0;
      await act(async () => { store.update((s: any) => ({ ...s, automation: { ...s.automation, messages: [message('m'), message('n')] } })); });
      expect([log.scrollTop, thread.scrollTop, body.scrollTop]).toEqual([500, 500, 0]);
      expect(jump).not.toHaveBeenCalled();
    } finally { jump.mockRestore(); height.mockRestore(); }
  });

  it('has a narrow layout that keeps every control inside the panel', () => {
    // jsdom has no layout: the rules that were measured in a browser at panels from 320 px on, in Polish, German and French.
    const css = readFileSync('src/renderer/src/components/teamPanel.css', 'utf8');
    const narrow = Object.fromEntries(css.split('@container (max-width: ').slice(1).map((part) => [parseInt(part, 10), part.slice(0, part.indexOf('\n}'))]));
    const rule = (width: number, selector: string) => narrow[width]?.split('\n').find((line) => line.trim().startsWith(`${selector} {`)) ?? '';
    // The head wraps, with the tabs on a line of their own; the filter and "Nowe zadanie" follow later.
    expect(rule(880, '.ui-panel-header.team-head')).toContain('flex-wrap: wrap');
    expect(rule(880, '.team-head > .ui-panel-header__actions')).toContain('display: contents');
    expect(rule(880, '.ui-tabs.team-tabs')).toContain('flex: 1 0 100%');
    expect(rule(520, '.ui-button.team-new')).toContain('order: 1');
    // The filter gives way before the close button goes to a line of its own.
    expect(rule(880, '.ui-select.team-filter')).toContain('flex: 1 1 72px');
    // The controls of an agent stand under its name, and a wide row of them wraps.
    expect(rule(700, '.team-agent > .ui-item-actions')).toContain('grid-column: 2 / -1');
    expect(css).toMatch(/\n\.team-agent > \.ui-item-actions \{ flex-wrap: wrap;/);
    // In a low window the list, the form of a new task and the detail scroll.
    expect(rule(640, '.team-body')).toContain('overflow-y: auto');
    expect(css).toMatch(/\n\.team-list-col \{[^}]*overflow-y: auto/);
    // The thread and its field to write in fit under the list without a scroll of the body, and the thread scrolls as a whole.
    expect(rule(640, '.team-body.is-messages')).toContain('grid-template-rows: minmax(36px, 2fr) minmax(64px, 3fr)');
    expect(rule(640, '.team-thread')).toContain('overflow-y: auto');
    expect(rule(640, '.team-messages')).toContain('flex: 1 0 auto');
    // The field stays in view with its button while it grows.
    expect(rule(640, '.team-reply')).toContain('position: sticky; bottom: 0; background: var(--surface-sidebar)');
  });

  it('names an Agent mode thread in the activity by its title', async () => {
    const { change } = threadsOf({ t1: { title: 'Fix the login', provider: 'claude', agentRef: 'builtin:claude', archived: true } });
    const event = (id: string, cellId: string) => ({ id, projectId: 'p', action: 'app_ok', detail: 'ssh addHost: web', cellId, createdAt: now });
    const box = await show({ events: [event('e1', 'lead')] });
    await click(get('team-tab-activity')!);
    await act(async () => { store.update((s: any) => ({ ...s, automation: { ...s.automation, events: [event('e1', 'lead'), event('e2', 'thread:t1'), event('e3', 'thread:gone')] } })); });
    await change({ t1: {} });
    expect([...box.querySelectorAll('.team-event .team-who')].map((w) => w.textContent)).toEqual(['Agent niedostępny', 'Fix the login', 'Lead']);
  });

  it('says that the automation is paused and that the MCP server is down', async () => {
    const box = await show({ paused: true, running: false });
    expect([...box.querySelectorAll('.ui-callout')].map((c) => [...c.classList].find((k) => k.startsWith('ui-callout--')))).toEqual(['ui-callout--warning', 'ui-callout--danger']);
    const pause = get('team-head')!.querySelector<HTMLElement>('[aria-label="Wznów automatyzację"]')!;
    expect(pause.getAttribute('aria-pressed')).toBe('true');
    await click(pause);
    expect(automation).toHaveBeenCalledWith('set_paused', { paused: false });
  });

  it('changes and saves the height with the keys of the divider', async () => {
    await show();
    const splitter = get('automation-splitter')!;
    expect(splitter.getAttribute('role')).toBe('separator');
    await press(splitter, 'Home');
    expect(localStorage.getItem('mc-automation-height-v1')).toBe('140');
    expect(get('team-panel')!.style.getPropertyValue('--automation-height')).toBe('140px');
  });
});
