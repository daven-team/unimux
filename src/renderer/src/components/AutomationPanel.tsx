/**
 * The tab "Zadania" of the right panel: what the agents of the project were given and what they wrote to each other. One list;
 * a task, an agent, the agents and the activity open over it with a way back. The logic is in shared/teamPanel.ts.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { leadOf, messageThreads, stuckAgents, taskLists } from '../../../shared/teamPanel';
import { RightHead } from '../shell/RightHead';
import { isTabShown, keepTeam, useFrame } from '../shell/rightPanelStore';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { ActivityPage } from '../team/ActivityPage';
import { AgentPage } from '../team/AgentPage';
import { AgentsPage } from '../team/AgentsPage';
import { Age, Mark, StuckAgents } from '../team/parts';
import { TaskForm } from '../team/TaskForm';
import { DoneTasks, TaskRows } from '../team/TaskList';
import { TaskPage } from '../team/TaskPage';
import { reconnect, useReach } from '../team/useReach';
import { useTeam, type Team } from '../team/useTeam';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { Item } from '../ui/Item';
import { ITEM_FOCUS_ATTR, PanelList } from '../ui/Panel';
import { Problem } from '../ui/Problem';
import type { MenuItem } from '../ui/types';
import { PanelEmpty } from './PanelEmpty';
import './teamPanel.css';

type View = { page: 'task' | 'agent'; id: string } | { page: 'agents' | 'activity' | 'new' };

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
  const lead = leadOf(team.tasks, team.agents.filter((agent) => agent.cell.role === 'coordinator').map((agent) => agent.cell.id));
  if (lead === undefined || (!team.agentOf.has(lead) && !team.threadOf.has(lead))) return <span className="team-grow" />;
  const text = tr('Prowadzi: {name}', { name: team.name(lead) });
  return <Button variant="ghost" size="sm" className="team-lead" testId="team-lead" title={text} onClick={() => onOpen(lead)}>{text}</Button>;
}

function Messages({ team, onOpen }: { team: Team; onOpen(cellId: string): void }) {
  const { tr } = team;
  const threads = useMemo(() => messageThreads(team.messages), [team.messages]);
  if (threads.length === 0) return null;
  return (
    <section>
      <h3 className="team-heading">{tr('Wiadomości')}</h3>
      <PanelList ariaLabel={tr('Wiadomości')} className="team-rows">
        {threads.map(({ cellId, unread, last }) => (
          <Item key={cellId} testId={`team-thread-${cellId}`} className="team-row" onClick={() => onOpen(cellId)} media={<Mark team={team} cellId={cellId} size={16} />} title={team.name(cellId)}
            description={<span title={last.text}>{last.text}</span>}
            meta={<>{unread > 0 && <Badge tone="accent" role="img" aria-label={tr('Nieprzeczytane: {n}', { n: unread })}>{unread}</Badge>}<Age team={team} at={last.createdAt} /></>} />
        ))}
      </PanelList>
    </section>
  );
}

function TeamList({ team, isShown, onOpen }: { team: Team; isShown: boolean; onOpen(view: View): void }) {
  const { tr, busy, paused, tasks, messages } = team;
  const { open, done } = useMemo(() => taskLists(tasks), [tasks]);
  const down = useMemo(() => stuckAgents(tasks, team.stuck), [tasks, team.stuck]);
  const finished = tasks.filter(team.removable).length;
  const read = messages.filter((message) => message.readAt).length;
  const isEmpty = tasks.length === 0 && messages.length === 0;
  const canGive = team.recipients.length > 0;
  const setPaused = (next: boolean) => void team.run('set_paused', { paused: next });
  const openTask = (id: string) => onOpen({ page: 'task', id });
  const openAgent = (id: string) => onOpen({ page: 'agent', id });
  const give = <Button size="sm" icon="plus" testId="team-new-task" onClick={() => onOpen({ page: 'new' })}>{tr('Nowe zadanie')}</Button>;
  const more: MenuItem[] = [
    { id: 'agents', label: tr('Agenci'), testId: 'team-open-agents', onSelect: () => onOpen({ page: 'agents' }) },
    { id: 'activity', label: tr('Aktywność'), testId: 'team-open-activity', onSelect: () => onOpen({ page: 'activity' }) },
    { separator: true },
    { id: 'pause', label: tr(paused ? 'Wznów zadania' : 'Wstrzymaj zadania'), testId: 'team-pause', disabled: busy, onSelect: () => setPaused(!paused) },
    ...(finished > 0 || read > 0 ? [{ separator: true as const }] : []),
    ...(finished > 0 ? [{ id: 'remove-done', label: tr('Usuń zakończone'), testId: 'team-remove-done', danger: true, onSelect: () => void team.removeAll('task', finished) }] : []),
    ...(read > 0 ? [{ id: 'remove-read', label: tr('Usuń przeczytane'), testId: 'team-remove-read', danger: true, onSelect: () => void team.removeAll('message', read) }] : []),
  ];
  return (
    <div className="team-scroll" data-testid="team-list">
      <RightHead more={more} />
      {paused && (
        <Callout tone="warning" testId="team-paused" className="team-notice" actions={<Button size="sm" testId="team-resume" disabled={busy} onClick={() => setPaused(false)}>{tr('Wznów')}</Button>}>
          {tr('Zadania są wstrzymane.')}
        </Callout>
      )}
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
  const { tr } = team;
  const [views, setViews] = useState<readonly View[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const left = useRef<View | null>(null);
  const view = views.at(-1);
  const task = view?.page === 'task' ? team.tasks.find((t) => t.id === view.id) : undefined;
  const open = (next: View) => setViews([...views, next]);
  const openTask = (id: string) => open({ page: 'task', id });
  const back = () => { left.current = view ?? null; setViews(views.slice(0, -1)); };
  // A task that was removed, here or by the app, has no page.
  const isGone = view?.page === 'task' && !task;
  useEffect(() => { if (isGone) setViews((now) => now.slice(0, -1)); }, [isGone]);
  // Back on the list the row that was opened has the focus again.
  useLayoutEffect(() => {
    const from = left.current;
    left.current = null;
    if (!from || view) return;
    const row = box.current?.querySelector<HTMLElement>(`[data-testid="${rowOf(from)}"]`);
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
