/** Small parts of the tab "Zadania" that its pages share: names, ages, the state of a task, the head of a page. */
import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { errorPhrase } from '../../../shared/alerts';
import { isClosedTask, type AgentTask } from '../../../shared/automation';
import type { MessageKey } from '../../../shared/i18n';
import { markOf, wordOf } from '../../../shared/stateMarks';
import { openPrerequisites, stateSince, TASK_WORDS, type Stuck, type StuckAgent } from '../../../shared/teamPanel';
import { waitAge } from '../../../shared/waiting';
import { ProviderIcon } from '../components/ProviderIcons';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { MoreButton } from '../ui/MoreButton';
import { Problem } from '../ui/Problem';
import type { MenuItem } from '../ui/types';
import type { Team, Tr } from './useTeam';

/** The mark of an agent, or of the user. */
export function Mark({ team, cellId, size = 14 }: { team: Team; cellId?: string; size?: 12 | 14 | 16 }) {
  const provider = team.providerOf(cellId);
  return <span className="team-mark">{provider ? <ProviderIcon provider={provider} size={size} /> : <Icon name={cellId ? 'agent' : 'user'} size={size} />}</span>;
}

/** The name of an agent: a long one ends with an ellipsis and is whole in its tooltip. */
export const Name = ({ children }: { children: string }) => <span className="team-name" title={children}>{children}</span>;

/** "12 min" since a time; the exact one is in the tooltip. */
export function Age({ team, at }: { team: Team; at: number }) {
  const age = waitAge(at, team.now);
  return <time className="team-age" dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString(team.language)}>{team.tr(age.key, age.params)}</time>;
}

const DAY_MS = 86_400_000;
export function clock(at: number, language: string): string {
  const time = { hour: '2-digit', minute: '2-digit' } as const;
  return Date.now() - at < DAY_MS ? new Date(at).toLocaleTimeString(language, time) : new Date(at).toLocaleString(language, { day: 'numeric', month: 'short', ...time });
}

/** How long the task has been as it is, or when it was closed. */
export const taskTime = (task: AgentTask): number => (isClosedTask(task) ? task.updatedAt : stateSince(task));

// ── the state of a task ──────────────────────────────────────────────────────

const DOWN: Record<StuckAgent['kind'], MessageKey> = { 'never-started': 'Nie odbiera zadań', ended: 'Agent zakończył działanie', closed: 'Agent zamknięty' };
/** What holds up an agent that does not run. */
export const downWord = ({ kind, code }: Pick<StuckAgent, 'kind' | 'code'>, tr: Tr): string =>
  (kind === 'ended' && code ? tr('Agent zakończył działanie (kod {code})', { code }) : tr(DOWN[kind]));

export interface Doing { word: string; mark: StatusKind | null; /** Nobody works on it until the user acts. */ isDown?: boolean; hint?: string }

function stuckDoing(stuck: Stuck, task: AgentTask, team: Team): Doing {
  const { tr } = team;
  if (stuck.kind !== 'waiting') return { word: downWord({ kind: stuck.kind, code: stuck.code }, tr), mark: 'error', isDown: true };
  if (stuck.state) return { word: tr(wordOf(stuck.state)!.key), mark: markOf(stuck.state, 'cell'), isDown: stuck.state === 'failed', hint: tr(errorPhrase(stuck.error)) };
  const state = team.stoppedFor(task.cellId);
  const word = state && wordOf(state);
  return { word: word ? tr(word.key, word.params) : tr('Czeka na Ciebie'), mark: 'ask' };
}

/** What happens with the task, in the words the app has for every agent. */
export function doingOf(task: AgentTask, team: Team): Doing {
  const stuck = team.stuck.get(task.id);
  if (stuck) return stuckDoing(stuck, task, team);
  const before = task.status === 'queued' ? openPrerequisites(task, team.tasks).length : 0;
  if (before > 0) return { word: team.tr('czeka na zadania: {n}', { n: before }), mark: null };
  const { key, mark } = TASK_WORDS[task.status];
  return { word: team.tr(key), mark };
}

export function State({ doing }: { doing: Doing }) {
  return <span className={cx('team-state', doing.isDown && 'is-down')} data-testid="team-state" title={doing.hint}>{doing.mark && <StatusMark kind={doing.mark} />}<span>{doing.word}</span></span>;
}

// ── a page ───────────────────────────────────────────────────────────────────

export interface PageProps {
  title: string;
  media?: ReactNode;
  /** Beside the name, before "...". */
  actions?: ReactNode;
  more?: readonly MenuItem[];
  testId: string;
  onBack(): void;
  children: ReactNode;
}

/** One thing over the list, with the way back: the button, or Esc. */
export function Page({ title, media, actions, more, testId, onBack, children }: PageProps) {
  const { tr } = useI18n();
  const box = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  // What was pressed is gone with its page. A field of this one may have the focus already.
  useEffect(() => { if (!box.current?.contains(document.activeElement)) back.current?.focus({ preventScroll: true }); }, [testId, title]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    onBack();
  };
  return (
    <section ref={box} className="team-page" data-testid={testId} aria-label={title} onKeyDown={onKeyDown}>
      <header className="team-page-head">
        <IconButton ref={back} icon="chevron-left" size="sm" testId="team-back" label={tr('Wróć')} onClick={onBack} />
        {media}
        <h3 className="team-page-title" title={title}>{title}</h3>
        {actions}
        <MoreButton size="sm" testId="team-page-more" items={more} />
      </header>
      {children}
    </section>
  );
}

// ── agents that do not run ───────────────────────────────────────────────────

/** The agents open tasks can go to instead. */
const reassignItems = (team: Team, ids: readonly string[], except: string): MenuItem[] => team.recipients.filter(({ cell }) => cell.id !== except)
  .map(({ cell, grid, name }) => ({ id: cell.id, label: name, shortcut: grid.name, media: <Mark team={team} cellId={cell.id} />, onSelect: () => void team.reassign(ids, cell.id) }));

/** An agent whose open tasks cannot move until the user acts: what is wrong and the one thing that helps. */
export function DownAgent({ team, agent }: { team: Team; agent: StuckAgent }) {
  const { tr } = team;
  const titles = agent.taskIds.map((id) => team.tasks.find((t) => t.id === id)?.title).filter(Boolean).join(', ');
  const targets = reassignItems(team, agent.taskIds, agent.cellId);
  const cancel = { label: tr(agent.taskIds.length === 1 ? 'Anuluj zadanie' : 'Anuluj zadania'), disabled: team.busy, onClick: () => void team.cancel(agent.taskIds) };
  const reassign = { label: tr('Przydziel ponownie'), testId: 'team-reassign', disabled: team.busy, onClick: (e: MouseEvent<HTMLButtonElement>) => openMenuAt(e.currentTarget, targets, { label: tr('Przydziel komu') }) };
  const isClosed = agent.kind === 'closed';
  return (
    <Problem testId={`team-stuck-row-${agent.cellId}`} className="team-problem"
      action={!isClosed ? { label: tr('Uruchom ponownie'), testId: 'team-stuck-restart', disabled: team.busy, onClick: () => team.restart(agent.cellId) } : targets.length > 0 ? reassign : cancel}
      second={isClosed && targets.length > 0 ? cancel : undefined}>
      {team.isGone(agent.cellId) ? <strong>{downWord(agent, tr)}</strong> : <><strong>{team.name(agent.cellId)}</strong> · {downWord(agent, tr)}</>}
      <span className="team-problem-tasks" title={titles}>{titles}</span>
    </Problem>
  );
}

export function StuckAgents({ team, agents }: { team: Team; agents: readonly StuckAgent[] }) {
  const { tr } = team;
  const restartable = agents.filter((agent) => agent.kind !== 'closed');
  if (agents.length === 0) return null;
  return (
    <div className="team-stuck" data-testid="team-stuck">
      {agents.map((agent) => <DownAgent key={agent.cellId} team={team} agent={agent} />)}
      {restartable.length > 1 && <Button size="sm" disabled={team.busy} testId="team-stuck-restart-all" onClick={() => { for (const { cellId } of restartable) team.restart(cellId); }}>{tr('Uruchom ponownie wszystkich')}</Button>}
    </div>
  );
}

/** An agent that runs but was started before it could get tasks; `isNamed` where others stand beside it. */
export function DeafAgent({ team, cellId, isNamed = false }: { team: Team; cellId: string; isNamed?: boolean }) {
  const { tr } = team;
  return (
    <Problem testId={`team-deaf-${cellId}`} className="team-problem" announce={false} action={{ label: tr('Uruchom ponownie'), testId: 'team-deaf-restart', disabled: team.busy, onClick: () => team.restart(cellId) }}>
      {isNamed ? <><strong>{team.name(cellId)}</strong> · {tr('Nie odbiera zadań')}</> : tr('Ten agent nie odbiera zadań. Uruchom go ponownie.')}
    </Problem>
  );
}
