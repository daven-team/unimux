/** What the tab "Zadania" shows of the project on screen, and what can be done with it. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isClosedTask, type AgentMessage, type AgentRuntimeStatus, type AgentTask, type AutomationInput, type AutomationOperation } from '../../../shared/automation';
import type { ChatThread } from '../../../shared/chat';
import { isCliId } from '../../../shared/cliStatus';
import { threadIdOf } from '../../../shared/conductor';
import type { ProviderId } from '../../../shared/providers';
import { getProfile } from '../../../shared/state';
import { reassignInput, stoppedState, stuckAgents, taskStuck, threadTaskStuck, type Stuck } from '../../../shared/teamPanel';
import type { AppState as ShownState } from '../../../shared/stateMarks';
import type { AppState, Cell, Project, Tab } from '../../../shared/types';
import { initThreadIndex, useThreads } from '../agent/threadIndex';
import { useAgentNames } from '../catalog/useAgentNames';
import { programName, useAgentFileNames } from '../cellNames';
import { useI18n } from '../i18n';
import { askChoice, toast, useStore } from '../store';
import { agentStartedAt, HEALTH_BASELINE, noteStatuses, restartAgentWithTasks, useCliExits, type CliExit } from '../teamHealth';
import { useWaitClock } from '../waitClock';

export type Tr = ReturnType<typeof useI18n>['tr'];

export interface TeamAgent { cell: Cell; grid: Tab; name: string; cli: 'claude' | 'codex' }

export interface Team {
  tr: Tr;
  language: string;
  now: number;
  busy: boolean;
  paused: boolean;
  project: Project;
  /** Of this project, as all below. */
  tasks: readonly AgentTask[];
  messages: readonly AgentMessage[];
  /** The agents in the cells of its open grids. */
  agents: readonly TeamAgent[];
  agentOf: ReadonlyMap<string, TeamAgent>;
  /** Agents that can be given a task or a message. */
  recipients: readonly TeamAgent[];
  /** The chats of Agent mode, by the actor (`thread:<id>`). */
  threadOf: ReadonlyMap<string, ChatThread>;
  runtime: Readonly<Record<string, AgentRuntimeStatus>> | null;
  exits: ReadonlyMap<string, CliExit>;
  /** Why an open task does not move, by its id. */
  stuck: ReadonlyMap<string, Stuck>;
  /** Without `cellId`: the user. */
  name(cellId?: string): string;
  /** Nothing about it is left, not even its name. */
  isGone(cellId: string): boolean;
  /** Whose mark the agent has; none for the user and for one that is gone. */
  providerOf(cellId?: string): ProviderId | undefined;
  /** What the agent stopped for, by its cell. */
  stoppedFor(cellId: string): ShownState | null;
  /** It runs, but it was started before it could get tasks. */
  needsRestart(cellId: string): boolean;
  /** Closed tasks that no open one waits for. */
  removable(task: AgentTask): boolean;
  run<K extends AutomationOperation>(operation: K, args: AutomationInput<K>): Promise<boolean>;
  copy(text: string, done: 'Skopiowano. Wklej do wybranego agenta.' | 'Skopiowano wynik.'): void;
  remove(kind: 'task' | 'message', ids?: readonly string[]): Promise<boolean>;
  /** Asks first. */
  removeAll(kind: 'task' | 'message', count: number): Promise<void>;
  restart(cellId: string): void;
  /** Open tasks of an agent that is gone go to another one: new tasks with the same instructions, the old ones cancelled. */
  reassign(ids: readonly string[], cellId: string): Promise<void>;
  cancel(ids: readonly string[]): Promise<void>;
}

type Runtime = Record<string, AgentRuntimeStatus>;

/** The states of the agents. The app tells every change; the slow poll is only for what it missed. Both only while the tab is on the screen. */
function useRuntime(projectId: string | undefined, isShown: boolean): Runtime | null {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  useEffect(() => {
    if (projectId === undefined || !isShown) return;
    let isGone = false;
    // A "starting" agent counts as started now (stuck tasks).
    const take = (next: Runtime) => { if (!isGone) setRuntime((before) => { noteStatuses(before, next); return next; }); };
    const read = async () => {
      try {
        const list = await window.mc.automation('list_agents', { projectId }) as Array<{ cellId: string; status: AgentRuntimeStatus }>;
        take(Object.fromEntries(list.map((agent) => [agent.cellId, agent.status])));
      } catch { /* The project may have been removed while the request was pending. */ }
    };
    void read();
    const off = window.mc.on('automation:statuses', take);
    const timer = window.setInterval(() => void read(), 15000);
    return () => { isGone = true; off(); clearInterval(timer); };
  }, [projectId, isShown]);
  return runtime;
}

const isThread = (...actors: readonly (string | undefined)[]): boolean => actors.some((actor) => threadIdOf(actor) !== null);

/** `null` without a project. */
export function useTeam(isShown: boolean): Team | null {
  const { tr, errorText, language } = useI18n();
  // Only what the tab shows: a change of a terminal title or a layout does not render it again.
  const automation = useStore((s) => s.s.automation);
  const project = useStore((s) => s.s.projects.find((p) => p.id === s.s.activeProjectId) ?? null);
  const profiles = useStore((s) => s.s.profiles);
  const shell = useStore((s) => s.s.settings.shell);
  const info = useStore((s) => s.ui.mcpInfo);
  const waits = useStore((s) => s.ui.waits);
  const agentFiles = useAgentFileNames();
  const [busy, setBusy] = useState(false);
  const now = useWaitClock(isShown);

  const cellAgent = useCallback((cell: Cell) => {
    const { cli } = getProfile({ profiles } as AppState, cell.profileId);
    return isCliId(cli) && !cell.ssh ? { cli, name: cell.name ?? programName(cell, profiles, shell, tr) } : null;
  }, [profiles, shell, tr, agentFiles]); // eslint-disable-line react-hooks/exhaustive-deps
  const agents = useMemo(() => project?.tabs.flatMap((grid) => grid.cells.flatMap((cell): TeamAgent[] => {
    const agent = cellAgent(cell);
    return agent ? [{ cell, grid, ...agent }] : [];
  })) ?? [], [project, cellAgent]);
  const agentOf = useMemo(() => new Map(agents.map((agent) => [agent.cell.id, agent])), [agents]);
  /** Agents of closed grids (the history of the project) keep their name on their tasks. */
  const archived = useMemo(() => new Map(project?.archive.flatMap((grid) => grid.cells.flatMap((cell) => {
    const agent = cellAgent(cell);
    return agent ? [[cell.id, agent] as const] : [];
  })) ?? []), [project, cellAgent]);

  const tasks = useMemo(() => automation.tasks.filter((t) => t.projectId === project?.id), [automation.tasks, project?.id]);
  const messages = useMemo(() => automation.messages.filter((m) => m.projectId === project?.id), [automation.messages, project?.id]);

  /** The chats of Agent mode, the members of groups among them, are in no grid. They are read only when something is about one. */
  const hasThreads = useMemo(() => tasks.some((t) => isThread(t.cellId, t.fromCellId)) || messages.some((m) => isThread(m.toCellId, m.fromCellId))
    || automation.events.some((e) => e.projectId === project?.id && isThread(e.cellId)), [tasks, messages, automation.events, project?.id]);
  const [threadsRead, setThreadsRead] = useState<'no' | 'yes' | 'failed'>('no');
  useEffect(() => {
    if (!hasThreads) return;
    let isGone = false;
    initThreadIndex().then(() => { if (!isGone) setThreadsRead('yes'); }, () => { if (!isGone) setThreadsRead('failed'); });
    return () => { isGone = true; };
  }, [hasThreads]);
  const threads = useThreads({ projectId: project?.id ?? '', includeArchived: true });
  const threadOf = useMemo(() => new Map(threads.map((t) => [`thread:${t.id}`, t])), [threads]);
  const nameOf = useAgentNames(hasThreads ? threads.map((t) => t.agentRef) : []);

  const runtime = useRuntime(project?.id, isShown);
  const exits = useCliExits(useMemo(() => agents.map((agent) => agent.cell.id), [agents]));
  const stuck = useMemo(() => {
    const map = new Map<string, Stuck>();
    for (const task of tasks) {
      const thread = threadOf.get(task.cellId);
      const isOpen = agentOf.has(task.cellId);
      const exit = exits.get(task.cellId);
      const why = isThread(task.cellId) ? (threadsRead === 'yes' ? threadTaskStuck(task, thread) : null) : taskStuck(task, {
        open: isOpen, archived: !isOpen && archived.has(task.cellId), connected: !!info.connectedCellIds?.includes(task.cellId), runtime: runtime?.[task.cellId], wait: waits[task.cellId],
        cliExited: !!exit, exitCode: exit?.code, startedAt: agentStartedAt(task.cellId),
      }, now, HEALTH_BASELINE);
      // While no agent reaches unimux that is said once, not of every task.
      if (why && !(why.kind === 'never-started' && !info.running)) map.set(task.id, why);
    }
    return map;
  }, [tasks, agentOf, archived, threadOf, threadsRead, exits, info.connectedCellIds, info.running, runtime, waits, now]);

  /** Those that run and have nothing in their way first, workers before the one that leads. */
  const recipients = useMemo(() => {
    const isStuck = new Set(stuckAgents(tasks, stuck).map((agent) => agent.cellId));
    const rank = ({ cell }: TeamAgent) => (cell.role === 'worker' ? 0 : 2) + (isStuck.has(cell.id) ? 1 : 0);
    return agents.filter((agent) => agent.cell.role).sort((a, b) => rank(a) - rank(b));
  }, [agents, tasks, stuck]);

  /** Closed tasks an open task still depends on stay (the app keeps them), so they are not offered for removal. */
  const needed = useMemo(() => new Set(automation.tasks.filter((t) => !isClosedTask(t)).flatMap((t) => t.dependsOn ?? [])), [automation.tasks]);

  if (!project) return null;

  const name = (cellId?: string): string => {
    if (!cellId) return tr('Ty');
    if (isThread(cellId)) {
      const thread = threadOf.get(cellId);
      return thread ? nameOf(thread.agentRef) : threadsRead === 'no' ? '…' : tr('Agent niedostępny');
    }
    return agentOf.get(cellId)?.name ?? (archived.has(cellId) ? tr('{name} (zamknięta siatka)', { name: archived.get(cellId)!.name }) : tr('Agent niedostępny'));
  };
  const run: Team['run'] = async (operation, args) => {
    setBusy(true);
    try { await window.mc.automation(operation, args); return true; } catch (error) {
      toast(errorText(String(error).replace(/^Error: /, '')), 'error');
      return false;
    } finally { setBusy(false); }
  };
  const remove: Team['remove'] = (kind, ids) => run('remove_items', { projectId: project.id, kind, ...(ids ? { ids: [...ids] } : {}) });
  const cancel: Team['cancel'] = async (ids) => { for (const taskId of ids) if (!(await run('update_task', { taskId, status: 'cancelled' }))) return; };
  return {
    tr, language, now, busy, paused: automation.paused, project, tasks, messages, agents, agentOf, recipients, threadOf, runtime, exits, stuck, name, run, remove, cancel,
    isGone: (cellId) => (isThread(cellId) ? threadsRead !== 'no' && !threadOf.has(cellId) : !agentOf.has(cellId) && !archived.has(cellId)),
    providerOf: (cellId = '') => threadOf.get(cellId)?.provider ?? agentOf.get(cellId)?.cli ?? archived.get(cellId)?.cli,
    stoppedFor: (cellId) => stoppedState(runtime?.[cellId], waits[cellId]),
    needsRestart: (cellId) => info.running && !!agentOf.get(cellId)?.cell.role && !!info.configuredCellIds && !info.configuredCellIds.includes(cellId) && runtime?.[cellId] !== 'exited',
    removable: (task) => isClosedTask(task) && !needed.has(task.id),
    copy: (text, done) => { window.mc.clipboardWrite(text); toast(tr(done)); },
    removeAll: async (kind, count) => {
      const isTask = kind === 'task';
      const choice = await askChoice(
        isTask ? tr('Usunąć {count} zakończonych zadań?', { count }) : tr('Usunąć {count} przeczytanych wiadomości?', { count }),
        tr('Tego nie można cofnąć. Otwarte zadania i nieprzeczytane wiadomości zostają.'),
        [{ label: tr(isTask ? 'Usuń zakończone' : 'Usuń przeczytane'), value: 'yes', danger: true }],
      );
      if (choice === 'yes') await remove(kind);
    },
    restart: (cellId) => { restartAgentWithTasks(cellId); toast(tr('Uruchamiam ponownie: {name}', { name: name(cellId) })); },
    reassign: async (ids, cellId) => {
      for (const task of tasks.filter((t) => ids.includes(t.id) && !isClosedTask(t))) {
        if (!(await run('create_task', reassignInput(task, cellId)))) return;
        await run('update_task', { taskId: task.id, status: 'cancelled' });
      }
      toast(tr('Przydzielono: {name}', { name: name(cellId) }));
    },
  };
}
