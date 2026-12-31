/** The form of a routine: what its dialog edits, and the way from a routine to it and back. */
import type { AgentEntry } from '../../../shared/catalog';
import { autoSwitchOn, type AutoSwitchSettings } from '../../../shared/autoSwitch';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { ROUTINE_LIMITS, type CellMode, type LimitPolicy, type MissedPolicy, type Routine, type RoutineTarget, type Schedule, type ScriptRef } from '../../../shared/routines';
import { clockText, LOCAL_ZONE, timeAt } from '../../../shared/scheduleText';

/** What a clock can do; a webhook is no time (`RoutineForm.byHook`). */
export type ScheduleKind = Exclude<Schedule['kind'], 'webhook'>;

/** Every kind of schedule keeps its fields, so a look at another kind loses nothing. */
export interface RoutineForm {
  enabled: boolean;
  name: string;
  target: RoutineTarget['kind'];
  projectId: string;
  /** '' until one was chosen. */
  agentRef: string;
  profileId: string;
  cellMode: CellMode;
  workflowId: string;
  /** What an agent works with instead of its own choice. */
  model: Routine['model'] | null;
  /** Every run goes on in the same thread. */
  oneThread: boolean;
  prompt: string;
  /** Its address starts it, not the clock. */
  byHook: boolean;
  kind: ScheduleKind;
  minute: number;
  time: string;
  weekday: number;
  monthDay: number;
  interval: number;
  /** "2027-01-04T09:00" on the clock of `timezone`. */
  at: string;
  cron: string;
  timezone: string;
  /** `null` until the user chooses: what suits the kind (`usualMissed`). */
  missedPolicy: MissedPolicy | null;
  limitPolicy: LimitPolicy;
  /** The program and its arguments, one in a line. */
  script: string;
  /** `null` until the user chooses: on for what runs every hour. */
  quiet: boolean | null;
  maxRunsPerDay: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

const clockIn = (at: number, timezone: string): string => {
  try {
    return clockText(at, timezone);
  } catch {
    return '';
  }
};

type When = Pick<RoutineForm, 'byHook' | 'kind'>;

/** What comes once a day or less often is worth doing late: the computer was off at 8:30 and the report is there at 9. */
const usualMissed = ({ byHook, kind }: When): MissedPolicy => (!byHook && (kind === 'daily' || kind === 'weekdays' || kind === 'weekly' || kind === 'monthly') ? 'runOnce' : 'skip');
export const missedOf = ({ missedPolicy, ...when }: When & Pick<RoutineForm, 'missedPolicy'>): MissedPolicy => missedPolicy ?? usualMissed(when);
export const quietOf = ({ quiet, byHook, kind }: When & Pick<RoutineForm, 'quiet'>): boolean => quiet ?? (!byHook && kind === 'hourly');

const NAME_WORDS = 6;
const NAME_LENGTH = 60;

/** The first words of a request, as the name of what it asks for; empty without any. */
export function nameFromPrompt(prompt: string): string {
  const line = prompt.split('\n').map((part) => part.trim()).find(Boolean) ?? '';
  const words = line.split(/\s+/).slice(0, NAME_WORDS).join(' ');
  const cut = words.length > NAME_LENGTH ? words.slice(0, words.lastIndexOf(' ', NAME_LENGTH) + 1 || NAME_LENGTH) : words;
  const name = cut.replace(/[\s.,:;!?-]+$/, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Whether something under "Więcej" works differently than usual. What a saved task does about a missed time counts only when it is unusual for both old and new ones. */
export const isMoreUnusual = (form: RoutineForm): boolean =>
  form.timezone !== LOCAL_ZONE || form.limitPolicy !== 'waitForReset' || form.maxRunsPerDay !== ROUTINE_LIMITS.runsPerDay || form.script.trim() !== ''
  || (form.target === 'cell' && form.cellMode !== 'reuse')
  || (form.target === 'agent' && (form.model !== null || (form.quiet === true && !quietOf({ ...form, quiet: null }))))
  || (form.missedPolicy === 'runOnce' && usualMissed(form) === 'skip');

const NIGHT = { from: 22, to: 7 };
const atNight = (at: number): boolean => { const hour = new Date(at).getHours(); return hour >= NIGHT.from || hour < NIGHT.to; };

/** Whether the chosen time falls into the night of this computer, when it may be off or asleep. */
export function isAtNight(form: RoutineForm, now: number): boolean {
  if (form.byHook) return false;
  if (form.kind === 'once') {
    const at = timeAt(form.at, form.timezone);
    return at !== null && atNight(at);
  }
  if (form.kind !== 'daily' && form.kind !== 'weekdays' && form.kind !== 'weekly' && form.kind !== 'monthly') return false;
  const at = timeAt(`${clockIn(now, form.timezone).slice(0, 10)}T${form.time}`, form.timezone);
  return at !== null && atNight(at);
}

const scriptText = (script: ScriptRef | undefined): string => (script?.argv ?? []).join('\n');

export function formFromRoutine(routine: Routine | null, start: { projectId: string; profileId: string; now: number }): RoutineForm {
  const target = routine?.target;
  const schedule = routine?.schedule;
  const timezone = routine?.timezone ?? LOCAL_ZONE;
  return {
    enabled: routine?.enabled ?? true,
    name: routine?.name ?? '',
    target: target?.kind ?? 'agent',
    projectId: target?.projectId ?? start.projectId,
    agentRef: target?.kind === 'agent' ? target.agentRef : '',
    profileId: target?.kind === 'cell' ? target.profileId : start.profileId,
    cellMode: target?.kind === 'cell' ? target.cellMode : 'reuse',
    workflowId: target?.kind === 'workflow' ? target.workflowId : '',
    model: routine?.model ?? null,
    // One saved before there was a choice begins a new thread every time, as it always did.
    oneThread: routine ? routine.oneThread === true : true,
    prompt: routine?.prompt ?? '',
    byHook: schedule?.kind === 'webhook',
    kind: !schedule || schedule.kind === 'webhook' ? 'daily' : schedule.kind,
    minute: schedule?.kind === 'hourly' ? schedule.minute : 0,
    time: schedule && 'time' in schedule ? schedule.time : '09:00',
    weekday: schedule?.kind === 'weekly' ? schedule.day : 1,
    monthDay: schedule?.kind === 'monthly' ? schedule.day : 1,
    interval: schedule?.kind === 'interval' ? schedule.minutes : 60,
    at: clockIn(schedule?.kind === 'once' ? schedule.at : start.now + DAY_MS, timezone),
    cron: schedule?.kind === 'cron' ? schedule.expr : '0 9 * * 1-5',
    timezone,
    missedPolicy: routine?.missedPolicy ?? null,
    limitPolicy: routine?.limitPolicy ?? 'waitForReset',
    script: scriptText(routine?.checkScript),
    quiet: routine?.quiet ?? null,
    maxRunsPerDay: routine?.maxRunsPerDay ?? ROUTINE_LIMITS.runsPerDay,
  };
}

const USUAL_HOUR = 9;

/** A single run on the day the user chose in the calendar: at nine, or at the next full hour of a day that is on already. */
export function startOn(day: string, now: number): Pick<RoutineForm, 'byHook' | 'kind' | 'at'> {
  const nine = `${day}T${String(USUAL_HOUR).padStart(2, '0')}:00`;
  const hour = new Date(now).setMinutes(60, 0, 0);
  return { byHook: false, kind: 'once', at: (timeAt(nine, LOCAL_ZONE) ?? 0) > now ? nine : clockIn(hour, LOCAL_ZONE) };
}

/** `null` when the date of a single run is none. */
function scheduleOf(form: RoutineForm, old: Schedule | undefined, now: number): Schedule | null {
  if (form.byHook) return { kind: 'webhook' };
  switch (form.kind) {
    case 'hourly': return { kind: 'hourly', minute: form.minute };
    case 'daily': case 'weekdays': return { kind: form.kind, time: form.time };
    case 'weekly': return { kind: 'weekly', day: form.weekday, time: form.time };
    case 'monthly': return { kind: 'monthly', day: form.monthDay, time: form.time };
    // The runs keep their times when only something else changes.
    case 'interval': return { kind: 'interval', minutes: form.interval, anchor: old?.kind === 'interval' ? old.anchor : now - (now % MINUTE_MS) };
    case 'once': {
      const at = timeAt(form.at, form.timezone);
      return at === null ? null : { kind: 'once', at };
    }
    case 'cron': return { kind: 'cron', expr: form.cron.trim() };
  }
}

function scriptOf(form: RoutineForm, old: Routine | null): ScriptRef | undefined {
  const known = old?.checkScript;
  const projectId = known && old.target.projectId === form.projectId ? known.projectId : form.projectId;
  // Lines cannot show every argument (a line break inside, an empty one), and a changed script needs a new consent.
  if (known && form.script === scriptText(known)) return { argv: known.argv, projectId };
  const argv = form.script.split('\n').map((line) => line.trim()).filter(Boolean);
  return argv.length > 0 ? { argv, projectId } : undefined;
}

/** What is missing and the field that wants it. */
export interface FormError { error: MessageKey; field: 'prompt' | 'who' | 'project' | 'at' }

function targetOf({ target, projectId, agentRef, profileId, cellMode, workflowId }: RoutineForm): RoutineTarget {
  if (target === 'agent') return { kind: 'agent', agentRef, projectId };
  return target === 'cell' ? { kind: 'cell', projectId, profileId, cellMode } : { kind: 'workflow', workflowId, projectId };
}

/** The routine the form describes, or what is missing. The rest is checked by the app when it saves. */
export function routineFromForm(form: RoutineForm, old: Routine | null, now: number): { routine: Routine } | FormError {
  const { projectId, agentRef, profileId, workflowId } = form;
  // The steps of a flow have their own words.
  const isFlow = form.target === 'workflow';
  const isAgent = form.target === 'agent';
  if (!isFlow && !form.prompt.trim()) return { error: 'Napisz, co ma zrobić.', field: 'prompt' };
  if (!projectId) return { error: 'Najpierw dodaj projekt', field: 'project' };
  if (!{ agent: agentRef, cell: profileId, workflow: workflowId }[form.target]) return { error: 'Wybierz, kto ma to zrobić.', field: 'who' };
  const schedule = scheduleOf(form, old?.schedule, now);
  if (!schedule) return { error: 'Podaj datę i godzinę.', field: 'at' };
  const isMoved = schedule.kind === 'once' && !(old?.schedule.kind === 'once' && old.schedule.at === schedule.at);
  if (isMoved && schedule.at <= now) return { error: 'Podaj datę i godzinę w przyszłości.', field: 'at' };
  const checkScript = scriptOf(form, old);
  return {
    routine: {
      id: old?.id ?? '',
      name: form.name.trim() || nameFromPrompt(form.prompt) || form.prompt.trim().slice(0, NAME_LENGTH),
      enabled: form.enabled,
      target: targetOf(form),
      prompt: isFlow ? '' : form.prompt,
      schedule,
      timezone: form.timezone,
      missedPolicy: missedOf(form),
      limitPolicy: form.limitPolicy,
      ...(checkScript ? { checkScript } : {}),
      // Only an agent has the tool that ends a run without an answer.
      quiet: isAgent && quietOf(form),
      maxRunsPerDay: form.maxRunsPerDay,
      createdAt: old?.createdAt ?? 0,
      updatedAt: old?.updatedAt ?? 0,
      ...(old?.cellId ? { cellId: old.cellId } : {}),
      ...(isAgent && form.model ? { model: form.model } : {}),
      // The app itself looks whether the thread still fits the agent and the project.
      ...(isAgent && form.oneThread ? { oneThread: true as const, ...(old?.threadId ? { threadId: old.threadId } : {}) } : {}),
    },
  };
}

/** The provider an agent runs on: one that names none runs on Claude. */
export const providerOf = (entry: AgentEntry): ProviderId => entry.def.unimux?.provider ?? 'claude';

/** Whether a routine may move the provider to another account: never, only once the user turns switching on, or yes. */
export function accountSwitching(provider: ProviderId | null, settings: AutoSwitchSettings): 'never' | 'off' | 'on' {
  // Only the accounts of these two are known to unimux.
  if (provider !== 'claude' && provider !== 'codex') return 'never';
  if (PROVIDER_REGISTRY.find((p) => p.id === provider)?.autoSwitch !== 'allowed') return 'never';
  return autoSwitchOn(settings, provider) ? 'on' : 'off';
}

/** Every time zone the app knows; the one in use stays in the list also when the browser does not know it. */
export function timeZones(used: string): string[] {
  // Not every browser lists UTC.
  const known = new Set(['UTC', ...Intl.supportedValuesOf('timeZone')]);
  if (used !== LOCAL_ZONE) known.add(used);
  return [...known];
}
