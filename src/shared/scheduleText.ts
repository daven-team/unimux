// How the page of the automations tells about routines: their schedules and the reasons of their runs in words, and the wall
// clock of a time zone. When a routine is due is computed by the Rust crate `unimux-routines` only.
import type { MessageKey, MessageParams } from './i18n';
import type { RoutineRun, Schedule } from './routines';

type Tr = (key: MessageKey, params?: MessageParams) => string;

const DAY_MS = 86_400_000;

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

/** An interval in the largest unit that fits it evenly; a single day stays in hours. */
function intervalText(minutes: number, tr: Tr, language: string): string {
  const [count, unit] = minutes % 1440 === 0 && minutes > 1440 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, null];
  if (unit === null) return tr('Co {minutes} min', { minutes });
  if (count === 1) return tr('Co godzinę');
  return tr('Co {time}', { time: new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' }).format(count) });
}

export function describeSchedule(schedule: Schedule, tr: Tr, language: string): string {
  switch (schedule.kind) {
    case 'hourly': return schedule.minute === 0 ? tr('Co godzinę') : tr('Co godzinę, {minute} min po pełnej', { minute: schedule.minute });
    case 'daily': return tr('Codziennie o {time}', { time: schedule.time });
    case 'weekdays': return tr('W dni robocze o {time}', { time: schedule.time });
    case 'weekly': return tr('Co tydzień: {day}, {time}', { day: weekdayName(schedule.day, language), time: schedule.time });
    case 'monthly': return tr('Co miesiąc: dzień {day}, {time}', { day: schedule.day, time: schedule.time });
    case 'interval': return intervalText(schedule.minutes, tr, language);
    case 'once': return tr('Raz: {time}', { time: dateTimeText(schedule.at, language) });
    case 'cron': return tr('Cron: {expr}', { expr: schedule.expr });
    case 'webhook': return tr('Po wywołaniu webhooka');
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

// ---- the runs ----

/** The codes of the routine engine (`timer.rs`); any other reason is a message key or what the system said. */
const REASONS: Readonly<Record<string, MessageKey>> = {
  missed: 'unimux wtedy nie działał albo komputer spał.',
  paused: 'Automatyzacje były wstrzymane.',
  overlap: 'Poprzednie uruchomienie jeszcze trwało.',
  dailyCap: 'Osiągnięto limit uruchomień na dzień.',
  noWake: 'Skrypt sprawdzający uznał, że agent nie jest potrzebny.',
  limit: 'Limit użycia jest wyczerpany.',
  disabled: 'Wstrzymano tę automatyzację albo wszystkie.',
  checkScript: 'Skrypt sprawdzający nie zadziałał albo nie ma Twojej zgody.',
  interrupted: 'unimux zamknięto w trakcie.',
  silent: 'Agent skończył bez słowa.',
  stopped: 'Zatrzymano je w trakcie.',
  'Agent mode is off.': 'Tryb Agent jest wyłączony.',
};

/** Why a run did not end well, for `errorText`; `null` when there is nothing to tell. */
export function runReason({ status, reason }: Pick<RoutineRun, 'status' | 'reason'>): string | null {
  if (reason) return Object.hasOwn(REASONS, reason) ? REASONS[reason] : reason;
  return status === 'failed' ? 'Agent nie dokończył pracy.' satisfies MessageKey : null;
}
