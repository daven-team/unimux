/** One automation of the page: a task with a clock or a flow with steps. The row opens in place and has the last runs. */
import { useRef, useState, type ReactNode } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import type { RoutineView } from '../../../shared/routines';
import { describeSchedule, LOCAL_ZONE } from '../../../shared/scheduleText';
import { findCell } from '../../../shared/state';
import type { Workflow, WorkflowRunState } from '../../../shared/workflows';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button, Icon, Skeleton, useConfirm } from '../ui';
import { MoreButton } from '../ui/MoreButton';
import type { IconName, MenuItem } from '../ui/types';
import { showCellAnywhere } from '../waiting';
import { useBroughtUp } from './openRuns';
import { duplicateRoutine, removeRoutine, runRoutine, setRoutineEnabled, showRunThread, useRoutineData } from './routineActions';
import { RunState } from './RunState';
import { cellWaitText, comingTime, isOpenRun, routineRunLook, routineRunNote, runTime, workflowRunLook, type RunLook } from './runText';
import { Approval, askingStep, RunView } from './RunView';
import { cancelRun, duplicateWorkflow, removeWorkflow } from './workflowActions';

export interface RowProps {
  /** The project, where the row stands beside those of another one. */
  place: string | null;
  isOpen: boolean;
  onToggle: () => void;
  /** The user came for this one. */
  isWanted: boolean;
  onEdit: () => void;
}

interface FrameProps extends Pick<RowProps, 'isOpen' | 'onToggle' | 'isWanted'> {
  kind: 'routine' | 'workflow';
  id: string;
  icon: IconName;
  name: string;
  /** When or how it starts, who works and where. */
  line: readonly (string | null | false | undefined)[];
  /** Why the last run did not work; under the line. */
  note?: string | null;
  /** What has the keyboard when the user came for this row; else its own button. */
  wantedFocus?: string;
  state: ReactNode;
  isPaused?: boolean;
  /** The menu has what the open row has too, and the rest. */
  menu: readonly MenuItem[];
  children: ReactNode;
}

function RowFrame({ kind, id, icon, name, line, note, wantedFocus = '[aria-expanded="true"]', state, isPaused = false, menu, isOpen, onToggle, isWanted, children }: FrameProps) {
  const { tr } = useI18n();
  const row = useRef<HTMLLIElement>(null);
  const bodyId = `automation-body-${id}`;
  useBroughtUp(row, isWanted, wantedFocus, isOpen);
  return (
    <li ref={row} className="automation" data-testid={kind === 'routine' ? `routine-row-${id}` : `workflow-row-${id}`} data-paused={isPaused || undefined}>
      <div className="ui-row automation__head">
        <button type="button" className="automation__main" aria-expanded={isOpen} aria-controls={isOpen ? bodyId : undefined} data-testid={kind === 'routine' ? `routine-open-${id}` : `workflow-open-${id}`} onClick={onToggle}>
          <Icon name={icon} size={16} />
          <span className="automation__text">
            <span className="automation__name">{name}</span>
            <span className="automation__line">{line.filter(Boolean).join(' \u00b7 ')}</span>
            {note && <span className="automation__line" data-testid={`automation-note-${id}`}>{note}</span>}
          </span>
          {state}
        </button>
        <MoreButton items={menu} label={`${tr('Więcej')}: ${name}`} testId={kind === 'routine' ? `routine-menu-${id}` : `workflow-menu-${id}`} />
      </div>
      {isOpen && <div id={bodyId} className="automation__body">{children}</div>}
    </li>
  );
}

/** What the last run says on the row: a time only beside something that is over. */
function LastState({ look, status, at, testId }: { look: RunLook; status: string; at: number; testId: string }) {
  if (look.state === 'rest' && !look.word) return null;
  const isOver = look.state === 'done' || look.state === 'failed' || (look.state === 'rest' && status !== 'queued');
  return <RunState look={look} status={status} at={isOver ? at : undefined} testId={testId} />;
}

/** The one button of an open row; the rest is in its "...". */
function RunButton({ kind, id, isStarting, onRun }: { kind: FrameProps['kind']; id: string; isStarting: boolean; onRun: () => void }) {
  const { tr } = useI18n();
  return <Button icon="play" className="automation__run" loading={isStarting} testId={kind === 'routine' ? `routine-run-${id}` : `workflow-run-${id}`} onClick={onRun}>{tr('Uruchom teraz')}</Button>;
}

function useStart(run: () => Promise<unknown>): { isStarting: boolean; start: () => void } {
  const [isStarting, setStarting] = useState(false);
  return { isStarting, start: () => { setStarting(true); void run().finally(() => setStarting(false)); } };
}

// ---- a task with a clock ----

function History({ routine }: { routine: RoutineView }) {
  const { tr, errorText } = useI18n();
  const state = useStore((st) => st.s);
  const { data: runs, failed } = useRoutineData(() => window.mc.routines.history(routine.id), routine.id);
  let content;
  if (runs === null) content = failed ? <p className="automation-quiet">{tr('Nie udało się wczytać tego widoku.')}</p> : <Skeleton lines={2} />;
  else if (runs.length === 0) content = <p className="automation-quiet">{tr('Nie ma jeszcze uruchomień')}</p>;
  else {
    content = (
      <ul className="automation-history">
        {[...runs].reverse().map((run) => {
          const { id, dueAt, threadId, cellId, status } = run;
          const cell = cellId ? findCell(state, cellId)?.cell : undefined;
          const why = routineRunNote(run);
          const note = (status === 'queued' && cell && cellWaitText(state, cell, tr)) || (why !== null && errorText(why));
          return (
            <li key={id} className="automation-history__run" data-testid={`routine-history-run-${id}`}>
              <RunState look={routineRunLook(run)} status={status} at={dueAt} />
              <span className="automation-history__note">{note}</span>
              {threadId && <Button size="sm" variant="ghost" testId={`routine-history-thread-${id}`} onClick={() => void showRunThread(threadId)}>{tr('Otwórz czat')}</Button>}
              {cellId && cell && <Button size="sm" variant="ghost" testId={`routine-history-cell-${id}`} onClick={() => showCellAnywhere(cellId)}>{tr('Pokaż komórkę')}</Button>}
            </li>
          );
        })}
      </ul>
    );
  }
  return <section data-testid={`routine-history-${routine.id}`} aria-label={tr('Historia: {name}', { name: routine.name })}>{content}</section>;
}

/** `MAX_FAILURES` of the routine engine (`timer.rs`). */
const FAILURES_IN_A_ROW = 5;

/** Why it does not start by itself, or did not the last time; the page says it under the name. */
function clockNote({ lastRun, failures = 0 }: RoutineView, isPaused: boolean): string | null {
  if (isPaused && failures >= FAILURES_IN_A_ROW) return 'Nie powiodło się 5 razy z rzędu, więc ta automatyzacja jest wstrzymana.' satisfies MessageKey;
  // That a check found nothing to do is no news.
  return lastRun?.status === 'skipped' && lastRun.reason !== 'noWake' && !isPaused ? routineRunNote(lastRun) : null;
}

/** `who` runs it; `onResume` lets it start by itself again. `isHeld`: all of them are paused, so there is no next time. */
export function TaskRow({ routine, who, place, now, isHeld, onEdit, onResume, ...open }: RowProps & { routine: RoutineView; who: string; now: number; isHeld: boolean; onResume: () => void }) {
  const { tr, language, errorText } = useI18n();
  const confirm = useConfirm();
  const { id, name, lastRun, enabled, timezone, schedule } = routine;
  const { isStarting, start } = useStart(() => runRoutine(id));
  const look = lastRun && routineRunLook(lastRun);
  const isBusy = look?.state === 'working' || look?.state === 'limit' || lastRun?.status === 'queued';
  /** One time that has passed starts nothing any more, so there is nothing to pause. */
  const isPast = schedule.kind === 'once' && schedule.at <= now;
  const isPaused = !enabled && !isPast;
  // A day and an hour are the next time already; an interval and an expression do not tell it.
  const next = enabled && !isHeld && (schedule.kind === 'interval' || schedule.kind === 'cron') ? routine.nextRuns.find((at) => at > now) : undefined;
  const note = clockNote(routine, isPaused);
  const hasZone = timezone !== LOCAL_ZONE && schedule.kind !== 'interval' && schedule.kind !== 'once';

  async function remove(): Promise<void> {
    if (await confirm({
      title: tr('Usunąć „{name}”?', { name }),
      message: tr('Historia uruchomień też zostanie usunięta. Czaty i komórki zostają.'),
      confirmLabel: tr('Usuń'),
      tone: 'danger',
    })) await removeRoutine(id);
  }
  const menu: MenuItem[] = [
    { id: 'run', label: tr('Uruchom teraz'), icon: 'play', testId: 'routine-menu-run', onSelect: start },
    { id: 'edit', label: tr('Edytuj'), icon: 'edit', testId: 'routine-menu-edit', onSelect: onEdit },
    { id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'routine-menu-duplicate', onSelect: () => void duplicateRoutine(routine) },
    ...(isPast ? [] : [enabled
      ? { id: 'pause', label: tr('Wstrzymaj'), icon: 'pause', testId: 'routine-menu-pause', onSelect: () => void setRoutineEnabled(routine, false) } satisfies MenuItem
      : { id: 'resume', label: tr('Wznów'), icon: 'play', testId: 'routine-menu-resume', onSelect: onResume } satisfies MenuItem]),
    { separator: true },
    { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'routine-menu-remove', onSelect: () => void remove() },
  ];
  return (
    <RowFrame
      {...open}
      kind="routine"
      id={id}
      icon="schedule"
      name={name}
      line={[
        isPast ? tr('Termin minął: {time}', { time: runTime(schedule.at, language) }) : describeSchedule(schedule, tr, language) + (hasZone ? ` (${timezone})` : ''),
        next !== undefined && tr('Następnie: {time}', { time: comingTime(next, now, language) }),
        who,
        place,
      ]}
      note={note && errorText(note)}
      isPaused={isPaused}
      state={isPaused && !isBusy ? <span className="automation-state" data-testid={`routine-paused-${id}`}>{tr('Wstrzymane')}</span>
        : look && lastRun && <LastState look={look} status={lastRun.status} at={lastRun.dueAt} testId={`routine-status-${id}`} />}
      menu={menu}
    >
      <RunButton kind="routine" id={id} isStarting={isStarting} onRun={start} />
      <History routine={routine} />
    </RowFrame>
  );
}

// ---- a flow with steps ----

/** Asks, then deletes; whether it is gone. */
export function useRemoveWorkflow(): (workflow: Pick<Workflow, 'id' | 'name'>) => Promise<boolean> {
  const { tr } = useI18n();
  const confirm = useConfirm();
  return async ({ id, name }) => await confirm({
    title: tr('Usunąć „{name}”?', { name }),
    message: tr('Starsze wersje i historia uruchomień też zostaną usunięte, a trwające uruchomienie zostanie anulowane. Czaty i komórki zostają.'),
    confirmLabel: tr('Usuń'),
    tone: 'danger',
  }) && removeWorkflow(id);
}

/**
 * `runs`: the newest first, or `null` when they could not be read. `wantedRunId`: the user came for this run. `clock` starts the
 * flow at a set time or by a webhook, `onResume` turns it on. `others`: the names of the other automations that start it.
 */
export function StepsRow({ workflow, clock, others, now, trigger, runs, place, wantedRunId, onRun, onEdit, onResume, onVersions, ...open }: RowProps & {
  workflow: Workflow; clock: RoutineView | undefined; others: readonly string[]; now: number; trigger: string; runs: readonly WorkflowRunState[] | null; wantedRunId: string | undefined; onRun: () => Promise<void>; onResume: () => void; onVersions: () => void;
}) {
  const { tr, errorText } = useI18n();
  const remove = useRemoveWorkflow();
  const { id, name, version, steps } = workflow;
  const { isStarting, start } = useStart(onRun);
  const lastRun = runs?.[0];
  const openRun = runs?.find((run) => isOpenRun(run) && !run.readOnly);
  const asking = openRun && askingStep(openRun);
  const isPast = clock?.schedule.kind === 'once' && clock.schedule.at <= now;
  const isPaused = clock?.enabled === false && !isPast;
  // A start that brought no run of the flow is known to its clock alone.
  const hasNoRun = clock?.lastRun?.status === 'failed' && clock.lastRun.workflowRunId === undefined;
  const note = clock && (clockNote(clock, isPaused) ?? (hasNoRun && !isPaused && clock.lastRun ? routineRunNote(clock.lastRun) : null));
  const isAskWanted = asking !== undefined && openRun?.runId === wantedRunId;

  const menu: MenuItem[] = [
    openRun ? { id: 'stop', label: tr('Zatrzymaj'), icon: 'stop', testId: 'workflow-menu-stop', onSelect: () => void cancelRun(openRun.runId) }
      : { id: 'run', label: tr('Uruchom teraz'), icon: 'play', testId: 'workflow-menu-run', onSelect: start },
    { id: 'edit', label: tr('Edytuj'), icon: 'edit', testId: 'workflow-menu-edit', onSelect: onEdit },
    { id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'workflow-menu-duplicate', onSelect: () => void duplicateWorkflow(workflow) },
    ...(clock && !isPast ? [isPaused
      ? { id: 'resume', label: tr('Wznów'), icon: 'play', testId: 'workflow-menu-resume', onSelect: onResume } satisfies MenuItem
      : { id: 'pause', label: tr('Wstrzymaj'), icon: 'pause', testId: 'workflow-menu-pause', onSelect: () => void setRoutineEnabled(clock, false) } satisfies MenuItem] : []),
    ...(version > 1 ? [{ id: 'versions', label: tr('Starsze wersje'), icon: 'history', testId: 'workflow-menu-versions', onSelect: onVersions } satisfies MenuItem] : []),
    { separator: true },
    { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'workflow-menu-remove', onSelect: () => void remove(workflow) },
  ];
  return (
    <RowFrame
      {...open}
      isWanted={open.isWanted || isAskWanted}
      wantedFocus={isAskWanted ? '.workflow-approval__text' : undefined}
      kind="workflow"
      id={id}
      icon="workflows"
      name={name}
      line={[trigger, others.length > 0 && tr('Uruchamia też: {names}', { names: others.join(', ') }), tr('Kroki: {count}', { count: steps.length }), place]}
      note={note && errorText(note)}
      isPaused={isPaused}
      state={isPaused && !openRun ? <span className="automation-state" data-testid={`workflow-paused-${id}`}>{tr('Wstrzymane')}</span>
        : lastRun && <LastState look={workflowRunLook(lastRun)} status={lastRun.status} at={lastRun.startedAt} testId={`workflow-status-${id}`} />}
      menu={menu}
    >
      {openRun && asking && <Approval key={asking.step.id} run={openRun} {...asking} />}
      {!openRun && <RunButton kind="workflow" id={id} isStarting={isStarting} onRun={start} />}
      {!runs?.length
        ? <p className="automation-quiet">{tr(runs ? 'Nie ma jeszcze uruchomień' : 'Nie udało się wczytać uruchomień.')}</p>
        : <ul className="automation-runs" aria-label={tr('Historia: {name}', { name })}>{runs.map((run, i) => <RunView key={run.runId} run={run} isNewest={i === 0} isWanted={run.runId === wantedRunId && !isAskWanted} />)}</ul>}
    </RowFrame>
  );
}
