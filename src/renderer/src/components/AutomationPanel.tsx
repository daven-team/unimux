/**
 * The tab "Zadania" of the right panel: what the agents of the project were given and what they wrote to each other. One list;
 * a task, an agent, the agents and the activity open over it with a way back. The logic is in shared/teamPanel.ts.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { leadOf, messageThreads, stuckAgents, taskLists } from '../../../shared/teamPanel';
import { RightHead } from '../shell/RightHead';
import { isTabShown, keepTeam, useFrame, useRightPanel } from '../shell/rightPanelStore';
import { useI18n } from '../i18n';
import { usePagePause, usePaused } from '../pause';
import { useStore } from '../store';
import { ActivityPage } from '../team/ActivityPage';
import { AgentPage } from '../team/AgentPage';
import { AgentsPage } from '../team/AgentsPage';
import { Age, Direction, Mark, StuckAgents } from '../team/parts';
import { TaskForm } from '../team/TaskForm';
import { DoneTasks, TaskRows } from '../team/TaskList';
import { TaskPage } from '../team/TaskPage';
import { reconnect } from '../mcpReach';
import { NO_VIEWS, setViews, useTeamStore, viewsOf, type View } from '../team/teamStore';
import { useReach } from '../team/useReach';
import { useTeam, type Team } from '../team/useTeam';
import { Button } from '../ui/Button';
import { Item } from '../ui/Item';
import { ITEM_FOCUS_ATTR, PanelList } from '../ui/Panel';
import { Problem } from '../ui/Problem';
import { SectionLabel } from '../ui/SectionLabel';
import type { MenuItem } from '../ui/types';
import { PanelEmpty } from './PanelEmpty';
import './teamPanel.css';

/** No agent can get a task or a message now. */
function CutOff({ isShown }: { isShown: boolean }) {
  const { tr } = useI18n();
  const reach = useReach(isShown);
  const error = useStore((st) => st.ui.mcpInfo.error);
  const [isBusy, setBusy] = useState(false);
  if (reach === 'ok') return null;
  if (reach === 'trying') return <p className="team-note team-notice" role="status" data-testid="team-cut-off">{tr('Agenci chwilowo nie mają dostępu do unimux. Ponawiam.')}</p>;
  const again = () => { setBusy(true); void reconnect().finally(() => setBusy(false)); };
  return (
    <Problem testId="team-cut-off" className="team-problem" raw={error} action={{ label: tr('Spróbuj ponownie'), testId: 'team-reconnect', loading: isBusy, keepsFocus: true, onClick: again }}>
      {tr('Agenci nie mają dostępu do unimux.')}
    </Problem>
  );
}

function Lead({ team, onOpen }: { team: Team; onOpen(cellId: string): void }) {
  const { tr } = team;
  const lead = leadOf(team.tasks, team.agents.filter((agent) => agent.cell.role === 'coordinator').map((agent) => agent.cell.id), (id) => team.agentOf.has(id) || team.threadOf.has(id));
  if (lead === undefined) return <span className="team-grow" />;
  const text = tr('Prowadzi: {name}', { name: team.name(lead) });
  return <Button variant="ghost" size="sm" className="team-lead" testId="team-lead" title={text} onClick={() => onOpen(lead)}>{text}</Button>;
}

function Messages({ team, onOpen }: { team: Team; onOpen(cellId: string): void }) {
  const { tr } = team;
  const threads = useMemo(() => messageThreads(team.messages), [team.messages]);
  if (threads.length === 0) return null;
  return (
    <section>
      <SectionLabel as="h3">{tr('Wiadomości')}</SectionLabel>
      <PanelList ariaLabel={tr('Wiadomości')} className="team-rows">
        {threads.map(({ cellId, last }) => (
          <Item key={cellId} testId={`team-thread-${cellId}`} className="team-row" onClick={() => onOpen(cellId)} media={<Mark team={team} cellId={last.fromCellId} size={16} />}
            title={<Direction team={team} from={last.fromCellId} to={last.toCellId} />} description={<span title={last.text}>{last.text}</span>} meta={<Age team={team} at={last.createdAt} />} />
        ))}
      </PanelList>
    </section>
  );
}

function TeamList({ team, isShown, onOpen }: { team: Team; isShown: boolean; onOpen(view: View): void }) {
  const { tr, busy, tasks, messages } = team;
  const [said, setSaid] = useState('');
  const pause = usePagePause<HTMLDivElement>({
    place: 'team',
    isPaused: usePaused(),
    say: setSaid,
    className: 'team-notice',
    more: () => useRightPanel.getState().head?.querySelector<HTMLElement>('[data-testid="right-panel-more"]'),
  });
  const { open, done } = useMemo(() => taskLists(tasks), [tasks]);
  const down = useMemo(() => stuckAgents(tasks, team.stuck), [tasks, team.stuck]);
  const finished = tasks.filter(team.removable).length;
  const read = messages.filter((message) => message.readAt).length;
  const isEmpty = tasks.length === 0 && messages.length === 0;
  const canGive = team.recipients.length > 0;
  const openTask = (id: string) => onOpen({ page: 'task', id });
  const openAgent = (id: string) => onOpen({ page: 'agent', id });
  const give = <Button size="sm" icon="plus" testId="team-new-task" onClick={() => onOpen({ page: 'new' })}>{tr('Nowe zadanie')}</Button>;
  const more: MenuItem[] = [
    { id: 'agents', label: tr('Agenci'), testId: 'team-open-agents', onSelect: () => onOpen({ page: 'agents' }) },
    { id: 'activity', label: tr('Aktywność'), testId: 'team-open-activity', onSelect: () => onOpen({ page: 'activity' }) },
    { separator: true },
    ...(pause.item ? [{ ...pause.item, icon: undefined, disabled: busy }] : []),
    ...(finished > 0 || read > 0 ? [{ separator: true as const }] : []),
    ...(finished > 0 ? [{ id: 'remove-done', label: tr('Usuń zakończone'), testId: 'team-remove-done', danger: true, onSelect: () => void team.removeAll('task', finished) }] : []),
    ...(read > 0 ? [{ id: 'remove-read', label: tr('Usuń przeczytane'), testId: 'team-remove-read', danger: true, onSelect: () => void team.removeAll('message', read) }] : []),
  ];
  return (
    <div ref={pause.frame} className="team-scroll" data-testid="team-list">
      <div role="status" className="sr-only" data-testid="team-status">{said}</div>
      <RightHead more={more} />
      {pause.line}
      <CutOff isShown={isShown} />
      <StuckAgents team={team} agents={down} />
      {isEmpty ? <PanelEmpty className="team-empty" data-testid="team-empty" actions={canGive ? give : undefined}><p>{tr('Napisz agentowi, żeby podzielił pracę. Zadania pokażą się tutaj.')}</p></PanelEmpty> : <>
        <div className="team-top"><Lead team={team} onOpen={openAgent} />{canGive && give}</div>
        {open.length > 0 && <TaskRows team={team} label={tr('Zadania')} tasks={open} onOpen={openTask} />}
        <DoneTasks team={team} tasks={done} isOpenFirst={open.length === 0} onOpen={openTask} />
        <Messages team={team} onOpen={openAgent} />
      </>}
    </div>
  );
}

/** The row a page was opened with. */
const rowOf = (view: View): string => (view.page === 'task' ? `team-task-${view.id}` : view.page === 'agent' ? `team-thread-${view.id}` : 'team-new-task');

function TeamPages({ team, isShown }: { team: Team; isShown: boolean }) {
  const { tr, project: { id: projectId } } = team;
  const views = useTeamStore((st) => st.views[projectId] ?? NO_VIEWS);
  const box = useRef<HTMLDivElement>(null);
  /** The user went to another page here; `left`: back from this one. */
  const moved = useRef<{ left: View | null } | null>(null);
  const view = views.at(-1);
  const task = view?.page === 'task' ? team.tasks.find((t) => t.id === view.id) : undefined;
  const goTo = (next: readonly View[], left: View | null) => {
    // An answer that comes late does not take away what was opened meanwhile.
    if (viewsOf(projectId) !== views) return;
    moved.current = { left };
    setViews(projectId, next);
  };
  const open = (next: View) => goTo([...views, next], null);
  const openTask = (id: string) => open({ page: 'task', id });
  const back = () => goTo(views.slice(0, -1), view ?? null);
  // A task that was removed, here or by the app, has no page.
  const isGone = view?.page === 'task' && !task;
  useEffect(() => { if (isGone) setViews(projectId, viewsOf(projectId).slice(0, -1)); }, [isGone, projectId]);
  // What was pressed is gone with its page. Only then the focus moves: a page that is shown again, or changes, leaves it where the user writes.
  useLayoutEffect(() => {
    const from = moved.current;
    moved.current = null;
    if (!from) return;
    if (view) {
      const find = (what: string) => box.current?.querySelector<HTMLElement>(what);
      (find('[data-first-field]') ?? find('[data-testid="team-back"]'))?.focus({ preventScroll: true });
      return;
    }
    const row = from.left && box.current?.querySelector<HTMLElement>(`[data-testid="${rowOf(from.left)}"]`);
    const place = row?.matches(`button, [${ITEM_FOCUS_ATTR}]`) ? row : row?.querySelector<HTMLElement>(`[${ITEM_FOCUS_ATTR}]`);
    (place ?? box.current?.querySelector<HTMLElement>(`button, [${ITEM_FOCUS_ATTR}]`))?.focus();
  }, [view]);
  return (
    <div ref={box} data-testid="team-panel" className="team-panel" role="group" aria-label={tr('Zadania')}>
      {view === undefined || isGone ? <TeamList team={team} isShown={isShown} onOpen={open} />
        : view.page === 'task' ? <TaskPage key={view.id} team={team} task={task!} onBack={back} onOpen={openTask} />
        : view.page === 'agent' ? <AgentPage key={view.id} team={team} cellId={view.id} onBack={back} onOpenTask={openTask} />
        : view.page === 'agents' ? <AgentsPage team={team} onBack={back} onOpen={(id) => open({ page: 'agent', id })} />
        : view.page === 'activity' ? <ActivityPage team={team} onBack={back} />
        : <TaskForm team={team} onBack={back} />}
    </div>
  );
}

export function AutomationPanel() {
  const isShown = useFrame((frame) => isTabShown(frame, 'team'));
  const team = useTeam(isShown);
  const id = team?.project.id;
  const hasWork = team !== null && (team.tasks.length > 0 || team.messages.length > 0);
  useEffect(() => { if (id !== undefined && hasWork) keepTeam(id); }, [id, hasWork]);
  return team && <TeamPages key={id} team={team} isShown={isShown} />;
}
