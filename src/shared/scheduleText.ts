// How the Schedule page tells about routines: their schedules and runs in words, the next week by days, and the wall clock of
// a time zone. When a routine is due is computed by the Rust crate `unimux-routines` only.
import type { MessageKey, MessageParams } from './i18n';
import type { RoutineRun, RoutineView, RunStatus, Schedule } from './routines';

type Tr = (key: MessageKey, params?: MessageParams) => string;

const DAY_MS = 86_400_000;
export const WEEK_DAYS = 7;
/** The most `nextRuns` that `routines:list` answers for one routine. */
export const MAX_NEXT_RUNS = 50;

/** The time zone that follows the computer. */
export const LOCAL_ZONE = 'local';
const zoneOf = (timeZone: string): string | undefined => (timeZone === LOCAL_ZONE ? undefined : timeZone);

/** The name of a day of the week, 0 is Sunday. */
export function weekdayName(day: number, language: string, style: 'long' | 'short' = 'long'): string {
  // 1 January 2023 was a Sunday.
  return new Intl.DateTimeFormat(language, { weekday: style, timeZone: 'UTC' }).format(Date.UTC(2023, 0, 1 + day));
}

/** A date with its time on the computer's clock. */
export const dateTimeText = (at: number, language: string): string =>
  new Date(at).toLocaleString(language, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function describeSchedule(schedule: Schedule, tr: Tr, language: string): string {
  switch (schedule.kind) {
    case 'hourly': return tr('Co godzinę o {time}', { time: `xx:${String(schedule.minute).padStart(2, '0')}` });
    case 'daily': return tr('Codziennie o {time}', { time: schedule.time });
    case 'weekdays': return tr('W dni robocze o {time}', { time: schedule.time });
    case 'weekly': return tr('Co tydzień: {day}, {time}', { day: weekdayName(schedule.day, language), time: schedule.time });
    case 'monthly': return tr('Co miesiąc: dzień {day}, {time}', { day: schedule.day, time: schedule.time });
    case 'interval': return tr('Co {minutes} min', { minutes: schedule.minutes });
    case 'once': return tr('Raz: {time}', { time: dateTimeText(schedule.at, language) });
    case 'cron': return tr('Cron: {expr}', { expr: schedule.expr });
  }
}

// ---- the wall clock of a time zone ----

/** Throws for an unknown time zone. */
function clockOf(timeZone: string): (at: number) => string {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zoneOf(timeZone), hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  return (at) => {
    const parts = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  };
}

/** What a clock in the time zone shows, as a `datetime-local` field writes it: "2027-01-04T09:00". */
export const clockText = (at: number, timeZone: string): string => clockOf(timeZone)(at);

/**
 * The time at which a clock in the time zone shows `text`; `null` when `text` is no time or the zone is unknown. A time that a
 * clock change skips is as much later as the clock jumped, a time that comes twice is the first one: as the timer does it.
 */
export function timeAt(text: string, timeZone: string): number | null {
  const shown = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text) ? Date.parse(`${text}:00Z`) : NaN;
  if (Number.isNaN(shown)) return null;
  try {
    const clock = clockOf(timeZone);
    const offsetAt = (at: number) => Date.parse(`${clock(at)}:00Z`) - at;
    const [before, after] = [shown - offsetAt(shown - DAY_MS), shown - offsetAt(shown + DAY_MS)];
    return [before, after].find((at) => clock(at) === text) ?? before;
  } catch {
    return null;
  }
}

// ---- the next week ----

export interface DayColumn {
  /** "2027-01-04". */
  day: string;
  runs: { routineId: string; at: number }[];
}

/** The next runs by days, from today on: always seven days, the earliest run of a day first. */
export function weekStrip(routines: readonly RoutineView[], now: number, timeZone: string): DayColumn[] {
  const clock = clockOf(timeZone);
  const dayAt = (at: number) => clock(at).slice(0, 10);
  const today = Date.parse(dayAt(now));
  const columns = Array.from({ length: WEEK_DAYS }, (_, i): DayColumn => ({ day: new Date(today + i * DAY_MS).toISOString().slice(0, 10), runs: [] }));
  for (const { id, nextRuns } of routines) {
    for (const at of nextRuns) {
      const runDay = dayAt(at);
      columns.find(({ day }) => day === runDay)?.runs.push({ routineId: id, at });
    }
  }
  for (const { runs } of columns) runs.sort((a, b) => a.at - b.at);
  return columns;
}

// ---- the runs ----

export const RUN_STATUS_TEXT: Record<RunStatus, MessageKey> = {
  queued: 'W kolejce',
  waitingForReset: 'Czeka na reset limitu',
  running: 'W toku',
  sent: 'Wysłano',
  completed: 'Zakończono',
  noUpdate: 'Nic nowego',
  skipped: 'Pominięto',
  failed: 'Nie powiodło się',
};

/** One of the tones of the design system. */
export function runStatusTone(status: RunStatus): 'neutral' | 'accent' | 'ok' | 'warning' | 'danger' {
  switch (status) {
    case 'waitingForReset': return 'warning';
    case 'running': return 'accent';
    case 'sent': case 'completed': return 'ok';
    case 'failed': return 'danger';
    default: return 'neutral';
  }
}

/** The codes of the routine engine (`timer.rs`); any other reason is a message key or what the system said. */
const REASONS: Readonly<Record<string, MessageKey>> = {
  missed: 'unimux wtedy nie działał albo komputer spał.',
  paused: 'Automatyzacja była wstrzymana.',
  overlap: 'Poprzednie uruchomienie jeszcze trwało.',
  dailyCap: 'Osiągnięto limit uruchomień na dzień.',
  noWake: 'Skrypt sprawdzający uznał, że agent nie jest potrzebny.',
  limit: 'Limit użycia jest wyczerpany.',
  disabled: 'Zadanie albo cały harmonogram wyłączono.',
  checkScript: 'Skrypt sprawdzający nie zadziałał albo nie ma Twojej zgody.',
  interrupted: 'unimux zamknięto w trakcie.',
  'Agent mode is off.': 'Tryb Agent jest wyłączony.',
};

/** Why a run did not end well, for `errorText`; `null` when there is nothing to tell. */
export function runReason({ status, reason }: Pick<RoutineRun, 'status' | 'reason'>): string | null {
  if (reason) return Object.hasOwn(REASONS, reason) ? REASONS[reason] : reason;
  return status === 'failed' ? 'Tura agenta nie powiodła się.' satisfies MessageKey : null;
}
