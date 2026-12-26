// "Zespół AI" (1.1.2 redesign): the bottom panel of agent tasks and messages over unimux's MCP server. One compact header (the
// tabs with their counts, the MCP state, the agent filter, the actions), then per tab a list and its detail side by side:
// tasks grouped by state (in progress, open, done) with who assigned what to whom and how long ago; message threads per agent
// with a composer; the agents with their runtime and MCP state; the activity log. The resizable height stays (PanelSplitter).
// The logic (groups, threads, filter, copied texts) is in shared/teamPanel.ts.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { isClosedTask, taskPrompt, type AgentMessage, type AgentRuntimeStatus, type AgentTask, type AutomationInput, type AutomationOperation, type TaskStatus } from '../../../shared/automation';
import { taskReason, threadIdOf } from '../../../shared/conductor';
import type { ProviderId } from '../../../shared/providers';
import { getProfile } from '../../../shared/state';
import {
  TASK_LABELS, TASK_TONES,
  activityOf, agentStuck, groupTasks, messageThreads, openPrerequisites, polishPlural, reassignInput, resultText, stateSince, stuckAgents, taskStuck, teamCounts, threadMessages, threadTaskStuck, stoppedState,
  type Stuck, type StuckAgent, type TaskGroupId,
} from '../../../shared/teamPanel';
import type { AppState, Cell, Tab } from '../../../shared/types';
import type { ChatThread } from '../../../shared/chat';
import { isCliId } from '../../../shared/cliStatus';
import { errorPhrase } from '../../../shared/alerts';
import { markOf, wordOf, type AppState as ShownState } from '../../../shared/stateMarks';
import { waitAge } from '../../../shared/waiting';
import { focusCell } from '../actions';
import { shownTitle } from '../agent/machineLine';
import { initThreadIndex, useThreads } from '../agent/threadIndex';
import { changeAgentRole } from '../agentRoles';
import { programName, useAgentFileNames } from '../cellNames';
import { useAgentNames } from '../catalog/useAgentNames';
import { useI18n } from '../i18n';
import { agentStartedAt, HEALTH_BASELINE, noteStatuses, restartAgentWithTasks, useCliExits } from '../teamHealth';
import { terminals } from '../terminals/TerminalManager';
import { askChoice, setUi, toast, useStore } from '../store';
import { CellCost } from '../usage/CellCost';
import { useWaitClock } from '../waitClock';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Input';
import { Item } from '../ui/Item';
import { ITEM_FOCUS_ATTR, PanelHeader, PanelList } from '../ui/Panel';
import { Select } from '../ui/Select';
import { Tabs } from '../ui/Tabs';
import { Textarea } from '../ui/Textarea';
import { PanelEmpty } from './PanelEmpty';
import { ProviderIcon } from './ProviderIcons';
import { RoleSelect } from './RoleSelect';
import { StatusMark, type StatusKind } from './StatusMark';
import './teamPanel.css';

type Tr = ReturnType<typeof useI18n>['tr'];
type TabId = 'tasks' | 'messages' | 'agents' | 'activity';
interface Agent { cell: Cell; grid: Tab; name: string; cli: 'claude' | 'codex' }
/** What the mark of an agent shows; a thread may have any provider. */
interface Marked { cli: ProviderId }

/** What the state of its turn says where its cell waits for nothing (stoppedState says more): the mark and the word of 7.2. */
const runtimeStates: Record<AgentRuntimeStatus, ShownState> = { starting: 'working', working: 'working', ready: 'rest', needs_attention: 'question', unknown: 'rest', exited: 'rest' };
const groupLabels = { progress: 'W trakcie', open: 'Otwarte', done: 'Zakończone' } as const;
const tabLabels = { tasks: 'Zadania', messages: 'Wiadomości', agents: 'Agenci', activity: 'Aktywność' } as const;
/** What an activity entry did (automation.ts log actions; 1.2.8 app_*: an agent's unimux tool, unimux-app mcp_app/activity.rs; 1.3.0 agents started by agents, unimux-mcp service/spawn_log.rs); others show no label. */
const actionLabels: Record<string, Parameters<Tr>[0]> = {
  task_created: 'Nowe zadanie', task_in_progress: 'W trakcie', task_blocked: 'Zablokowane', task_completed: 'Ukończone', task_cancelled: 'Anulowane', message: 'Wiadomość',
  app_ok: 'Akcja w unimux', app_denied: 'Odmowa', app_failed: 'Nieudana akcja',
  agent_spawn: 'Agent uruchomił agenta', agent_spawn_refused: 'Odmowa uruchomienia agenta', agent_spawn_denied: 'Uruchomienie agenta odrzucone', agents_stopped: 'Zatrzymano agentów',
};

/** The colour class of an activity entry's action; the others stay neutral. */
const actionTones: Record<string, string> = {
  task_completed: 'is-ok', task_in_progress: 'is-warning', task_blocked: 'is-accent', app_denied: 'is-warning', app_failed: 'is-warning',
  agent_spawn_refused: 'is-warning', agent_spawn_denied: 'is-warning',
};

/**
 * The name of an agent or a grid: a long one ends with an ellipsis and is whole in its tooltip. It keeps room for its first
 * letters and leaves a short one next to it whole ("Ty", "Du"): letters may be wider than a digit, which is what `ch` measures.
 */
function Name({ children }: { children: string }) {
  return <span className="team-name" title={children} style={children.length <= 6 ? { flexShrink: 0 } : { minWidth: '6ch' }}>{children}</span>;
}

/** The mark of an agent (Claude's spark, Codex's cloud) or the user. */
function Mark({ agent }: { agent?: Marked }) {
  return <span className="team-mark">{agent ? <ProviderIcon provider={agent.cli} size={12} /> : <Icon name="terminal" size={12} />}</span>;
}

/** "12 min", "3 godz." from a time; the exact time is in the title. */
function Age({ at, now, tr, language }: { at: number; now: number; tr: Tr; language: string }) {
  const age = waitAge(at, now);
  return <time className="team-age" dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString(language)}>{tr(age.key, age.params)}</time>;
}

/** 1.1.4: "W kolejce od 4 min", how long an open task is in its state (live with the panel's clock). */
const stateLabels = { queued: 'W kolejce od {time}', in_progress: 'W trakcie od {time}', blocked: 'Zablokowane od {time}' } as const;
const ageText = (since: number, now: number, tr: Tr) => {
  const age = waitAge(since, now);
  return age.key === 'teraz' ? tr('< 1 min') : tr(age.key, age.params);
};
function StateAge({ task, now, tr, language }: { task: AgentTask; now: number; tr: Tr; language: string }) {
  if (isClosedTask(task)) return <Age at={task.updatedAt} now={now} tr={tr} language={language} />;
  const since = stateSince(task);
  return <time className="team-age" dateTime={new Date(since).toISOString()} title={new Date(since).toLocaleString(language)}>
    {tr(stateLabels[task.status as keyof typeof stateLabels], { time: ageText(since, now, tr) })}
  </time>;
}

/** Nobody works on the task until the user acts; an agent that asks, or whose limit passes by itself, goes on. */
const isDown = (stuck: Stuck): boolean => stuck.kind !== 'waiting' || stuck.state === 'failed';
/** The words and the mark of a stuck task (shared/teamPanel.ts taskStuck): the badge says what, the tooltip why. */
const stuckMarks: Record<Stuck['kind'], StatusKind> = { 'never-started': 'idle', ended: 'error', closed: 'exited', waiting: 'ask' };
function stuckWords(stuck: Stuck, task: AgentTask, now: number, tr: Tr): { label: string; hint: string } {
  switch (stuck.kind) {
    case 'never-started': return { label: tr('Agent nie wystartował'), hint: tr('Agent nie połączył się z MCP od {time}. Zadanie do niego nie dotrze, dopóki agent nie wystartuje.', { time: ageText(Math.max(task.createdAt, agentStartedAt(task.cellId) ?? 0, HEALTH_BASELINE), now, tr) }) };
    case 'ended': return { label: stuck.code ? tr('Agent zakończył działanie (kod {code})', { code: stuck.code }) : tr('Agent zakończył działanie'), hint: tr('CLI agenta zakończył działanie, więc nikt nie pracuje nad zadaniem.') };
    case 'closed': return { label: tr('Agent zamknięty'), hint: tr(threadIdOf(task.cellId) !== null ? 'Wątek agenta jest w archiwum albo już go nie ma. Przydziel zadanie innemu agentowi albo je anuluj.' : stuck.archived ? 'Siatka agenta jest zamknięta (w historii). Przydziel zadanie innemu agentowi albo je anuluj.' : 'Komórka agenta jest zamknięta. Przydziel zadanie innemu agentowi albo je anuluj.') };
    case 'waiting': return stuck.state
      ? { label: tr(wordOf(stuck.state)!.key), hint: tr(errorPhrase(stuck.error)) }
      : { label: tr('Czeka na Ciebie'), hint: tr('Agent czeka na Twoją odpowiedź.') };
  }
}
function StuckTag({ stuck, task, now, tr }: { stuck: Stuck; task: AgentTask; now: number; tr: Tr }) {
  const { label, hint } = stuckWords(stuck, task, now, tr);
  return <Badge testId="team-stuck-tag" data-state={stuck.kind} tone={isDown(stuck) ? 'danger' : stuck.state ? 'neutral' : 'accent'} className={cx('team-stuck-tag', isDown(stuck) && 'is-down')} title={hint}><StatusMark kind={(stuck.state && markOf(stuck.state, 'cell')) ?? stuckMarks[stuck.kind]} />{label}</Badge>;
}

const clock = (at: number, language: string) => {
  const d = new Date(at);
  return Date.now() - at < 86_400_000 ? d.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString(language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export function AutomationPanel() {
  const { tr, errorText, language } = useI18n();
  // Only what the panel shows: a change of a terminal title or a layout does not render it again.
  const automation = useStore((s) => s.s.automation);
  const projects = useStore((s) => s.s.projects);
  const activeProjectId = useStore((s) => s.s.activeProjectId);
  const profiles = useStore((s) => s.s.profiles);
  const shell = useStore((s) => s.s.settings.shell);
  const agentFiles = useAgentFileNames();
  const info = useStore((s) => s.ui.mcpInfo);
  const waits = useStore((s) => s.ui.waits);
  const project = projects.find((p) => p.id === activeProjectId) ?? null;
  const [tab, setTab] = useState<TabId>('tasks');
  const [filter, setFilter] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [thread, setThread] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [runtime, setRuntime] = useState<Record<string, AgentRuntimeStatus> | null>(null);
  const section = useRef<HTMLElement>(null);
  const [height, setHeight] = useState<number | null>(readPanelHeight);
  const now = useWaitClock(true);
  /** A drag only renders the new height; the end of the drag and every key step save it. */
  const changeHeight = (next: number, save: boolean) => {
    setHeight(next);
    if (save) try { localStorage.setItem(HEIGHT_KEY, String(next)); } catch { /* the height just is not remembered */ }
  };

  const agents = useMemo<Agent[]>(() => {
    const s = { profiles } as AppState;
    return project?.tabs.flatMap((grid) => grid.cells.flatMap((cell) => {
      const profile = getProfile(s, cell.profileId);
      if (!isCliId(profile.cli) || cell.ssh) return [];
      return [{ cell, grid, cli: profile.cli, name: cell.name ?? programName(cell, profiles, shell, tr) }];
    })) ?? [];
  }, [project, profiles, shell, tr, agentFiles]);
  const agentOf = useMemo(() => new Map(agents.map((a) => [a.cell.id, a])), [agents]);
  /** 1.1.4: agents of closed grids (the project's history) keep their name on their tasks. */
  const archived = useMemo(() => {
    const s = { profiles } as AppState;
    return new Map(project?.archive.flatMap((grid) => grid.cells.flatMap((cell) => {
      const profile = getProfile(s, cell.profileId);
      return !isCliId(profile.cli) ? [] : [[cell.id, { name: cell.name ?? programName(cell, profiles, shell, tr), cli: profile.cli }] as const];
    })) ?? []);
  }, [project, profiles, shell, tr, agentFiles]);
  const filterId = filter && agentOf.has(filter) ? filter : null;
  const tasks = useMemo(() => automation.tasks.filter((t) => t.projectId === project?.id), [automation.tasks, project?.id]);
  const messages = useMemo(() => automation.messages.filter((m) => m.projectId === project?.id), [automation.messages, project?.id]);
  /** 1.3.0: the threads of Agent mode, the members of channels among them, are in no grid. They are read only when something is about one. */
  const hasThreads = useMemo(() => {
    const isThread = (...actors: Array<string | undefined>) => actors.some((actor) => threadIdOf(actor) !== null);
    return tasks.some((t) => isThread(t.cellId, t.fromCellId)) || messages.some((m) => isThread(m.toCellId, m.fromCellId))
      || automation.events.some((e) => e.projectId === project?.id && isThread(e.cellId));
  }, [tasks, messages, automation.events, project?.id]);
  const [threadsRead, setThreadsRead] = useState<'no' | 'yes' | 'failed'>('no');
  useEffect(() => {
    if (!hasThreads) return;
    let disposed = false;
    initThreadIndex().then(() => { if (!disposed) setThreadsRead('yes'); }, () => { if (!disposed) setThreadsRead('failed'); });
    return () => { disposed = true; };
  }, [hasThreads]);
  const threads = useThreads({ projectId: project?.id ?? '', includeArchived: true });
  const threadOf = useMemo(() => new Map(threads.map((t) => [`thread:${t.id}`, t])), [threads]);
  const nameOf = useAgentNames(hasThreads ? threads.map((t) => t.agentRef) : []);
  const name = (cellId?: string) => {
    if (!cellId) return tr('Ty');
    if (threadIdOf(cellId) === null) return agentOf.get(cellId)?.name ?? (archived.has(cellId) ? tr('{name} (zamknięta siatka)', { name: archived.get(cellId)!.name }) : tr('Agent niedostępny'));
    const of = threadOf.get(cellId);
    return of ? nameOf(of.agentRef) : threadsRead === 'no' ? '…' : tr('Agent niedostępny');
  };
  /** The mark of a task's agent: its CLI's icon, also in a closed grid, or the provider's of a thread; none for one that is gone. */
  const markOf = (cellId?: string): Marked | undefined => {
    if (!cellId) return undefined;
    const of = threadOf.get(cellId);
    return of ? { cli: of.provider } : agentOf.get(cellId) ?? archived.get(cellId);
  };
  const counts = teamCounts(tasks, messages, filterId);

  useEffect(() => { setSelectedTaskId(null); setComposing(false); setFilter(''); setThread(null); }, [project?.id]);
  // The filter picks the thread with that agent.
  useEffect(() => { setThread(filterId); }, [filterId]);

  useEffect(() => {
    if (!project) return;
    let disposed = false;
    const refresh = async () => {
      try {
        const list = await window.mc.automation('list_agents', { projectId: project.id }) as Array<{ cellId: string; status: AgentRuntimeStatus }>;
        if (!disposed) setRuntime((prev) => { const next = Object.fromEntries(list.map((a) => [a.cellId, a.status])); noteStatuses(prev, next); return next; });
      } catch { /* The project may have been removed while the request was pending. */ }
    };
    void refresh();
    // Main pushes every status change; the slow poll is only a fallback. A "starting" agent counts as started now (stuck tasks).
    const off = window.mc.on('automation:statuses', (statuses) => { if (!disposed) setRuntime((prev) => { noteStatuses(prev, statuses); return statuses; }); });
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => { disposed = true; off(); clearInterval(timer); };
  }, [project?.id]);

  const run = async <K extends AutomationOperation,>(operation: K, args: AutomationInput<K>): Promise<boolean> => {
    setBusy(true);
    try { await window.mc.automation(operation, args); return true; }
    catch (error) { toast(errorText(String(error).replace(/^Error: /, '')), 'error'); return false; }
    finally { setBusy(false); }
  };
  const copy = (text: string, done: Parameters<Tr>[0] = 'Skopiowano. Wklej do wybranego agenta.') => { window.mc.clipboardWrite(text); toast(tr(done)); };
  /** Closed tasks an open task still depends on stay (main keeps them), so they are neither counted nor offered for removal. */
  const needed = useMemo(() => new Set(automation.tasks.filter((t) => !isClosedTask(t)).flatMap((t) => t.dependsOn ?? [])), [automation.tasks]);
  const removable = (task: AgentTask) => isClosedTask(task) && !needed.has(task.id);
  const remove = (kind: 'task' | 'message', ids?: string[]) => {
    if (!project) return;
    void run('remove_items', { projectId: project.id, kind, ...(ids ? { ids } : {}) }).then((ok) => { if (ok && kind === 'task' && ids?.includes(selectedTaskId ?? '')) setSelectedTaskId(null); });
  };
  /** Removing all finished items asks first (like removing a project). */
  const removeAll = async (kind: 'task' | 'message', count: number) => {
    const choice = await askChoice(
      kind === 'task' ? tr('Usunąć {count} zakończonych zadań?', { count }) : tr('Usunąć {count} przeczytanych wiadomości?', { count }),
      tr('Tego nie można cofnąć. Otwarte zadania i nieprzeczytane wiadomości zostają.'),
      [{ label: tr(kind === 'task' ? 'Usuń zakończone' : 'Usuń przeczytane'), value: 'yes', danger: true }],
    );
    if (choice === 'yes') remove(kind);
  };
  // 1.1.4: why open tasks do not move, from what the panel already has (cells, MCP connections, runtime, the terminals' exits).
  const exits = useCliExits(useMemo(() => agents.map((a) => a.cell.id), [agents]));
  const stuck = useMemo(() => {
    const map = new Map<string, Stuck>();
    for (const task of tasks) {
      if (threadIdOf(task.cellId) !== null) {
        const s = threadsRead === 'yes' ? threadTaskStuck(task, threadOf.get(task.cellId)) : null;
        if (s) map.set(task.id, s);
        continue;
      }
      const open = agentOf.has(task.cellId);
      const exit = exits.get(task.cellId);
      const s = taskStuck(task, {
        open, archived: !open && archived.has(task.cellId), connected: !!info.connectedCellIds?.includes(task.cellId), runtime: runtime?.[task.cellId], wait: waits[task.cellId],
        cliExited: !!exit, exitCode: exit?.code, startedAt: agentStartedAt(task.cellId),
      }, now, HEALTH_BASELINE);
      // With the MCP server down no agent can connect: its own banner says that, not one per task.
      if (s && !(s.kind === 'never-started' && !info.running)) map.set(task.id, s);
    }
    return map;
  }, [tasks, agentOf, archived, threadOf, threadsRead, exits, info.connectedCellIds, info.running, runtime, waits, now]);
  const stuckList = useMemo(() => stuckAgents(filterId ? tasks.filter((t) => t.cellId === filterId) : tasks, stuck), [tasks, stuck, filterId]);
  const stuckCells = useMemo(() => new Set(stuckAgents(tasks, stuck).map((a) => a.cellId)), [tasks, stuck]);
  const restart = (cellId: string) => { restartAgentWithTasks(cellId); toast(tr('Uruchamiam ponownie: {name}', { name: name(cellId) })); };
  /** An open task of a closed agent goes to another one: a new task with the same instructions, the old one cancelled. */
  const reassign = async (ids: readonly string[], cellId: string) => {
    for (const task of tasks.filter((t) => ids.includes(t.id) && !isClosedTask(t))) {
      if (!(await run('create_task', reassignInput(task, cellId)))) return;
      await run('update_task', { taskId: task.id, status: 'cancelled' });
    }
    toast(tr('Przydzielono: {name}', { name: name(cellId) }));
  };
  const cancel = async (ids: readonly string[]) => { for (const taskId of ids) if (!(await run('update_task', { taskId, status: 'cancelled' }))) return; };
  const ctx: Ctx = { tr, language, now, busy, paused: automation.paused, agents, agentOf, name, run, copy, remove, removeAll, removable, filterId, stuck, restart, reassign, cancel, markOf, threadOf, stuckCells };

  const tabs: Array<{ id: TabId; count?: number; alert?: boolean }> = [
    { id: 'tasks', count: counts.openTasks }, { id: 'messages', count: counts.unread, alert: counts.unread > 0 }, { id: 'agents', count: agents.length }, { id: 'activity' },
  ];
  return <section ref={section} data-testid="team-panel" className="team-panel" aria-label={tr('Zadania i wiadomości agentów')} style={height ? { '--automation-height': `${height}px` } as CSSProperties : undefined}>
    <PanelSplitter section={section} height={height} onChange={changeHeight} />
    <PanelHeader testId="team-head" className="team-head" title={tr('Zespół AI')} actions={<>
      <McpPill info={info} tr={tr} />
      <Tabs className="team-tabs" ariaLabel={tr('Zespół AI')} value={tab} onChange={(id) => setTab(id as TabId)}
        tabs={tabs.map((t) => ({ id: t.id, label: tr(tabLabels[t.id]), testId: `team-tab-${t.id}`, badge: t.count === undefined ? undefined : <Badge tone={t.alert ? 'accent' : 'neutral'}>{t.count}</Badge> }))} />
      <span className="team-grow" />
      {agents.length > 1 && <Select className="team-filter" title={tr('Filtruj według agenta')} aria-label={tr('Filtruj według agenta')} value={filterId ?? ''} onChange={(e) => setFilter(e.target.value)}>
        <option value="">{tr('Wszyscy agenci')}</option>
        {agents.map((a) => <option key={a.cell.id} value={a.cell.id}>{a.name} · {a.grid.name}</option>)}
      </Select>}
      {tab === 'tasks' && project && <Button testId="team-new-task" className="team-new" icon="plus" aria-expanded={composing} disabled={!agents.some((a) => a.cell.role)} onClick={() => setComposing((v) => !v)}>{tr('Nowe zadanie')}</Button>}
      <IconButton icon={automation.paused ? 'play' : 'pause'} label={tr(automation.paused ? 'Wznów automatyzację' : 'Wstrzymaj automatyzację')} pressed={automation.paused} disabled={busy}
        onClick={() => void run('set_paused', { paused: !automation.paused })} />
      <IconButton icon="close" label={tr('Zamknij')} onClick={() => setUi({ automationOpen: false })} />
    </>} />
    {automation.paused && <div role="status" className="team-notice">
      <Callout tone="warning" actions={<Button size="sm" disabled={busy} onClick={() => void run('set_paused', { paused: false })}>{tr('Wznów automatyzację')}</Button>}>
        {tr('Automatyzacja wstrzymana. Wyniki trwających zadań nadal można odebrać.')}
      </Callout>
    </div>}
    {!info.running && !info.starting && <div className="team-notice">
      <Callout tone="danger" actions={<Button size="sm" disabled={busy} onClick={() => { setBusy(true); void window.mc.retryMcp().then((mcpInfo) => setUi({ mcpInfo })).catch(() => {}).finally(() => setBusy(false)); }}>{tr('Spróbuj ponownie')}</Button>}>
        {tr('Serwer MCP nie działa. Agenci nie widzą zadań ani wiadomości, dopóki nie wystartuje.')}{info.error ? ` (${info.error})` : ''}
      </Callout>
    </div>}
    {project && tab === 'tasks' && stuckList.length > 0 && <StuckBanner ctx={ctx} list={stuckList} tasks={tasks} />}
    {!project ? <PanelEmpty className="team-empty"><p>{tr('Najpierw dodaj projekt')}</p></PanelEmpty>
      : tab === 'tasks' ? <TasksView ctx={ctx} tasks={tasks} selectedId={selectedTaskId} select={setSelectedTaskId} composing={composing} setComposing={setComposing} />
      : tab === 'messages' ? <MessagesView ctx={ctx} messages={messages} thread={thread} setThread={setThread} />
      : tab === 'agents' ? <AgentsView ctx={ctx} info={info} runtime={runtime} waits={waits} tasks={tasks} projectId={project.id} exits={exits} />
      : <ActivityView ctx={ctx} projectId={project.id} />}
  </section>;
}

interface Ctx {
  tr: Tr; language: string; now: number; busy: boolean; paused: boolean; filterId: string | null;
  agents: Agent[]; agentOf: Map<string, Agent>; name: (cellId?: string) => string;
  run: <K extends AutomationOperation>(operation: K, args: AutomationInput<K>) => Promise<boolean>;
  copy: (text: string, done?: Parameters<Tr>[0]) => void;
  remove: (kind: 'task' | 'message', ids?: string[]) => void;
  removeAll: (kind: 'task' | 'message', count: number) => Promise<void>;
  removable: (task: AgentTask) => boolean;
  /** 1.1.4: why an open task is stuck, by task id, and the fixes. */
  stuck: ReadonlyMap<string, Stuck>;
  restart: (cellId: string) => void;
  reassign: (taskIds: readonly string[], cellId: string) => Promise<void>;
  cancel: (taskIds: readonly string[]) => Promise<void>;
  markOf: (cellId?: string) => Marked | undefined;
  /** By the actor (`thread:<id>`). */
  threadOf: ReadonlyMap<string, ChatThread>;
  /** Agents with a stuck task (not counting a wait for the user). */
  stuckCells: ReadonlySet<string>;
}

/** The banner's title: "2 zadania stoją: agent nie działa" (the Polish plural picks the key). */
const stuckTitle = (n: number, tr: Tr) => {
  const form = polishPlural(n);
  return form === 'one' ? tr('Zadanie stoi: agent nie działa') : tr(form === 'few' ? '{n} zadania stoją: agent nie działa' : '{n} zadań stoi: agent nie działa', { n });
};
const restartLabel = (n: number): 'Uruchom ponownie z zadaniem' | 'Uruchom ponownie z zadaniami' => n === 1 ? 'Uruchom ponownie z zadaniem' : 'Uruchom ponownie z zadaniami';

/** Agents an open task of a closed agent can go to instead: open cells with a role; running workers first, then other workers. */
function reassignTargets(ctx: Ctx, except?: string): Agent[] {
  const rank = (a: Agent) => (a.cell.role === 'worker' ? 0 : 2) + (ctx.stuckCells.has(a.cell.id) ? 1 : 0);
  return ctx.agents.filter((a) => a.cell.role && a.cell.id !== except).sort((a, b) => rank(a) - rank(b));
}

/** "Przydziel ponownie" to another agent: the picker and its button (an archived or closed agent's open tasks). */
function ReassignTo({ ctx, taskIds, except }: { ctx: Ctx; taskIds: readonly string[]; except?: string }) {
  const { tr, busy, paused } = ctx;
  const targets = reassignTargets(ctx, except);
  const [pick, setPick] = useState('');
  const target = targets.some((a) => a.cell.id === pick) ? pick : targets[0]?.cell.id ?? '';
  if (!targets.length) return null;
  return <span className="team-reassign">
    <Select className="team-reassign-agent" aria-label={tr('Przydziel komu')} title={tr('Przydziel komu')} value={target} disabled={busy} onChange={(e) => setPick(e.target.value)}>
      {targets.map((a) => <option key={a.cell.id} value={a.cell.id}>{a.name} · {a.grid.name}</option>)}
    </Select>
    <Button size="sm" disabled={busy || paused || !target} onClick={() => void ctx.reassign(taskIds, target)}>{tr('Przydziel ponownie')}</Button>
  </span>;
}

/**
 * 1.1.4: at the top of the tasks when open tasks cannot move because their agent does not run: one row per agent with the
 * reason and the fix (restart it with its tasks and show it, or for a closed agent assign the tasks to another one or cancel).
 */
function StuckBanner({ ctx, list, tasks }: { ctx: Ctx; list: StuckAgent[]; tasks: AgentTask[] }) {
  const { tr, name, busy, now } = ctx;
  const count = list.reduce((n, a) => n + a.taskIds.length, 0);
  const restartable = list.filter((a) => a.kind !== 'closed');
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return <div className="team-notice"><Callout testId="team-stuck" tone="danger" className="team-stuck">
    <div className="team-stuck-head">
      <strong data-testid="team-stuck-title" className="team-stuck-title">{stuckTitle(count, tr)}</strong>
      {restartable.length > 1 && <Button size="sm" disabled={busy} onClick={() => restartable.forEach((a) => ctx.restart(a.cellId))}>{tr('Uruchom ponownie wszystkich')}</Button>}
    </div>
    <ul className="team-stuck-list">
      {list.map((a) => {
        const first = byId.get(a.taskIds[0])!;
        const titles = a.taskIds.map((id) => byId.get(id)?.title).filter(Boolean).join('\n');
        return <li key={a.cellId} data-testid={`team-stuck-row-${a.cellId}`} className="team-stuck-row">
          <span className="team-who"><Mark agent={ctx.markOf(a.cellId)} /><Name>{name(a.cellId)}</Name></span>
          <StuckTag stuck={a} task={first} now={now} tr={tr} />
          <span className="team-stuck-count" title={titles}>{tr('zadania: {n}', { n: a.taskIds.length })}</span>
          <span className="team-grow" />
          {a.kind === 'closed' ? <>
            <ReassignTo ctx={ctx} taskIds={a.taskIds} except={a.cellId} />
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void ctx.cancel(a.taskIds)}>{tr(a.taskIds.length === 1 ? 'Anuluj zadanie' : 'Anuluj zadania')}</Button>
          </> : <>
            <Button testId="team-stuck-restart" size="sm" variant="primary" disabled={busy} onClick={() => ctx.restart(a.cellId)}>{tr(restartLabel(a.taskIds.length))}</Button>
            <Button size="sm" icon="external" onClick={() => focusCell(a.cellId)}>{tr('Pokaż agenta')}</Button>
          </>}
        </li>;
      })}
    </ul>
  </Callout></div>;
}

function McpPill({ info, tr }: { info: ReturnType<typeof useStore.getState>['ui']['mcpInfo']; tr: Tr }) {
  const label = info.running ? tr('Serwer MCP działa') : info.starting ? tr('Uruchamianie serwera MCP') : tr('MCP niedostępne');
  return <Badge dot tone={info.running ? 'ok' : info.starting ? 'warning' : 'danger'} title={info.error ?? info.url ?? label} role="status">{label}</Badge>;
}

/**
 * The arrow keys (with Home and End) move along every row under `box`, across its lists, and choose the row they reach. Set on
 * the lists themselves, so it runs before their own keys, and on `box` for a key pressed beside the rows.
 */
function rowKeys(e: KeyboardEvent<HTMLElement>, box: HTMLElement | null) {
  if (e.defaultPrevented || !box) return;
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
  const rows = Array.from(box.querySelectorAll<HTMLElement>(`[${ITEM_FOCUS_ATTR}]`));
  if (!rows.length) return;
  e.preventDefault();
  const i = rows.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
  if (rows[next] === document.activeElement) return;
  rows[next].focus();
  rows[next].click();
}

// ── tasks ────────────────────────────────────────────────────────────────────

function TasksView({ ctx, tasks, selectedId, select, composing, setComposing }: { ctx: Ctx; tasks: AgentTask[]; selectedId: string | null; select: (id: string | null) => void; composing: boolean; setComposing: (v: boolean) => void }) {
  const { tr, filterId } = ctx;
  const groups = useMemo(() => groupTasks(tasks, filterId), [tasks, filterId]);
  const open = groups[0].tasks.length + groups[1].tasks.length;
  const [collapsed, setCollapsed] = useState<Set<TaskGroupId>>(() => new Set(open > 0 ? ['done'] : []));
  const shown = groups.flatMap((g) => g.tasks);
  const selected = tasks.find((t) => t.id === selectedId) ?? null;
  const finished = tasks.filter(ctx.removable).length;
  const list = useRef<HTMLDivElement>(null);
  const onKeys = (e: KeyboardEvent<HTMLElement>) => rowKeys(e, list.current);
  const toggle = (id: TaskGroupId) => setCollapsed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return <div data-testid="team-body" className="team-body">
    <div data-testid="team-box" className="team-list-col">
      {composing && <TaskComposer ctx={ctx} close={() => setComposing(false)} created={() => setComposing(false)} />}
      {!shown.length && !composing && <PanelEmpty className="team-empty">
        <p>{tr(filterId ? 'Ten agent nie ma zadań.' : 'Brak zadań. Przydziel pierwsze zadanie agentowi.')}</p>
        {!filterId && <p>{tr('Koordynator przydziela zadania przez MCP; możesz też zrobić to tutaj.')}</p>}
      </PanelEmpty>}
      {!!shown.length && <div ref={list} data-testid="team-list" className="team-list" onKeyDown={onKeys}>
        {groups.map((group) => !group.tasks.length ? null : <div key={group.id} data-testid={`team-group-${group.id}`} className="team-group">
          <div className="team-group-head">
            <Button testId={`team-group-toggle-${group.id}`} variant="ghost" size="sm" icon="chevron-down" className={cx('team-group-toggle', collapsed.has(group.id) && 'is-folded')} aria-expanded={!collapsed.has(group.id)} onClick={() => toggle(group.id)}>
              {tr(groupLabels[group.id])}<Badge>{group.tasks.length}</Badge>
            </Button>
            {group.id === 'done' && finished > 0 && !collapsed.has('done') && <Button variant="ghost" size="sm" disabled={ctx.busy} onClick={() => void ctx.removeAll('task', finished)}>{tr('Usuń zakończone')}</Button>}
          </div>
          {!collapsed.has(group.id) && <PanelList ariaLabel={`${tr('Zadania')}: ${tr(groupLabels[group.id])}`} className="team-rows" onKeyDown={onKeys}>
            {group.tasks.map((task) => <TaskRow key={task.id} ctx={ctx} task={task} tasks={tasks} selected={task.id === selectedId} onSelect={() => select(task.id === selectedId ? null : task.id)} />)}
          </PanelList>}
        </div>)}
      </div>}
    </div>
    <div data-testid="team-box" className="team-detail-col">
      {selected ? <TaskDetail ctx={ctx} task={selected} tasks={tasks} select={select} />
        : <PanelEmpty className="team-empty"><p>{tr('Wybierz zadanie, aby zobaczyć treść, wynik i akcje.')}</p>
          <p>{tr('Zakończone zadania i przeczytane wiadomości starsze niż 7 dni są usuwane automatycznie.')}</p></PanelEmpty>}
    </div>
  </div>;
}

function StatusDot({ status }: { status: TaskStatus }) {
  return <span className={`team-status is-${status}`} aria-hidden="true" />;
}

function TaskRow({ ctx, task, tasks, selected, onSelect }: { ctx: Ctx; task: AgentTask; tasks: AgentTask[]; selected: boolean; onSelect: () => void }) {
  const { tr, name } = ctx;
  const waits = task.status === 'queued' ? openPrerequisites(task, tasks).length : 0;
  const stuck = ctx.stuck.get(task.id);
  return <Item
    testId={`team-task-${task.id}`} data-state={task.status} data-stuck={stuck?.kind}
    className={cx('team-row', task.status === 'cancelled' && 'is-cancelled')}
    selected={selected} onClick={onSelect}
    media={<StatusDot status={task.status} />}
    title={<span title={task.title}>{task.title}</span>}
    meta={<StateAge task={task} now={ctx.now} tr={tr} language={ctx.language} />}
    description={<>
      <span className="team-who"><Mark agent={ctx.markOf(task.fromCellId)} /><Name>{name(task.fromCellId)}</Name><span className="team-arrow">→</span><Mark agent={ctx.markOf(task.cellId)} /><Name>{name(task.cellId)}</Name></span>
      {stuck && <StuckTag stuck={stuck} task={task} now={ctx.now} tr={tr} />}
      {task.status === 'blocked' && <Badge tone={TASK_TONES.blocked}>{tr('Zablokowane')}</Badge>}
      {waits > 0 && <Badge>{tr('czeka na zadania: {n}', { n: waits })}</Badge>}
      {task.delivery === 'pending' && !isClosedTask(task) && <Badge title={task.deliveryError}>{tr('W skrzynce agenta')}</Badge>}
      {task.status === 'cancelled' && <Badge>{tr('Anulowane')}</Badge>}
    </>}
  />;
}

function TaskDetail({ ctx, task, tasks, select }: { ctx: Ctx; task: AgentTask; tasks: AgentTask[]; select: (id: string | null) => void }) {
  const { tr, name, agentOf, busy, paused, language } = ctx;
  const open = !isClosedTask(task);
  const waits = openPrerequisites(task, tasks);
  const agent = agentOf.get(task.cellId);
  const stuck = ctx.stuck.get(task.id);
  const words = stuck && stuckWords(stuck, task, ctx.now, tr);
  const openOfAgent = tasks.filter((t) => t.cellId === task.cellId && !isClosedTask(t)).length;
  return <article data-testid="team-detail" data-state={task.status} className="team-detail" aria-label={task.title}>
    <div className="team-detail-head">
      <Badge dot tone={TASK_TONES[task.status]}>{tr(TASK_LABELS[task.status])}</Badge>
      <h3 className="team-detail-title">{task.title}</h3>
      <IconButton testId="team-detail-close" icon="close" size="sm" label={tr('Zamknij')} onClick={() => select(null)} />
    </div>
    <div className="team-detail-meta">
      <span className="team-who"><Mark agent={ctx.markOf(task.fromCellId)} /><Name>{name(task.fromCellId)}</Name><span className="team-arrow">→</span><Mark agent={ctx.markOf(task.cellId)} /><Name>{name(task.cellId)}</Name>{agent ? <><span className="team-arrow">·</span><Name>{agent.grid.name}</Name></> : null}</span>
      {open && <StateAge task={task} now={ctx.now} tr={tr} language={language} />}
      <span>{tr('Utworzono {time}', { time: clock(task.createdAt, language) })}</span>
      {task.updatedAt !== task.createdAt && <span>{tr('Zmieniono {time}', { time: clock(task.updatedAt, language) })}</span>}
      <span>{tr(task.delivery === 'native' ? 'Przekazano do sesji' : task.delivery === 'startup' ? 'Prompt startowy' : 'W skrzynce agenta')}</span>
    </div>
    {stuck && words && <Callout testId="team-stuck-callout" data-state={stuck.kind} tone={isDown(stuck) ? 'danger' : 'info'} title={words.label} actions={<>
      {(stuck.kind === 'never-started' || stuck.kind === 'ended') && <Button size="sm" variant="primary" disabled={busy} onClick={() => ctx.restart(task.cellId)}>{tr(restartLabel(openOfAgent))}</Button>}
      {stuck.kind === 'closed' && <ReassignTo ctx={ctx} taskIds={[task.id]} except={task.cellId} />}
      {agent && stuck.kind !== 'closed' && <Button size="sm" icon="external" onClick={() => focusCell(task.cellId)}>{tr('Pokaż agenta')}</Button>}
    </>}>{words.hint}</Callout>}
    {task.blockedReason && <Callout tone="warning" title={tr(task.status === 'cancelled' ? 'Anulowane' : 'Zablokowane')}><span className="team-text">{taskReason(task.blockedReason, tr)}</span></Callout>}
    {waits.length > 0 && <Callout tone="info" title={tr('Czeka na')} actions={waits.map((w) => <Button key={w.id} size="sm" className="team-dep" disabled={!w.task} onClick={() => w.task && select(w.id)}>{w.task ? <><StatusDot status={w.task.status} />{w.task.title}</> : w.id}</Button>)} />}
    {task.deliveryError && open && <p className="team-note">{tr('Oczekuje w skrzynce. Możesz skopiować prompt do terminala.')}</p>}
    {task.result && <section className="team-section">
      <h4>{tr('Wynik zadania')}</h4>
      <p className="team-text">{task.result.summary}</p>
      {(task.result.branch || task.result.commit) && <p className="team-refs">{task.result.branch && <code>{task.result.branch}</code>}{task.result.commit && <code>{task.result.commit}</code>}</p>}
      {task.result.files.length > 0 && <><h5>{tr('Pliki')} <Badge>{task.result.files.length}</Badge></h5><ul className="team-files">{task.result.files.map((f) => <li key={f}><code>{f}</code></li>)}</ul></>}
      {task.result.tests.length > 0 && <><h5>{tr('Testy')}</h5><ul className="team-files">{task.result.tests.map((t) => <li key={t}>{t}</li>)}</ul></>}
    </section>}
    <details className="team-section" open={!task.result}>
      <summary><Icon name="chevron-right" size={12} /><h4>{tr('Treść zadania')}</h4></summary>
      <p className="team-text">{task.prompt}</p>
    </details>
    <div data-testid="team-actions" className="team-actions">
      <Button size="sm" icon="external" disabled={!agent} onClick={() => focusCell(task.cellId)}>{tr('Otwórz agenta')}</Button>
      {task.result && <Button size="sm" icon="copy" onClick={() => ctx.copy(resultText(task.result!), 'Skopiowano wynik.')}>{tr('Kopiuj wynik')}</Button>}
      {open && <Button size="sm" icon="copy" onClick={() => ctx.copy(taskPrompt(task))}>{tr('Kopiuj prompt')}</Button>}
      {open && task.delivery === 'pending' && <Button size="sm" disabled={busy || paused} onClick={() => void ctx.run('deliver_task', { taskId: task.id })}>{tr('Ponów dostarczenie')}</Button>}
      {!open && agent?.cell.role && <Button size="sm" disabled={busy || paused} onClick={() => void ctx.run('create_task', reassignInput(task))}>{tr('Przydziel ponownie')}</Button>}
      <span className="team-grow" />
      {open && <Button size="sm" variant="danger" disabled={busy} onClick={() => void ctx.run('update_task', { taskId: task.id, status: 'cancelled' })}>{tr('Anuluj zadanie')}</Button>}
      {ctx.removable(task) && <Button size="sm" variant="danger" disabled={busy} onClick={() => ctx.remove('task', [task.id])}>{tr('Usuń')}</Button>}
    </div>
  </article>;
}

/** The inline "Nowe zadanie" form at the top of the list: agent, title, instructions; Ctrl+Enter assigns, Escape closes. */
function TaskComposer({ ctx, close, created }: { ctx: Ctx; close: () => void; created: () => void }) {
  const { tr, busy, paused } = ctx;
  const recipients = ctx.agents.filter((a) => a.cell.role);
  const [target, setTarget] = useState(ctx.filterId && recipients.some((a) => a.cell.id === ctx.filterId) ? ctx.filterId : recipients[0]?.cell.id ?? '');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const valid = !!target && !!title.trim() && !!prompt.trim();
  const submit = () => {
    if (!valid || busy || paused) return;
    void ctx.run('create_task', { cellId: target, title: title.trim(), prompt: prompt.trim() }).then((ok) => { if (ok) created(); });
  };
  return <form data-testid="team-compose" className="team-compose" aria-label={tr('Nowe zadanie')} onSubmit={(e) => { e.preventDefault(); submit(); }}
    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }}>
    <div className="team-compose-row">
      <Select className="team-compose-agent" aria-label={tr('Odbiorca')} value={target} disabled={busy || !recipients.length} onChange={(e) => setTarget(e.target.value)}>
        {!recipients.length && <option value="">{tr('Brak agentów')}</option>}
        {recipients.map((a) => <option key={a.cell.id} value={a.cell.id}>{a.name} · {a.grid.name}</option>)}
      </Select>
      <Input testId="team-compose-title" className="team-compose-title" autoFocus aria-label={tr('Tytuł zadania')} placeholder={tr('Tytuł zadania')} disabled={busy} maxLength={140} value={title} onChange={setTitle} />
    </div>
    <Textarea testId="team-compose-text" aria-label={tr('Treść zadania')} placeholder={tr('Treść zadania')} disabled={busy} maxLength={32000} rows={3} value={prompt} onChange={setPrompt} />
    <div className="team-compose-row">
      <span className="team-note team-grow">{tr('Ctrl+Enter przydziela, Esc zamyka.')}</span>
      <Button size="sm" variant="ghost" onClick={close}>{tr('Anuluj')}</Button>
      <Button size="sm" variant="primary" type="submit" disabled={!valid || busy || paused}>{tr('Przydziel zadanie')}</Button>
    </div>
  </form>;
}

// ── messages ─────────────────────────────────────────────────────────────────

function MessagesView({ ctx, messages, thread, setThread }: { ctx: Ctx; messages: AgentMessage[]; thread: string | null; setThread: (id: string | null) => void }) {
  const { tr, name, agentOf, markOf, now, language } = ctx;
  const threads = useMemo(() => messageThreads(messages), [messages]);
  const shown = useMemo(() => threadMessages(messages, thread), [messages, thread]);
  const read = shown.filter((m) => m.readAt).length;
  const log = useRef<HTMLDivElement>(null);
  // To the newest message. In a narrow panel the thread around the log scrolls instead. Not scrollIntoView: it moves every box around
  // the log, and with them the field to write in out of view.
  useEffect(() => { for (const box of [log.current, log.current?.parentElement]) if (box) box.scrollTop = box.scrollHeight; }, [thread, shown.length]);
  const preview = (m: AgentMessage) => `${name(m.fromCellId)} → ${name(m.toCellId)}: ${m.text}`;
  return <div data-testid="team-body" className="team-body is-messages">
    <div data-testid="team-box" className="team-list-col">
      <PanelList ariaLabel={tr('Wiadomości')} onKeyDown={(e) => rowKeys(e, e.currentTarget)}>
        <Item testId="team-thread-all" className="team-row" selected={thread === null} onClick={() => setThread(null)}
          media={<Icon name="threads" size={12} />} title={tr('Wszystkie wiadomości')} meta={messages.length > 0 ? <Badge>{messages.length}</Badge> : undefined} />
        {threads.map((t) => <Item key={t.cellId} testId={`team-thread-agent-${t.cellId}`} className="team-row" selected={thread === t.cellId} onClick={() => setThread(t.cellId)}
          media={<Mark agent={ctx.markOf(t.cellId)} />}
          title={name(t.cellId)}
          description={<span className="team-row-preview" title={preview(t.last)}>{preview(t.last)}</span>}
          meta={<>{t.unread > 0 && <Badge tone="accent" role="img" aria-label={tr('Nieprzeczytane: {n}', { n: t.unread })}>{t.unread}</Badge>}<Age at={t.last.createdAt} now={now} tr={tr} language={language} /></>} />)}
        {!threads.length && <PanelEmpty className="team-empty"><p>{tr('Brak wiadomości')}</p></PanelEmpty>}
      </PanelList>
    </div>
    <div data-testid="team-box" className="team-detail-col team-thread">
      <div className="team-thread-head">
        {thread ? <><Mark agent={markOf(thread)} /><strong><Name>{name(thread)}</Name></strong>{agentOf.get(thread) && <span className="team-note">{agentOf.get(thread)!.grid.name}</span>}</> : <strong>{tr('Wszystkie wiadomości')}</strong>}
        <span className="team-grow" />
        {thread && agentOf.has(thread) && <Button size="sm" icon="external" onClick={() => focusCell(thread)}>{tr('Otwórz agenta')}</Button>}
        {read > 0 && <Button size="sm" variant="ghost" disabled={ctx.busy} onClick={() => thread ? ctx.remove('message', shown.filter((m) => m.readAt).map((m) => m.id)) : void ctx.removeAll('message', read)}>{tr('Usuń przeczytane')}</Button>}
      </div>
      <div ref={log} data-testid="team-messages" className="team-messages" role="log" aria-label={thread ? name(thread) : tr('Wszystkie wiadomości')}>
        {!shown.length && <PanelEmpty className="team-empty"><p>{tr(thread ? 'Brak wiadomości z tym agentem.' : 'Brak wiadomości')}</p></PanelEmpty>}
        {shown.map((m) => <MessageItem key={m.id} ctx={ctx} message={m} mine={!!thread && m.fromCellId === thread} />)}
      </div>
      <MessageComposer ctx={ctx} to={thread} />
    </div>
  </div>;
}

function MessageItem({ ctx, message, mine }: { ctx: Ctx; message: AgentMessage; mine: boolean }) {
  const { tr, name, agentOf, busy, paused, language } = ctx;
  return <article className={cx('team-msg', mine && 'is-out', !message.readAt && 'is-unread')}>
    <div className="team-msg-head">
      <span className="team-who"><Mark agent={ctx.markOf(message.fromCellId)} /><Name>{name(message.fromCellId)}</Name><span className="team-arrow">→</span><Name>{name(message.toCellId)}</Name></span>
      <span className="team-grow" />
      <span className="team-msg-state">{message.readAt ? tr('Przeczytane') : tr(message.delivery === 'native' ? 'Przekazano do sesji' : 'W skrzynce agenta')}</span>
      <time className="team-age" title={new Date(message.createdAt).toLocaleString(language)}>{clock(message.createdAt, language)}</time>
    </div>
    <p className="team-text">{message.text}</p>
    <div className="team-msg-actions">
      <IconButton icon="copy" size="sm" label={tr('Kopiuj prompt')} onClick={() => ctx.copy(`[Unimux message ${message.id}]\n${message.text}\nUse read_inbox with acknowledge:true to mark it read.`)} />
      {agentOf.has(message.toCellId) && <IconButton icon="external" size="sm" label={tr('Otwórz agenta')} onClick={() => focusCell(message.toCellId)} />}
      {message.delivery === 'pending' && !message.readAt && <Button size="sm" variant="ghost" disabled={busy || paused} onClick={() => void ctx.run('deliver_message', { messageId: message.id })}>{tr('Ponów dostarczenie')}</Button>}
      {!message.readAt && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void ctx.run('acknowledge_message', { messageId: message.id })}>{tr('Oznacz jako przeczytane')}</Button>}
      {message.readAt && <Button size="sm" variant="ghost" disabled={busy} onClick={() => ctx.remove('message', [message.id])}>{tr('Usuń')}</Button>}
    </div>
  </article>;
}

/** Writes to the thread's agent, or (all messages) to the chosen one; Ctrl+Enter sends. */
function MessageComposer({ ctx, to }: { ctx: Ctx; to: string | null }) {
  const { tr, busy, paused } = ctx;
  const recipients = ctx.agents.filter((a) => a.cell.role);
  const [pick, setPick] = useState('');
  const [text, setText] = useState('');
  const target = to && recipients.some((a) => a.cell.id === to) ? to : recipients.some((a) => a.cell.id === pick) ? pick : recipients[0]?.cell.id ?? '';
  const send = () => {
    if (!target || !text.trim() || busy || paused) return;
    void ctx.run('send_message', { toCellId: target, text: text.trim() }).then((ok) => { if (ok) setText(''); });
  };
  if (!recipients.length) return null;
  const canWrite = !to || recipients.some((a) => a.cell.id === to);
  if (!canWrite) return <p className="team-note team-compose-note">{tr('Ten agent nie ma włączonego MCP, więc nie odbiera wiadomości.')}</p>;
  return <form data-testid="team-reply" className="team-reply" onSubmit={(e) => { e.preventDefault(); send(); }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }}>
    {!to && <Select className="team-compose-agent" aria-label={tr('Odbiorca')} value={target} disabled={busy} onChange={(e) => setPick(e.target.value)}>
      {recipients.map((a) => <option key={a.cell.id} value={a.cell.id}>{a.name} · {a.grid.name}</option>)}
    </Select>}
    <Textarea testId="team-reply-text" className="team-reply-text" rows={1} autoGrow maxRows={5} aria-label={tr('Wiadomość')} placeholder={tr('Wiadomość do {name} (Ctrl+Enter wysyła)', { name: ctx.name(target) })} disabled={busy} maxLength={32000} value={text} onChange={setText} />
    <Button variant="primary" type="submit" disabled={!text.trim() || busy || paused}>{tr('Wyślij wiadomość')}</Button>
  </form>;
}

// ── agents and activity ──────────────────────────────────────────────────────

function AgentsView({ ctx, info, runtime, waits, tasks, projectId, exits }: { ctx: Ctx; info: ReturnType<typeof useStore.getState>['ui']['mcpInfo']; runtime: Record<string, AgentRuntimeStatus> | null; waits: ReturnType<typeof useStore.getState>['ui']['waits']; tasks: AgentTask[]; projectId: string; exits: ReadonlyMap<string, { code?: number }> }) {
  const { tr, busy, filterId } = ctx;
  const shown = filterId ? ctx.agents.filter((a) => a.cell.id === filterId) : ctx.agents;
  if (!ctx.agents.length) return <PanelEmpty className="team-empty"><p>{tr('Brak agentów')}</p><p>{tr('Koordynator może tworzyć zespoły i przydzielać zadania innym agentom.')}</p></PanelEmpty>;
  return <div data-testid="team-box" className="team-scroll">
    <p className="team-note team-hint">{tr('Koordynator może tworzyć zespoły i przydzielać zadania innym agentom.')} {tr('Po zmianie roli uruchom agenta ponownie, aby włączyć MCP.')}</p>
    <PanelList className="team-agents" ariaLabel={tr('Agenci')}>
      {shown.map(({ cell, grid, name, cli }) => {
        const status = runtime?.[cell.id] ?? 'unknown';
        const connected = info.connectedCellIds?.includes(cell.id);
        const configured = info.configuredCellIds?.includes(cell.id);
        const open = tasks.filter((t) => t.cellId === cell.id && !isClosedTask(t)).length;
        // 1.1.4: an agent its open tasks wait on shows why (an ended CLI with its code, never started); the exit code is in the tooltip.
        const stuck = agentStuck(cell.id, tasks, ctx.stuck);
        const code = exits.get(cell.id)?.code ?? (stuck?.kind === 'ended' ? stuck.code : undefined);
        const ended = stuck?.kind === 'ended' || (status === 'exited' && !!code);
        // Only an exit code is an error: one that ended on /exit has the ring of its cell.
        const hasFailed = ended && !!code;
        const never = stuck?.kind === 'never-started';
        const what = waits[cell.id]?.tool;
        const state = hasFailed ? 'failed' : ended ? 'rest' : stoppedState(status, waits[cell.id]) ?? runtimeStates[status];
        const word = wordOf(state, { what });
        const runKind = never ? 'idle' : markOf(state, 'cell') ?? (ended || status === 'exited' ? 'exited' : null);
        const runText = never ? tr('Nie wystartował') : word && tr(word.key, word.params);
        const runTitle = code ? tr('CLI zakończył działanie (kod {code})', { code }) : stuck && stuck.kind !== 'waiting' ? stuckWords(stuck, tasks.find((t) => t.cellId === cell.id && ctx.stuck.get(t.id)?.kind === stuck.kind)!, ctx.now, tr).hint : status === 'exited' ? tr('CLI zakończył działanie') : undefined;
        const mcp = connected ? 'ok' : configured ? 'warning' : 'danger';
        const mcpTitle = tr(connected ? 'MCP działa' : configured ? 'MCP skonfigurowane · oczekiwanie na agenta' : 'Wymaga restartu');
        return <Item
          key={cell.id} testId={`team-agent-${cell.id}`} data-state={ended ? 'ended' : never ? 'never-started' : undefined} className="team-agent"
          media={<ProviderIcon provider={cli} size={14} />}
          title={<>{name}{open > 0 && <Badge className="team-agent-open" title={tr('Otwarte zadania: {n}', { n: open })}>{open}</Badge>}</>}
          description={`${grid.name}${cell.worktree ? ` · ${cell.worktree.branch}` : ''}`}
          // The cost, the state and the MCP badge line up from row to row. The badge's dot says connected, waiting for the agent
          // or needing a restart (the full sentence in its tooltip); no badge without a role: the role menu says "Bez roli".
          meta={<>
            <CellCost cell={cell} compact />
            <span data-testid={`team-run-${cell.id}`} data-state={ended ? 'ended' : never ? 'never-started' : status} className={cx('team-agent-run', hasFailed && 'is-ended', !ended && never && 'is-never')} title={runTitle}>{runtime || ended || never ? <>{runKind && <StatusMark kind={runKind} label={runText ? undefined : runTitle} />}{runText && what ? <Name>{runText}</Name> : runText}</> : '…'}</span>
            <span className="team-agent-mcp">{cell.role && <Badge testId={`team-mcp-${cell.id}`} dot tone={mcp} role="img" title={mcpTitle} aria-label={mcpTitle}>MCP</Badge>}</span>
          </>}
          actions={<>
            {/* 1.1.4: the buttons only some rows have come first, so the role menus and the open icons stay in one column. */}
            {cell.role && !configured && !(ended || never) && <Button size="sm" onClick={() => void changeAgentRole(cell.id, cell.role!)}>{tr('Uruchom ponownie')}</Button>}
            {(ended || never) && open > 0 && <Button size="sm" variant="primary" disabled={busy} onClick={() => ctx.restart(cell.id)}>{tr(restartLabel(open))}</Button>}
            {cli === 'codex' && !cell.session?.confirmed && <Button size="sm" variant="ghost" onClick={() => { focusCell(cell.id); setUi({ modal: { kind: 'history', projectId } }); }}>{tr('Wybierz sesję z historii')}</Button>}
            <RoleSelect value={cell.role} disabled={busy} onChange={(role) => void changeAgentRole(cell.id, role ?? null)} />
            <IconButton icon="external" label={tr('Otwórz agenta')} onClick={() => focusCell(cell.id)} />
          </>}
        />;
      })}
    </PanelList>
  </div>;
}

function ActivityView({ ctx, projectId }: { ctx: Ctx; projectId: string }) {
  const events = useStore((s) => s.s.automation.events);
  const { tr, name, language } = ctx;
  const shown = useMemo(() => activityOf(events, projectId, ctx.filterId), [events, projectId, ctx.filterId]);
  // An agent may have many threads: here each goes by its title.
  const who = (cellId?: string) => {
    const thread = ctx.threadOf.get(cellId ?? '');
    return <><Mark agent={ctx.markOf(cellId)} /><Name>{thread ? shownTitle(thread.title) || tr('Nowy czat') : name(cellId)}</Name></>;
  };
  if (!shown.length) return <PanelEmpty className="team-empty"><p>{tr('Brak aktywności')}</p></PanelEmpty>;
  return <div data-testid="team-box" className="team-scroll"><ol className="team-events">
    {shown.map((e) => <li key={e.id} className="team-event">
      <time className="team-age">{clock(e.createdAt, language)}</time>
      <span className="team-who">{who(e.cellId)}</span>
      <span className={cx('team-event-action', actionTones[e.action])}>{actionLabels[e.action] ? tr(actionLabels[e.action]) : ''}</span>
      <span className="team-event-detail" title={e.detail}>{e.detail}</span>
    </li>)}
  </ol></div>;
}

// ── height ───────────────────────────────────────────────────────────────────

const HEIGHT_KEY = 'mc-automation-height-v1';
const MIN_PANEL = 140;
const MIN_GRID = 200;
const DEFAULT_PANEL = 310;
function readPanelHeight(): number | null {
  try {
    const value = Number(localStorage.getItem(HEIGHT_KEY));
    return Number.isFinite(value) && value >= MIN_PANEL ? Math.round(value) : null;
  } catch { return null; }
}

/**
 * The divider on top of the AI team panel: drag it (up = taller) or use ArrowUp/ArrowDown (Shift for bigger steps), Home/End.
 * The saved height is only a flex basis (teamPanel.css), so a smaller window shrinks the panel; here it is clamped so the grid
 * above keeps at least MIN_GRID pixels.
 */
function PanelSplitter({ section, height, onChange }: { section: React.RefObject<HTMLElement | null>; height: number | null; onChange: (height: number, save: boolean) => void }): ReactNode {
  const { tr } = useI18n();
  const drag = useRef<{ id: number; y: number; start: number; last: number | null; release: () => void } | null>(null);
  const [dragging, setDragging] = useState(false);
  /** What the panel really shows (a saved height may be shrunk by a short window) and the largest height the room allows. */
  const [measured, setMeasured] = useState<{ now: number; max: number }>({ now: height ?? DEFAULT_PANEL, max: height ?? DEFAULT_PANEL });
  useEffect(() => () => drag.current?.release(), []);
  const content = () => section.current?.parentElement?.querySelector<HTMLElement>(':scope > .workspace-content') ?? null;
  /** The room shared by the grid and the panel. */
  const room = () => (section.current?.offsetHeight ?? DEFAULT_PANEL) + (content()?.offsetHeight ?? MIN_GRID);
  const maxHeight = () => Math.max(MIN_PANEL, room() - MIN_GRID);
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const measure = () => setMeasured((m) => {
      const next = { now: el.offsetHeight, max: maxHeight() };
      return next.now === m.now && next.max === m.max ? m : next;
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const grid = content();
    if (grid) observer.observe(grid);
    return () => observer.disconnect();
  }, []);
  const clamp = (value: number) => Math.round(Math.max(MIN_PANEL, Math.min(maxHeight(), value)));
  /** The rendered height: a saved height may have been shrunk by a smaller window. */
  const current = () => section.current?.offsetHeight ?? height ?? DEFAULT_PANEL;
  const finish = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    if (d.last !== null) onChange(d.last, true);
    // After the final height is rendered, so each terminal is fitted once.
    setTimeout(d.release, 0);
  };
  return <div
    data-testid="automation-splitter" data-state={dragging ? 'dragging' : undefined}
    className={cx('team-splitter', dragging && 'is-dragging')}
    role="separator"
    aria-orientation="horizontal"
    aria-label={tr('Zmień wysokość panelu zespołu AI')}
    aria-valuemin={MIN_PANEL}
    aria-valuemax={measured.max}
    aria-valuenow={measured.now}
    aria-valuetext={tr('{width} pikseli', { width: measured.now })}
    tabIndex={0}
    onPointerDown={(e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current?.release();
      drag.current = { id: e.pointerId, y: e.clientY, start: current(), last: null, release: terminals.holdFits() };
      setDragging(true);
    }}
    onPointerMove={(e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      d.last = clamp(d.start - (e.clientY - d.y));
      onChange(d.last, false);
    }}
    onPointerUp={finish}
    onPointerCancel={finish}
    onLostPointerCapture={finish}
    onKeyDown={(e) => {
      const step = e.shiftKey ? 72 : 24;
      const next = e.key === 'ArrowUp' ? current() + step : e.key === 'ArrowDown' ? current() - step
        : e.key === 'Home' ? MIN_PANEL : e.key === 'End' ? Number.POSITIVE_INFINITY : null;
      if (next === null) return;
      e.preventDefault();
      e.stopPropagation();
      onChange(clamp(next), true);
    }}
  />;
}
