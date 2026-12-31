/** What starts a flow, with its settings: in the first node of the canvas and over the list. */
import { useEffect, useRef, useState } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import type { Routine, RoutineView, Schedule } from '../../../../shared/routines';
import { describeSchedule, weekdayName } from '../../../../shared/scheduleText';
import { errorText, useI18n } from '../../i18n';
import { toast } from '../../store';
import { Button, Checkbox, Field, Input, NumberField, Select, Switch, useConfirm } from '../../ui';
import { FormMore } from '../../ui/DetailForm';
import { WAKES } from '../automations';
import { HookAddress } from '../HookAddress';
import { pageWords } from '../pageWords';
import { routineOf, saveRoutine, saveRoutineHere, setRoutinesOn, told, useRoutinesOn, removeRoutine } from '../routineActions';
import { foundVariables, type FormError, type TriggerKind } from '../workflowForm';
import { clockOf, clockRoutine, othersOf } from './clock';
import type { Flow } from './useFlow';

/** `clock` and `hook` are no triggers of the flow: a routine with the flow as its target starts it. */
type Choice = TriggerKind | 'clock' | 'hook';

const CHOICES: readonly { value: Choice; label: MessageKey }[] = [
  { value: 'manual', label: 'Ręcznie' },
  { value: 'clock', label: 'O porze' },
  { value: 'hook', label: 'Webhook' },
  { value: 'routine', label: 'Po innej automatyzacji' },
  { value: 'wait', label: 'Po zdarzeniu' },
];
const TIMES: readonly { value: Schedule['kind']; label: MessageKey }[] = [
  { value: 'daily', label: 'Codziennie' }, { value: 'weekdays', label: 'Dni robocze' }, { value: 'weekly', label: 'Co tydzień' },
  { value: 'monthly', label: 'Co miesiąc' }, { value: 'hourly', label: 'Co godzinę' },
];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const DAILY: Schedule = { kind: 'daily', time: '09:00' };
const WEBHOOK: Schedule = { kind: 'webhook' };
/** The variable with what a request or an event brought. */
const PAYLOAD = 'payload';

/** The schedule of another kind, with the hour that was chosen. */
function scheduleAs(kind: Schedule['kind'], old: Schedule): Schedule {
  const time = 'time' in old ? old.time : '09:00';
  if (kind === 'hourly') return { kind, minute: 0 };
  if (kind === 'weekly' || kind === 'monthly') return { kind, day: 1, time };
  return { kind: kind === 'weekdays' ? kind : 'daily', time };
}

/** The schedule as the user set it last, saved at once: one save at a time, each on what the one before made. */
function useSchedule(clock: RoutineView, flow: Flow): { schedule: Schedule; save: (next: Schedule) => void } {
  const [draft, setDraft] = useState<Schedule | null>(null);
  const desk = useRef<{ saved: Routine; next: Schedule | null; isSaving: boolean }>({ saved: routineOf(clock), next: null, isSaving: false });
  const live = useRef({ clock, flow });
  live.current = { clock, flow };
  /** The words of the list count again as soon as it knows what was saved. */
  const settle = (): void => {
    const { current } = desk;
    if (current.isSaving || live.current.clock.updatedAt < current.saved.updatedAt) return;
    current.saved = routineOf(live.current.clock);
    setDraft(null);
  };
  useEffect(settle, [clock]);
  async function run(): Promise<void> {
    const { current } = desk;
    current.isSaving = true;
    while (current.next) {
      const next = current.next;
      current.next = null;
      const answer = await saveRoutineHere(clockRoutine(live.current.flow.base, next, current.saved));
      if ('error' in answer) {
        toast(errorText(pageWords(answer.error)), 'error');
        // What is there now counts, also when somebody else changed it.
        current.saved = routineOf(live.current.clock);
        if (!current.next) setDraft(null);
      } else if (answer.routine) current.saved = answer.routine;
    }
    current.isSaving = false;
    settle();
  }
  return {
    schedule: draft ?? clock.schedule,
    save: (next) => {
      setDraft(next);
      desk.current.next = next;
      if (!desk.current.isSaving) void run();
    },
  };
}

function ClockFields({ clock, flow }: { clock: RoutineView; flow: Flow }) {
  const { tr, language } = useI18n();
  const { schedule, save } = useSchedule(clock, flow);
  return (
    <div className="automation-form__row">
      <Field label={tr('Kiedy')}>
        <Select value={schedule.kind} testId="workflow-clock-kind" onChange={(e) => save(scheduleAs(e.target.value as Schedule['kind'], schedule))}>
          {/* Set elsewhere: it stays until another one is chosen. */}
          {!TIMES.some(({ value }) => value === schedule.kind) && <option value={schedule.kind}>{describeSchedule(schedule, tr, language)}</option>}
          {TIMES.map(({ value, label }) => <option key={value} value={value}>{tr(label)}</option>)}
        </Select>
      </Field>
      {schedule.kind === 'weekly' && (
        <Field label={tr('Dzień tygodnia')}>
          <Select value={String(schedule.day)} testId="workflow-clock-day" onChange={(e) => save({ ...schedule, day: Number(e.target.value) })}>
            {WEEK.map((day) => <option key={day} value={day}>{weekdayName(day, language)}</option>)}
          </Select>
        </Field>
      )}
      {schedule.kind === 'monthly' && (
        <Field label={tr('Dzień miesiąca')} hint={schedule.day > 28 ? tr('W krótszym miesiącu: jego ostatni dzień.') : undefined}>
          <NumberField value={schedule.day} min={1} max={31} testId="workflow-clock-month-day" onChange={(day) => save({ ...schedule, day })} />
        </Field>
      )}
      {schedule.kind === 'hourly' && (
        <Field label={tr('Minuta')}>
          <NumberField value={schedule.minute} min={0} max={59} testId="workflow-clock-minute" onChange={(minute) => save({ ...schedule, minute })} />
        </Field>
      )}
      {(schedule.kind === 'daily' || schedule.kind === 'weekdays' || schedule.kind === 'weekly' || schedule.kind === 'monthly') && (
        <Field label={tr('Godzina')}>
          <Input type="time" value={schedule.time} testId="workflow-clock-time" onChange={(time) => { if (time) save({ ...schedule, time }); }} />
        </Field>
      )}
    </div>
  );
}

/** The clock as the app has it now: right after a change the page still shows the one before, which can no longer be saved. */
async function fresh(clock: RoutineView): Promise<Routine> {
  const all = await window.mc.routines.list().catch(() => []);
  return routineOf(all.find(({ id }) => id === clock.id) ?? clock);
}

/** Whether a flow that starts by itself does: that the user agreed to it, and that its own clock is on. */
export function useTriggerState(flow: Flow, routines: readonly RoutineView[]): { startsItself: boolean; isOn: boolean; clock: RoutineView | undefined; others: readonly RoutineView[]; turn: (on: boolean) => Promise<void> } {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const isAgreed = useRoutinesOn();
  const clock = clockOf(routines, flow.base);
  const startsItself = flow.doc.trigger !== 'manual' || clock !== undefined;
  return {
    startsItself,
    clock,
    others: othersOf(routines, flow.base),
    isOn: isAgreed && (clock === undefined || clock.enabled),
    turn: async (on) => {
      if (on && !isAgreed && !await confirm({ title: tr('Włączyć tę automatyzację?'), message: tr(WAKES), confirmLabel: tr('Włącz') })) return;
      if (clock && clock.enabled !== on && !await told(saveRoutine({ ...await fresh(clock), enabled: on }))) return;
      if (on) setRoutinesOn(true);
    },
  };
}

export function TriggerForm({ flow, routines, errorOf }: { flow: Flow; routines: readonly RoutineView[]; errorOf: (field: FormError['field']) => string | undefined }) {
  const { tr } = useI18n();
  const { doc, edit } = flow;
  const found = foundVariables(doc.steps);
  const { startsItself, isOn, clock, others, turn } = useTriggerState(flow, routines);
  const isHook = clock?.schedule.kind === 'webhook';
  const choice: Choice = clock ? (isHook ? 'hook' : 'clock') : doc.trigger;
  /** What the steps want and nobody gives when the flow starts by itself. */
  const isGiven = (choice === 'wait' || isHook || !startsItself) && others.every(({ schedule }) => schedule.kind === 'webhook');
  const missing = startsItself || others.length > 0 ? found.filter((name) => name !== PAYLOAD || !isGiven) : [];

  async function choose(next: Choice): Promise<void> {
    if (next === choice) return;
    if (next !== 'clock' && next !== 'hook') {
      if (!clock || await removeRoutine(clock.id)) edit({ trigger: next });
      return;
    }
    edit({ trigger: 'manual' });
    // The clock needs a flow that is there.
    const saved = await flow.ready();
    if (saved) await told(saveRoutine(clockRoutine(saved, next === 'hook' ? WEBHOOK : DAILY, clock && await fresh(clock))));
  }

  return (
    <>
      <div className="automation-form__row">
        <Field label={tr('Co uruchamia')}>
          <Select value={choice} testId="workflow-trigger" onChange={(e) => void choose(e.target.value as Choice)}>
            {CHOICES.map(({ value, label }) => <option key={value} value={value}>{tr(label)}</option>)}
          </Select>
        </Field>
        {doc.trigger === 'routine' && (
          <Field label={tr('Która automatyzacja')} error={errorOf('routine')}>
            <Select value={doc.routineId} testId="workflow-routine" onChange={(e) => edit({ routineId: e.target.value })}>
              {!routines.some((routine) => routine.id === doc.routineId) && <option value={doc.routineId}>{tr(doc.routineId ? 'Usunięta automatyzacja' : 'Wybierz automatyzację')}</option>}
              {routines.map((routine) => <option key={routine.id} value={routine.id}>{routine.name}</option>)}
            </Select>
          </Field>
        )}
        {doc.trigger === 'wait' && (
          <Field label={tr('Nazwa zdarzenia')} error={errorOf('wait')} hint={tr('Ta, którą agent podaje, gdy zaczyna czekać na zdarzenie. Treść zdarzenia jest w zmiennej {example}.', { example: '{{payload}}' })}>
            <Input value={doc.waitName} maxLength={120} testId="workflow-wait" onChange={(waitName) => edit({ waitName }, 'wait')} />
          </Field>
        )}
      </div>
      {/* Above the address of a webhook, which is long. */}
      {clock && (
        <Field label={tr('Włączona')} inline>
          <Switch checked={isOn} label={tr('Włączona')} testId="workflow-trigger-on" onChange={(on) => void turn(on)} />
        </Field>
      )}
      {clock && !isHook && <ClockFields clock={clock} flow={flow} />}
      {clock && isHook && (
        <>
          <p className="automation-quiet">{tr('Treść wywołania jest w zmiennej {example}.', { example: '{{payload}}' })}</p>
          <HookAddress routineId={clock.id} />
        </>
      )}
      {others.length > 0 && <p className="automation-quiet" data-testid="workflow-others">{tr('Uruchamia też: {names}', { names: others.map(({ name }) => name).join(', ') })}</p>}
      {missing.length > 0 && <p className="automation-quiet" data-testid="workflow-missing">{tr('Przy samodzielnym starcie nikt nie poda: {names}.', { names: missing.join(', ') })}</p>}
      {startsItself && !clock && !isOn && (
        <div className="flow-trigger__off">
          <p className="automation-quiet">{tr('Sama nie ruszy, dopóki jej nie włączysz.')}</p>
          <Button size="sm" testId="workflow-trigger-on" onClick={() => void turn(true)}>{tr('Włącz')}</Button>
        </div>
      )}
      <FormMore changed={doc.inProjectFolder || doc.inputs !== ''} testId="workflow-more">
        {doc.trigger === 'manual' && (
          <Field label={tr('Zmienne na start (opcjonalne)')} hint={found.length > 0 ? tr('Z kroków: {names}', { names: found.join(', ') }) : tr('Nazwy po przecinku. O wartości zapytamy przy uruchomieniu.')}>
            <Input className="automation-form__mono" value={doc.inputs} spellCheck={false} testId="workflow-inputs" onChange={(inputs) => edit({ inputs }, 'inputs')} />
          </Field>
        )}
        <Checkbox
          checked={doc.inProjectFolder}
          label={tr('Zawsze pracuj w folderze projektu, także gdy trwa tam inne uruchomienie')}
          testId="workflow-in-folder"
          onChange={(inProjectFolder) => edit({ inProjectFolder })}
        />
      </FormMore>
    </>
  );
}
