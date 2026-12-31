/** The calendar of the automations: what ran on each day of a month, and what comes. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CalendarEntry, RoutineView } from '../../../../shared/routines';
import { unlistedAgent, useAllAgents } from '../../agent/agentDirectory';
import { useAgentLooks } from '../../catalog/agentLooks';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { Button, IconButton, Popover } from '../../ui';
import { Problem } from '../../ui/Problem';
import { useIsNarrow } from '../../ui/useIsNarrow';
import { useRoutineData } from '../routineActions';
import { DayList } from './DayList';
import { EntryButton } from './EntryButton';
import { DayCard, EntryCard } from './EntryCard';
import { dayTitle, keyOf, monthTitle } from './entryText';
import { addMonths, entriesByDay, firstOfMonth, firstWeekday, isSameMonth, monthDays, rangeOf, type Day } from './monthGrid';
import { MonthView } from './MonthView';
import './calendar.css';

/** Under this width the days stand one under another. */
const LIST_BELOW = 700;

/** What is open over the calendar; `key` names one entry of the day. */
interface Opened { day: Day; key: string | null; isFromDay: boolean; anchor: HTMLElement }

export function CalendarView({ routines, today, isHeld, nameOf, onNew, onEdit }: {
  routines: readonly RoutineView[];
  today: Day;
  /** All of them are paused, so none is planned. */
  isHeld: boolean;
  nameOf: (routine: RoutineView) => string;
  onNew: (day: Day) => void;
  onEdit: (routine: RoutineView) => void;
}) {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const activeId = useStore((st) => st.s.activeProjectId);
  const [chosen, setChosen] = useState(today);
  const month = firstOfMonth(chosen);
  const firstDay = useMemo(() => firstWeekday(language, navigator.languages), [language]);
  const days = useMemo(() => monthDays(month, firstDay), [month, firstDay]);
  const { from, to } = rangeOf(days);
  const { data, failed, reload } = useRoutineData(() => window.mc.routines.calendar(from, to), `${from} ${to} ${today} ${isHeld}`);
  const byId = useMemo(() => new Map(routines.map((routine) => [routine.id, routine])), [routines]);
  const byDay = useMemo(() => entriesByDay((data ?? []).filter(({ routineId }) => byId.has(routineId))), [data, byId]);
  const daysOf = useMemo(() => new Map([...byDay].flatMap(([day, all]) => all.map((one) => [one, day] as const))), [byDay]);
  const [box, isNarrow] = useIsNarrow<HTMLDivElement>(LIST_BELOW);

  const agents = useAllAgents();
  const refs = routines.flatMap(({ target }) => (target.kind === 'agent' ? [{ agentRef: target.agentRef }] : []));
  useAgentLooks(refs);
  const agentOf = ({ target }: RoutineView) => (target.kind !== 'agent' ? null
    : agents.find(({ agentRef }) => agentRef === target.agentRef) ?? unlistedAgent(target.agentRef, undefined, settings, activeId));

  // ---- the card over a day or an entry ----

  const [opened, setOpened] = useState<Opened | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const entries = opened ? byDay.get(opened.day) ?? [] : [];
  const entry = opened?.key == null ? undefined : entries.find((one) => keyOf(one) === opened.key);
  const routine = entry && byId.get(entry.routineId);
  const isOpen = opened !== null && (routine !== undefined || entries.length > 0);
  /** Closes it; the keys go on where they were. */
  const close = (isBack = true) => {
    if (isBack && card.current?.contains(document.activeElement)) opened?.anchor.focus();
    setOpened(null);
  };
  const shownKey = opened && `${opened.day} ${opened.key ?? ''}`;
  useEffect(() => {
    if (!shownKey) return;
    // The popover takes its place first.
    const frame = requestAnimationFrame(() => card.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [shownKey]);

  // What it was open over is gone with the other view.
  useEffect(() => setOpened(null), [isNarrow]);

  const openDay = (day: Day, anchor: HTMLElement) => {
    if (byDay.has(day)) setOpened({ day, key: null, isFromDay: false, anchor });
    else if (day >= today) { setOpened(null); onNew(day); }
  };
  /** `isReached`: the keys come to the button itself. */
  const draw = (isWide: boolean, isReached: boolean, day?: Day) => (one: CalendarEntry) => {
    const own = byId.get(one.routineId)!;
    const key = keyOf(one);
    const at = day ?? daysOf.get(one)!;
    return (
      <EntryButton
        key={key} entry={one} routine={own} agent={agentOf(own)} isWide={isWide} isReached={isReached} isOpen={opened?.key === key && day === undefined}
        onOpen={(el) => setOpened(day !== undefined && opened ? { ...opened, key, isFromDay: true } : { day: at, key, isFromDay: false, anchor: el })}
      />
    );
  };

  const go = (day: Day) => { setOpened(null); setChosen(day); };
  const title = monthTitle(month, language);
  const isNow = isSameMonth(month, today);
  const shared = { month, days, today, byDay };
  return (
    <div ref={box} className="calendar" data-testid="automations-calendar">
      <div className="calendar__head">
        <h2 className="ui-page__part calendar__title" aria-live="polite" data-testid="calendar-title">{title}</h2>
        <IconButton icon="chevron-left" label={tr('Poprzedni miesiąc')} testId="calendar-previous" onClick={() => go(addMonths(month, -1))} />
        <IconButton icon="chevron-right" label={tr('Następny miesiąc')} testId="calendar-next" onClick={() => go(addMonths(month, 1))} />
        {!isNow && <Button size="sm" variant="ghost" testId="calendar-today" onClick={() => go(today)}>{tr('Dzisiaj')}</Button>}
        <span className="calendar__zone" data-testid="calendar-zone">{Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
      </div>
      {data === null && failed ? <Problem action={{ label: tr('Spróbuj ponownie'), onClick: reload }}>{tr('Nie udało się wczytać tego widoku.')}</Problem>
        : isNarrow ? data && <DayList {...shared} draw={draw(true, true)} />
          : <MonthView {...shared} title={title} chosen={chosen} firstDay={firstDay} draw={draw(false, false)} onChoose={setChosen} onOpen={openDay} />}
      <Popover open={isOpen} anchor={opened?.anchor ?? null} ariaLabel={opened ? routine?.name ?? dayTitle(opened.day, language) : undefined} className="calendar-popover" testId="calendar-card" onClose={() => close()}>
        <div ref={card}>
          {opened && (entry && routine
            ? (
              <EntryCard
                entry={entry} routine={routine} agent={agentOf(routine)} who={nameOf(routine)}
                onBack={opened.isFromDay ? () => setOpened({ ...opened, key: null, isFromDay: false }) : undefined}
                onEdit={() => onEdit(routine)} onDone={() => close()}
              />
            )
            : <DayCard day={opened.day} entries={entries} draw={draw(true, true, opened.day)} onNew={opened.day >= today ? () => { close(); onNew(opened.day); } : undefined} />)}
        </div>
      </Popover>
    </div>
  );
}
