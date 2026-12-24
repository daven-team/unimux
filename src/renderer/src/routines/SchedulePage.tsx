/** The Schedule page (rail page `schedule`, a lazy chunk): the routines with their next week, their runs, and the agents that wait. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { providerDisplayName, type ProviderNameSource } from '../../../shared/providers';
import type { Routine, RoutineRun, RoutineView } from '../../../shared/routines';
import {
  describeSchedule, LOCAL_ZONE, MAX_NEXT_RUNS, RUN_STATUS_TEXT, runReason, runStatusTone, WEEK_DAYS, weekStrip, type DayColumn,
} from '../../../shared/scheduleText';
import { findCell } from '../../../shared/state';
import { useI18n } from '../i18n';
import { openSettings } from '../settings/openSettings';
import { toast, useStore } from '../store';
import { Badge, Button, Callout, EmptyState, IconButton, openMenuAt, Skeleton, Switch, useConfirm } from '../ui';
import { showCellAnywhere, useWaitClock } from '../waiting';
import {
  duplicateRoutine, removeRoutine, routineOf, runRoutine, setRoutineEnabled, setRoutinesOn, showRunThread, useRoutineData, useRoutinesOn,
} from './routineActions';
import { forgetWanted, useBroughtUp, useWantedRoutine } from './openRuns';
import { RoutineEditor } from './RoutineEditor';
import { cellWaitText, runTime } from './runText';
import { WaitsList } from './WaitsList';
import './routines.css';

const BUILTIN = 'builtin:';

const clockTime = (at: number, language: string): string => new Date(at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });

// ---- the week ----

function Day({ column, isToday, routines }: { column: DayColumn; isToday: boolean; routines: readonly RoutineView[] }) {
  const { language } = useI18n();
  const date = Date.parse(column.day);
  const text = (options: Intl.DateTimeFormatOptions) => new Date(date).toLocaleDateString(language, { ...options, timeZone: 'UTC' });
  /** The times of every routine of the day, the one that is first due first. */
  const runs = new Map<string, number[]>();
  for (const { routineId, at } of column.runs) runs.set(routineId, [...(runs.get(routineId) ?? []), at]);
  return (
    <li className="schedule-day" data-testid={`schedule-day-${column.day}`} aria-current={isToday ? 'date' : undefined}>
      <div className="schedule-day__date" title={text({ dateStyle: 'full' })}>
        <span>{text({ weekday: 'short' })}</span>
        <span className="schedule-day__number">{text({ day: 'numeric', month: 'numeric' })}</span>
      </div>
      {[...runs].map(([id, times]) => {
        const name = routines.find((routine) => routine.id === id)?.name ?? '';
        const [first, ...more] = times.map((at) => clockTime(at, language));
        return (
          <div key={id} className="schedule-day__run" title={`${name}: ${[first, ...more].join(', ')}`}>
            <span className="schedule-day__time">{first}{more.length > 0 && ` +${more.length}`}</span>
            <span className="schedule-day__name">{name}</span>
          </div>
        );
      })}
    </li>
  );
}

function Week({ routines, now }: { routines: readonly RoutineView[]; now: number }) {
  const { tr } = useI18n();
  const columns = weekStrip(routines, now, LOCAL_ZONE);
  const cut = routines.filter(({ nextRuns }) => nextRuns.length >= MAX_NEXT_RUNS).map(({ name }) => name);
  return (
    <section className="schedule-section" aria-labelledby="schedule-week-title">
      <h2 id="schedule-week-title" className="schedule-section__title">{tr('Najbliższe {count} dni', { count: WEEK_DAYS })}</h2>
      <ol className="schedule-week" data-testid="schedule-week">
        {columns.map((column, i) => <Day key={column.day} column={column} isToday={i === 0} routines={routines} />)}
      </ol>
      {cut.length > 0 && <p className="schedule-note" data-testid="schedule-week-cut">{tr('Dla częstych zadań widać tylko najbliższe uruchomienia ({count}): {names}', { count: MAX_NEXT_RUNS, names: cut.join(', ') })}</p>}
    </section>
  );
}

// ---- the runs ----

const RunBadge = ({ run, testId }: { run: RoutineRun; testId?: string }) => {
  const { tr } = useI18n();
  return <Badge dot tone={runStatusTone(run.status)} data-status={run.status} testId={testId}>{tr(RUN_STATUS_TEXT[run.status])}</Badge>;
};

/** Why a run did not go through, or what it waits for. */
function useRunNote(): (run: RoutineRun) => string | null {
  const { tr, language, errorText } = useI18n();
  const state = useStore((st) => st.s);
  return (run) => {
    const cell = run.status === 'queued' && run.cellId ? findCell(state, run.cellId)?.cell : undefined;
    if (cell) return cellWaitText(state, cell, tr);
    if (run.status === 'waitingForReset' && run.resumeAt) return tr('Wznowienie: {time}', { time: runTime(run.resumeAt, language) });
    const reason = runReason(run);
    return reason === null ? null : errorText(reason);
  };
}

function History({ routine }: { routine: RoutineView }) {
  const { tr, language } = useI18n();
  const noteOf = useRunNote();
  const state = useStore((st) => st.s);
  const { data: runs, failed } = useRoutineData(() => window.mc.routines.history(routine.id), routine.id);
  let content;
  if (runs === null) content = failed ? <p className="schedule-note">{tr('Nie udało się wczytać tego widoku.')}</p> : <Skeleton lines={2} />;
  else if (runs.length === 0) content = <p className="schedule-note">{tr('Nie ma jeszcze uruchomień')}</p>;
  else {
    content = (
      <ul className="routine-history__list">
        {[...runs].reverse().map((run) => {
          const { id, dueAt, threadId, cellId } = run;
          return (
            <li key={id} className="routine-history__run" data-testid={`routine-history-run-${id}`}>
              <span className="routine-history__time">{runTime(dueAt, language)}</span>
              <RunBadge run={run} />
              <span className="routine-history__note">{noteOf(run)}</span>
              {threadId && <Button size="sm" variant="ghost" testId={`routine-history-thread-${id}`} onClick={() => void showRunThread(threadId)}>{tr('Pokaż wątek')}</Button>}
              {cellId && findCell(state, cellId) && <Button size="sm" variant="ghost" testId={`routine-history-cell-${id}`} onClick={() => showCellAnywhere(cellId)}>{tr('Pokaż komórkę')}</Button>}
            </li>
          );
        })}
      </ul>
    );
  }
  return <section id={`routine-history-${routine.id}`} className="routine-history" data-testid={`routine-history-${routine.id}`} aria-label={tr('Historia: {name}', { name: routine.name })}>{content}</section>;
}

// ---- the routines ----

/** Whom a routine runs and where. */
function useTargetText(): (target: Routine['target']) => string {
  const { tr } = useI18n();
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const settings = useStore((st) => st.s.settings);
  return (target) => {
    const project = projects.find((p) => p.id === target.projectId)?.name ?? tr('Usunięty projekt');
    if (target.kind === 'cell') return `${profiles.find((p) => p.id === target.profileId)?.name ?? tr('Usunięty profil')} \u00b7 ${project}`;
    const { agentRef } = target;
    const agent = agentRef.startsWith(BUILTIN) ? providerDisplayName(agentRef.slice(BUILTIN.length), settings as ProviderNameSource) : agentRef.slice(agentRef.lastIndexOf(':') + 1);
    return `${agent} \u00b7 ${project}`;
  };
}

/** `isWanted`: the user came for this routine, so its history is open. */
function RoutineRow({ routine, isOn, isWanted, onEdit }: { routine: RoutineView; isOn: boolean; isWanted: boolean; onEdit: () => void }) {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  const targetText = useTargetText();
  const noteOf = useRunNote();
  const [isHistoryOpen, setHistoryOpen] = useState(false);
  const [isStarting, setStarting] = useState(false);
  const { id, name, lastRun, nextRuns } = routine;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (isWanted) setHistoryOpen(true); }, [isWanted]);
  useBroughtUp(row, isWanted, '[aria-expanded="true"]', isHistoryOpen);

  async function start(): Promise<void> {
    setStarting(true);
    await runRoutine(id);
    setStarting(false);
  }

  async function remove(): Promise<void> {
    if (await confirm({
      title: tr('Usunąć „{name}”?', { name }),
      message: tr('Historia uruchomień też zostanie usunięta. Wątki i komórki zostają.'),
      confirmLabel: tr('Usuń'),
      tone: 'danger',
    })) await removeRoutine(id);
  }

  const openMenu = (button: HTMLElement) => openMenuAt(button, [
    { id: 'edit', label: tr('Edytuj'), icon: 'edit', testId: 'routine-menu-edit', onSelect: onEdit },
    { id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'routine-menu-duplicate', onSelect: () => void duplicateRoutine(routine) },
    { separator: true },
    { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'routine-menu-remove', onSelect: () => void remove() },
  ]);

  const schedule = describeSchedule(routine.schedule, tr, language);
  const hasZone = routine.timezone !== LOCAL_ZONE && routine.schedule.kind !== 'interval' && routine.schedule.kind !== 'once';
  const lastNote = lastRun && noteOf(lastRun);
  return (
    <li ref={row} className="routine-row" data-testid={`routine-row-${id}`}>
      <div className="routine-row__main">
        <div className="routine-row__text">
          <span className="routine-row__name">{name}</span>
          <span className="routine-row__line">{targetText(routine.target)}</span>
          <span className="routine-row__line">
            <span>{schedule}{hasZone && ` (${routine.timezone})`}</span>
            {/* Without the opt-in nothing is due, whatever the schedule says. */}
            {isOn && routine.enabled && <span data-testid={`routine-next-${id}`}>{nextRuns.length > 0 ? tr('Następne: {time}', { time: runTime(nextRuns[0], language) }) : tr('Brak uruchomień w ciągu {count} dni', { count: WEEK_DAYS })}</span>}
          </span>
          {lastRun && (
            <span className="routine-row__line">
              <span>{tr('Ostatnie: {time}', { time: runTime(lastRun.dueAt, language) })}</span>
              <RunBadge run={lastRun} testId={`routine-status-${id}`} />
              {lastNote && <span>{lastNote}</span>}
            </span>
          )}
        </div>
        <div className="routine-row__actions">
          <Switch checked={routine.enabled} label={tr('Włącz {name}', { name })} testId={`routine-enable-${id}`} onChange={(enabled) => void setRoutineEnabled(routine, enabled)} />
          <Button size="sm" icon="play" loading={isStarting} testId={`routine-run-${id}`} onClick={() => void start()}>{tr('Uruchom teraz')}</Button>
          <IconButton
            icon="history"
            size="sm"
            label={tr('Historia: {name}', { name })}
            aria-expanded={isHistoryOpen}
            aria-controls={isHistoryOpen ? `routine-history-${id}` : undefined}
            testId={`routine-history-toggle-${id}`}
            onClick={() => setHistoryOpen(!isHistoryOpen)}
          />
          <IconButton icon="more-horizontal" size="sm" label={`${tr('Więcej akcji')}: ${name}`} aria-haspopup="menu" testId={`routine-menu-${id}`} onClick={(e) => openMenu(e.currentTarget)} />
        </div>
      </div>
      {isHistoryOpen && <History routine={routine} />}
    </li>
  );
}

export function SchedulePage() {
  const { tr } = useI18n();
  const isOn = useRoutinesOn();
  const hasProject = useStore((st) => st.s.projects.length > 0);
  const now = useWaitClock(true);
  // The next runs are those of seven days from now: a new day needs new ones.
  const { data: routines, failed, reload } = useRoutineData(() => window.mc.routines.list(), new Date(now).toDateString());
  const [editor, setEditor] = useState<{ routine: Routine | null; id: number } | null>(null);
  const open = (routine: Routine | null) => setEditor((last) => ({ routine, id: (last?.id ?? 0) + 1 }));
  const wanted = useWantedRoutine();
  const isGone = wanted !== null && routines !== null && !routines.some((routine) => routine.id === wanted);
  useEffect(() => {
    if (!isGone) return;
    toast(tr('Tego zadania harmonogramu już nie ma.'), 'error');
    forgetWanted();
  }, [isGone, tr]);
  const week = useMemo(() => (isOn ? routines?.filter((routine) => routine.nextRuns.length > 0) ?? [] : []), [isOn, routines]);

  return (
    <div className="schedule-page" data-testid="schedule-page">
      <header className="schedule-head">
        <h1 className="schedule-title">{tr('Harmonogram')}</h1>
        <IconButton icon="settings" label={tr('Ustawienia')} testId="schedule-settings" onClick={() => openSettings('schedule')} />
        <Button variant="primary" icon="plus" disabled={!hasProject} title={hasProject ? undefined : tr('Najpierw dodaj projekt')} testId="routine-new" onClick={() => open(null)}>{tr('Nowe zadanie harmonogramu')}</Button>
      </header>
      {!isOn && (
        <Callout tone="warning" testId="schedule-opt-in" actions={<Button variant="primary" testId="schedule-turn-on" onClick={() => setRoutinesOn(true)}>{tr('Włącz harmonogram')}</Button>}>
          {tr('Harmonogram uruchamia agentów bez Ciebie i zużywa Twoją subskrypcję.')}
        </Callout>
      )}
      {routines === null && (failed
        ? <EmptyState icon="warning" title={tr('Nie udało się wczytać tego widoku.')} actions={<Button testId="schedule-retry" onClick={reload}>{tr('Spróbuj ponownie')}</Button>} />
        : <Skeleton lines={4} />)}
      {routines?.length === 0 && (
        <EmptyState icon="schedule" title={tr('Nie ma jeszcze zadań')} description={tr('Zadanie wysyła agentowi polecenie o wybranej porze, gdy unimux jest uruchomiony.')} testId="schedule-empty" />
      )}
      {week.length > 0 && <Week routines={week} now={now} />}
      {routines !== null && routines.length > 0 && (
        <section className="schedule-section" aria-labelledby="schedule-routines-title">
          <h2 id="schedule-routines-title" className="schedule-section__title">{tr('Zadania z harmonogramu')}</h2>
          <ul className="schedule-routines">
            {routines.map((routine) => <RoutineRow key={routine.id} routine={routine} isOn={isOn} isWanted={routine.id === wanted} onEdit={() => open(routineOf(routine))} />)}
          </ul>
        </section>
      )}
      <section className="schedule-section" aria-labelledby="schedule-waits-title">
        <h2 id="schedule-waits-title" className="schedule-section__title">{tr('Agenci czekający na zdarzenie')}</h2>
        <WaitsList />
      </section>
      {editor && <RoutineEditor key={editor.id} routine={editor.routine} onClose={() => setEditor(null)} />}
    </div>
  );
}

export default SchedulePage;
