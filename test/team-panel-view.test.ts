// @vitest-environment jsdom
// The tab "Zadania" of the right panel: a list, and a page over it for a task, an agent, the agents and the activity. Mounted
// over the real store and a stub of the bridge; the logic is in test/team-panel.test.ts, when the tab is there in test/rail-rule.test.ts.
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
let Panel: any; let store: any; let react: any; let right: any; let Menus: any;
const retryMcp = vi.fn(async () => ({ running: false, error: 'EADDRINUSE' }));
const threadListeners: Array<(change: unknown) => void> = [];
const catalog = vi.fn(async (): Promise<unknown[]> => []);
const automation = vi.fn(async (operation: string, _args?: unknown): Promise<unknown> => (operation === 'list_agents' ? [{ cellId: 'lead', status: 'working' }, { cellId: 'api', status: 'ready' }] : {}));

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', on: (channel: string, cb: (change: unknown) => void) => { if (channel === 'chat:threads') threadListeners.push(cb); return () => undefined; }, applyStateEdit: () => new Promise(() => undefined), features: async () => ({}), automation, retryMcp, catalog: { list: catalog },
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  store = await load('store');
  Panel = (await load('components/AutomationPanel')).AutomationPanel;
  right = await load('shell/rightPanelStore');
  Menus = (await load('ui/ContextMenu')).ContextMenuHost;
  react = await import('react');
}, 60000);

const now = Date.now();
const task = (id: string, status: string, cellId = 'api', extra = {}) => ({ id, projectId: 'p', cellId, fromCellId: 'lead', title: `Task ${id}`, prompt: `Do ${id}`, status, delivery: 'native', createdAt: now - 600_000, updatedAt: now - 600_000, ...extra });
const message = (id: string, extra = {}) => ({ id, projectId: 'p', toCellId: 'api', fromCellId: 'lead', text: `Text ${id}`, delivery: 'native', createdAt: now - 60_000, ...extra });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (prefix: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`)];
let mounted: Mounted | null = null;
let head: HTMLElement;

async function show({ tasks = [], messages = [], events = [], paused = false, mcp = {} }: { tasks?: unknown[]; messages?: unknown[]; events?: unknown[]; paused?: boolean; mcp?: object } = {}) {
  await act(async () => {
    store.update((s: any) => ({
      ...s, settings: { ...s.settings, language: 'pl', appMode: 'cli' }, activeProjectId: 'p', automation: { paused, tasks, messages, events },
      profiles: [{ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }],
      projects: [{ id: 'p', name: 'Sklep', path: 'C:\\p', color: '#3b82f6', archive: [], activeTabId: 'g', tabs: [{ id: 'g', name: 'Siatka 1', layout: { cols: 2, rows: 1, areas: [] },
        cells: [{ id: 'lead', name: 'Lead', profileId: 'claude', role: 'coordinator' }, { id: 'api', name: 'API', profileId: 'claude', role: 'worker' }] }] }],
    }));
    store.setUi({ mcpInfo: { running: true, connectedCellIds: ['lead', 'api'], configuredCellIds: ['lead', 'api'], ...mcp } });
    head = document.createElement('div');
    document.body.append(head);
    right.useRightPanel.setState({ tab: 'team', teamOf: 'p', available: 1400, head });
  });
  mounted = await mount(react.createElement(react.Fragment, null, react.createElement(Panel), react.createElement(Menus)));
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
/** The rows of the menu behind a button. */
const menu = async (id: string) => { await click(get(id)!); return [...document.querySelectorAll<HTMLElement>('.ui-menu [role^="menuitem"]')]; };
const choose = async (button: string, id: string) => { await menu(button); await click(get(id)!); };
const text = (id: string) => get(id)?.textContent ?? null;

beforeEach(() => { automation.mockClear(); retryMcp.mockClear(); focusCell.mockClear(); localStorage.clear(); });
afterEach(async () => { await mounted?.unmount(); mounted = null; head.remove(); vi.useRealTimers(); });

const buttons = (el: Element) => [...el.querySelectorAll('.ui-button')].map((b) => b.textContent);

describe('the list', () => {
  it('has who leads, the open tasks with what happens to them, the finished ones behind their number, and the messages', async () => {
    const box = await show({
      tasks: [task('c', 'completed'), task('b', 'queued'), task('a', 'in_progress'), task('x', 'blocked'), task('w', 'queued', 'api', { dependsOn: ['a'] })],
      messages: [message('m'), message('old', { readAt: now })],
    });
    expect(text('team-lead')).toBe('Prowadzi: Lead');
    expect(all('team-task-').map((row) => [row.dataset.testid, row.querySelector('[data-testid="team-state"]')!.textContent, row.querySelector<HTMLElement>('.smark')?.dataset.state ?? null])).toEqual([
      ['team-task-x', 'Zablokowane', 'ask'], ['team-task-a', 'Pracuje', 'working'], ['team-task-b', 'W kolejce', null], ['team-task-w', 'czeka na zadania: 1', null],
    ]);
    expect(get('team-task-a')!.querySelector('.team-name')!.textContent, 'who does it').toBe('API');
    expect(get('team-task-a')!.querySelector('time')!.textContent).toBe('10 min');
    expect(text('team-done')).toBe('Zakończone 1');
    await click(get('team-done')!);
    expect(get('team-task-c')!.querySelector('[data-testid="team-state"]')!.textContent).toBe('Gotowe');
    expect(all('team-thread-').map((row) => [row.dataset.testid, row.querySelector('.ui-badge')?.textContent ?? null])).toEqual([['team-thread-api', '1'], ['team-thread-lead', null]]);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('is one sentence while there is nothing, with a new task only where an agent can take one', async () => {
    const box = await show();
    expect(text('team-empty')).toBe('Napisz agentowi, żeby podzielił pracę. Zadania pokażą się tutaj.Nowe zadanie');
    expect(get('team-top')).toBeNull();
    await act(async () => { store.update((s: any) => ({ ...s, projects: s.projects.map((p: any) => ({ ...p, tabs: p.tabs.map((t: any) => ({ ...t, cells: t.cells.map(({ role: _role, ...cell }: any) => cell) })) })) })); });
    expect([get('team-new-task'), box.querySelectorAll('button:disabled').length]).toEqual([null, 0]);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('keeps the agents, the activity, the pause and the cleaning in "..." of the panel', async () => {
    await show({ tasks: [task('a', 'in_progress'), task('c', 'completed')], messages: [message('old', { readAt: now })] });
    expect((await menu('right-panel-more')).map((row) => row.textContent)).toEqual(['Agenci', 'Aktywność', 'Wstrzymaj zadania', 'Usuń zakończone', 'Usuń przeczytane']);
    await click(get('team-pause')!);
    expect(automation).toHaveBeenCalledWith('set_paused', { paused: true });
    await click(get('team-task-a')!);
    expect(head.childElementCount, 'a page has its own').toBe(0);
  });

  it('says that the tasks are paused, with the way on', async () => {
    await show({ paused: true, tasks: [task('a', 'queued')] });
    expect(text('team-paused')).toBe('Zadania są wstrzymane.Wznów');
    await click(get('team-resume')!);
    expect(automation).toHaveBeenCalledWith('set_paused', { paused: false });
  });

  it('asks for the states of the agents only while it is on the screen', async () => {
    vi.useFakeTimers();
    await show({ tasks: [task('a', 'queued')] });
    const asked = () => automation.mock.calls.filter(([operation]) => operation === 'list_agents').length;
    expect(asked()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(asked()).toBe(2);
    await act(async () => { right.useRightPanel.setState({ tab: 'files' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(asked()).toBe(2);
  });
});

describe('agents that do not reach unimux', () => {
  const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const tell = (mcp: object) => act(async () => { store.setUi((ui: any) => ({ mcpInfo: { ...ui.mcpInfo, ...mcp } })); });

  it('are a quiet line after 15 s, while the app tries again by itself, and gone once they do', async () => {
    vi.useFakeTimers();
    const box = await show({ tasks: [task('a', 'in_progress')] });
    await tell({ running: false });
    await later(14_000);
    expect([get('team-cut-off'), retryMcp.mock.calls.length]).toEqual([null, 0]);
    await later(1_100);
    expect(text('team-cut-off')).toBe('Agenci chwilowo nie mają dostępu do unimux. Ponawiam.');
    expect(get('team-cut-off')!.getAttribute('role')).toBe('status');
    expect([retryMcp.mock.calls.length, box.querySelectorAll('.ui-problem').length]).toEqual([1, 0]);
    await tell({ starting: true });
    expect(get('team-cut-off'), 'a try is not the end of it').not.toBeNull();
    await tell({ starting: false });
    await later(60_000);
    expect(retryMcp).toHaveBeenCalledTimes(2);
    await tell({ running: true, error: undefined });
    expect(get('team-cut-off')).toBeNull();
  });

  it('say nothing when they are back within the 15 s', async () => {
    vi.useFakeTimers();
    await show({ tasks: [task('a', 'in_progress')] });
    await tell({ running: false });
    await later(10_000);
    await tell({ running: true });
    await later(60_000);
    expect([get('team-cut-off'), retryMcp.mock.calls.length]).toEqual([null, 0]);
  });

  it('are a problem with a button and the words of the system once the app has given up', async () => {
    vi.useFakeTimers();
    const box = await show({ tasks: [task('a', 'in_progress')], mcp: { running: false, failedForGood: true, error: 'EADDRINUSE' } });
    expect(get('team-cut-off')!.classList.contains('ui-problem')).toBe(true);
    expect(get('team-cut-off')!.querySelector('[role="alert"]')!.textContent).toBe('Agenci nie mają dostępu do unimux.');
    expect(buttons(get('team-cut-off')!)).toEqual(['Spróbuj ponownie', 'Szczegóły']);
    expect(retryMcp).not.toHaveBeenCalled();
    await click(get('team-reconnect')!);
    expect(retryMcp).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    expect(await axeViolations(box)).toEqual([]);
  });
});

describe('a task that does not move', () => {
  it('is on top with its agent, what is wrong and the one thing that helps', async () => {
    const box = await show({ tasks: [task('a', 'in_progress', 'gone'), task('b', 'queued', 'gone')] });
    const row = get('team-stuck-row-gone')!;
    expect(row.classList.contains('ui-problem')).toBe(true);
    expect(row.querySelector('[role="alert"]')!.textContent).toBe('Agent zamkniętyTask a, Task b');
    expect(buttons(row)).toEqual(['Przydziel ponownie', 'Anuluj zadania']);
    expect(get('team-task-a')!.querySelector('[data-testid="team-state"]')!.textContent).toBe('Agent zamknięty');
    expect(get('team-task-a')!.textContent, 'what is wrong says it once').not.toContain('Agent niedostępny');
    expect(await axeViolations(box)).toEqual([]);
    const targets = await menu('team-reassign');
    expect(targets.map((el) => el.textContent), 'the ones that do the work first').toEqual(['APISiatka 1', 'LeadSiatka 1']);
    await click(targets[0]!);
    expect(automation.mock.calls.filter(([operation]) => operation !== 'list_agents')).toEqual([
      ['create_task', { cellId: 'api', title: 'Task a', prompt: 'Do a' }], ['update_task', { taskId: 'a', status: 'cancelled' }],
      ['create_task', { cellId: 'api', title: 'Task b', prompt: 'Do b' }], ['update_task', { taskId: 'b', status: 'cancelled' }],
    ]);
  });

  it('starts the agent again where it ended', async () => {
    exit = { kind: 'cli-exited', code: 1 };
    try {
      await show({ tasks: [task('a', 'in_progress')] });
      expect(get('team-stuck-row-api')!.querySelector('[role="alert"]')!.textContent).toBe('API · Agent zakończył działanie (kod 1)Task a');
      expect(buttons(get('team-stuck-row-api')!)).toEqual(['Uruchom ponownie']);
      await click(get('team-task-a')!);
      expect(buttons(get('team-detail')!.querySelector('.ui-problem')!)).toEqual(['Uruchom ponownie']);
      expect(get('team-detail')!.querySelector('[data-testid="team-state"]')!.classList.contains('is-down')).toBe(true);
    } finally { exit = undefined; }
  });

  it('says of an agent that was started before it could get tasks to start it again', async () => {
    await show({ tasks: [task('a', 'queued')], mcp: { configuredCellIds: ['lead'] } });
    await click(get('team-task-a')!);
    expect(text('team-deaf-api')).toBe('Ten agent nie odbiera zadań. Uruchom go ponownie.Uruchom ponownie');
    await click(get('team-back')!);
    await choose('right-panel-more', 'team-open-agents');
    expect(text('team-deaf-api')).toBe('API · Nie odbiera zadańUruchom ponownie');
  });

  it('of a chat is named by its agent, and stands only when nobody will do it', async () => {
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
    expect(get('team-task-a')!.querySelector('.team-name')!.textContent).toBe('…');
    expect(catalog, 'no thread, no file of an agent').not.toHaveBeenCalled();
    catalog.mockResolvedValueOnce([{ agentRef: 'unimux:ala', scope: 'unimux', projectId: null, problems: [], def: { unimux: { displayName: 'Ala z biura' } } }]);
    await act(async () => { answer(all); });
    // Agent mode was not opened: the name its file gives it is read for this list.
    expect(get('team-task-a')!.querySelector('.team-name')!.textContent).toBe('Ala z biura');
    expect([get('team-stuck'), text('team-lead')]).toEqual([null, 'Prowadzi: GitHub Copilot']);
    for (const status of ['idle', 'stopped', 'error']) {
      await change({ t1: { status } });
      expect(get('team-stuck'), status).toBeNull();
    }
    await change({ t1: { status: 'needsYou', needsYou: true } });
    expect([get('team-stuck'), get('team-task-a')!.dataset.stuck]).toEqual([null, 'waiting']);
    await change({ t1: { status: 'idle', needsYou: false, archived: true } });
    expect(get('team-stuck-row-thread:t1')!.textContent).toContain('Ala z biura');
    await change({}, ['t1']);
    expect(get('team-stuck-row-thread:t1')!.textContent).toContain('Agent zamknięty');
    expect(buttons(get('team-stuck')!)).toEqual(['Przydziel ponownie', 'Anuluj zadania']);
  });

});

describe('a page over the list', () => {
  it('is a task with who, how it goes and what was asked; back and Esc lead to its row', async () => {
    const result = { summary: 'Added it.', files: ['src/a.ts'], tests: ['npm test: ok'], branch: 'feat/x', commit: 'abc' };
    const box = await show({ tasks: [task('a', 'in_progress'), task('c', 'completed', 'api', { result })] });
    await click(get('team-task-a')!);
    expect([text('team-list'), get('team-detail')!.getAttribute('aria-label')]).toEqual([null, 'Task a']);
    expect(document.activeElement).toBe(get('team-back'));
    expect(get('team-detail')!.textContent).toContain('Do a');
    expect((await menu('team-page-more')).map((row) => row.textContent)).toEqual(['Kopiuj prompt', 'Anuluj zadanie']);
    await press(document.activeElement!, 'Escape');
    expect(get('team-detail'), 'the menu went first').not.toBeNull();
    await press(get('team-back')!, 'Escape');
    expect([get('team-detail'), document.activeElement === get('team-task-a')]).toEqual([null, true]);
    await click(get('team-done')!);
    await click(get('team-task-c')!);
    expect(text('team-result')).toBe('Wynik zadaniaAdded it.feat/xabcsrc/a.tsTestynpm test: ok');
    expect((await menu('team-page-more')).map((row) => row.textContent)).toEqual(['Kopiuj prompt', 'Przydziel ponownie', 'Usuń']);
    await click(get('team-remove')!);
    expect(automation).toHaveBeenCalledWith('remove_items', { projectId: 'p', kind: 'task', ids: ['c'] });
    await click(get('team-done')!);
    await click(get('team-task-c')!);
    await click(get('team-show-agent')!);
    expect(focusCell).toHaveBeenCalledWith('api');
    expect(await axeViolations(box)).toEqual([]);
  });

  it('goes with the task it shows', async () => {
    await show({ tasks: [task('a', 'in_progress'), task('b', 'queued')] });
    await click(get('team-task-a')!);
    await act(async () => { store.update((s: any) => ({ ...s, automation: { ...s.automation, tasks: [task('b', 'queued')] } })); });
    expect([get('team-detail'), get('team-task-b') !== null]).toEqual([null, true]);
  });

  it('says why a task was cancelled in the language of the window', async () => {
    await show({ tasks: [task('a', 'cancelled', 'api', { blockedReason: 'The turn was interrupted.' }), task('b', 'blocked', 'api', { blockedReason: 'No key.' })] });
    await click(get('team-task-b')!);
    expect(text('team-reason')).toBe('No key.');
    await click(get('team-back')!);
    await click(get('team-done')!);
    await click(get('team-task-a')!);
    expect(text('team-reason')).toBe('Praca agenta została przerwana.');
  });

  it('gives a new task with Ctrl+Enter, and Esc leads back', async () => {
    const box = await show();
    await click(get('team-new-task')!);
    expect(document.activeElement).toBe(get('team-compose-title'));
    await typeInto(get('team-compose-title') as HTMLInputElement, 'Check the totals');
    await typeInto(get('team-compose-text') as HTMLTextAreaElement, 'Compare them');
    expect(await axeViolations(box)).toEqual([]);
    await press(get('team-compose-text')!, 'Enter', { ctrlKey: true });
    expect(automation).toHaveBeenCalledWith('create_task', { cellId: 'api', title: 'Check the totals', prompt: 'Compare them' });
    expect(get('team-compose')).toBeNull();
    await click(get('team-new-task')!);
    await press(get('team-compose-title')!, 'Escape');
    expect(get('team-compose')).toBeNull();
  });

  it('is an agent with its tasks and messages, and a field to write to it', async () => {
    const box = await show({ tasks: [task('a', 'in_progress')], messages: [message('m')] });
    await click(get('team-thread-api')!);
    expect([get('team-agent-page')!.getAttribute('aria-label'), get('team-task-a') !== null]).toEqual(['API', true]);
    expect(text('team-messages')).toContain('Text m');
    expect(get('team-message-m')!.querySelector('.team-who')!.textContent).toBe('Lead→API');
    const field = get('team-reply-text') as HTMLTextAreaElement;
    expect(field.getAttribute('aria-label')).toBe('Wiadomość do API');
    await typeInto(field, 'Thanks');
    await press(field, 'Enter');
    expect(automation).toHaveBeenCalledWith('send_message', { toCellId: 'api', text: 'Thanks' });
    expect(await axeViolations(box)).toEqual([]);
    await click(get('team-back')!);
    expect(document.activeElement).toBe(get('team-thread-api'));
  });

  it('shows the newest message without moving the boxes around it', async () => {
    const jump = vi.spyOn(Element.prototype, 'scrollIntoView');
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    try {
      await show({ messages: [message('m')] });
      await click(get('team-thread-api')!);
      const log = get('team-messages')!;
      expect([log.scrollTop, log.parentElement!.scrollTop]).toEqual([500, 0]);
      log.scrollTop = 0;
      await act(async () => { store.update((s: any) => ({ ...s, automation: { ...s.automation, messages: [message('m'), message('n')] } })); });
      expect([log.scrollTop, log.parentElement!.scrollTop]).toEqual([500, 0]);
      expect(jump).not.toHaveBeenCalled();
    } finally { jump.mockRestore(); height.mockRestore(); }
  });
});

describe('the agents', () => {
  const agents = async () => { await choose('right-panel-more', 'team-open-agents'); };
  const run = (id: string) => { const el = get(`team-agent-${id}`)!.querySelector<HTMLElement>('[data-testid="team-state"]'); return el ? [el.querySelector<HTMLElement>('.smark')?.dataset.state ?? null, el.textContent] : null; };

  it('are rows with what each does, without a word about roles, and open their page', async () => {
    const box = await show();
    await agents();
    expect([run('lead'), run('api')], 'nothing of one at rest').toEqual([['working', 'Pracuje'], null]);
    expect(text('team-agents')).not.toMatch(/MCP|Koordynator|Wykonawca|Bez roli/);
    expect(await axeViolations(box)).toEqual([]);
    await click(get('team-agent-lead')!);
    await click(get('team-show-agent')!);
    expect(focusCell).toHaveBeenCalledWith('lead');
  });

  it('say the same as their tasks: what the cell waits for, whatever the state of its turn', async () => {
    const runtime = (status: string) => automation.mockImplementation(async (operation) => (operation === 'list_agents' ? [{ cellId: 'lead', status: 'working' }, { cellId: 'api', status }] : {}));
    // Codex, whose every ended turn is `needs_attention`; Claude has it only for a question and a failure.
    runtime('needs_attention');
    try {
      await show({ tasks: [task('a', 'in_progress')] });
      const said = async (mark?: object) => {
        await act(async () => { store.setUi({ waits: mark ? { api: { since: 1, ...mark } } : {} }); });
        const el = get('team-task-a')!.querySelector<HTMLElement>('[data-testid="team-state"]')!;
        const ofTask = [el.querySelector<HTMLElement>('.smark')?.dataset.state ?? null, el.textContent];
        await agents();
        const ofAgent = run('api');
        await click(get('team-back')!);
        return [ofAgent, ofTask];
      };
      expect(await said()).toEqual([['ask', 'Ma pytanie'], ['ask', 'Czeka na Ciebie']]);
      expect(await said({ kind: 'done' })).toEqual([['done', 'Gotowe'], ['working', 'Pracuje']]);
      for (const kind of ['done', 'interrupted']) expect(await said({ kind, seenAt: 2 }), kind).toEqual([null, ['working', 'Pracuje']]);
      expect(await said({ kind: 'permission', tool: 'Bash', seenAt: 2 })).toEqual([['ask', 'Czeka na zgodę: Bash'], ['ask', 'Czeka na zgodę']]);
      for (const seenAt of [undefined, 2]) {
        expect(await said({ kind: 'limit', error: 'rate_limit', seenAt })).toEqual([['limit', 'Osiągnięto limit użycia'], ['limit', 'Osiągnięto limit użycia']]);
        expect(await said({ kind: 'error', error: 'server_error', seenAt })).toEqual([['error', 'Błąd'], ['error', 'Błąd']]);
      }
      expect(get('team-task-a')!.querySelector<HTMLElement>('[data-testid="team-state"]')!.title).toBe('błąd serwera');
    } finally { runtime('ready'); act(() => store.setUi({ waits: {} })); }
  });

  it('that ended on their own wish have the ring of their cell, and only an exit code is an error', async () => {
    automation.mockImplementation(async (operation) => (operation === 'list_agents' ? [{ cellId: 'lead', status: 'working' }, { cellId: 'api', status: 'exited' }] : {}));
    try {
      await show();
      await agents();
      expect(run('api')).toEqual(['exited', 'Agent zakończył działanie']);
      await mounted!.unmount();
      exit = { kind: 'cli-exited', code: 1 };
      await show();
      await agents();
      expect(run('api')).toEqual(['error', 'Agent zakończył działanie (kod 1)']);
    } finally {
      exit = undefined;
      automation.mockImplementation(async (operation) => (operation === 'list_agents' ? [{ cellId: 'lead', status: 'working' }, { cellId: 'api', status: 'ready' }] : {}));
    }
  });
});

describe('the activity', () => {
  it('names a chat by its title, and what happened in the words of the tab', async () => {
    const { change } = threadsOf({ t1: { title: 'Fix the login', provider: 'claude', agentRef: 'builtin:claude', archived: true } });
    const event = (id: string, cellId: string, action = 'app_ok') => ({ id, projectId: 'p', action, detail: 'ssh addHost: web', cellId, createdAt: now });
    const box = await show({ events: [event('e1', 'lead'), event('e2', 'thread:t1', 'task_in_progress'), event('e3', 'thread:gone')] });
    await choose('right-panel-more', 'team-open-activity');
    await change({ t1: {} });
    expect([...box.querySelectorAll('.team-event .team-who')].map((w) => w.textContent)).toEqual(['Agent niedostępny', 'Fix the login', 'Lead']);
    expect([...box.querySelectorAll('.team-event-word')].map((w) => w.textContent)).toEqual(['Akcja w unimux', 'Pracuje', 'Akcja w unimux']);
    expect(await axeViolations(box)).toEqual([]);
  });
});

describe('the look', () => {
  it('ends long names with an ellipsis in a box of their own', () => {
    const css = readFileSync('src/renderer/src/components/teamPanel.css', 'utf8');
    for (const selector of ['.team-name', '.team-page-title', '.team-state > span:last-child', '.team-event-detail']) {
      expect(css, selector).toMatch(new RegExp(`\\n${selector.replace(/[.>]/g, '\\$&')} \\{[^}]*overflow: hidden[^}]*text-overflow: ellipsis; white-space: nowrap`));
    }
    // Amber is for full access alone.
    expect(css).not.toContain('--status-warning');
  });
});
