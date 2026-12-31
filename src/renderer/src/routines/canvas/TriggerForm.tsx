/** What starts a flow, with its settings: in the first node of the canvas and over the list. */
import type { MessageKey } from '../../../../shared/i18n';
import type { RoutineView, Schedule } from '../../../../shared/routines';
import { weekdayName } from '../../../../shared/scheduleText';
import { useI18n } from '../../i18n';
import { Button, Checkbox, Field, Input, NumberField, Select, Switch, useConfirm } from '../../ui';
import { FormMore } from '../../ui/DetailForm';
import { WAKES } from '../automations';
import { routineOf, saveRoutine, setRoutinesOn, told, useRoutinesOn, removeRoutine } from '../routineActions';
import { foundVariables, type FormError, type TriggerKind } from '../workflowForm';
import { clockOf, clockRoutine, HAS_CLOCK } from './clock';
import type { Flow } from './useFlow';

/** `clock` is no trigger of the flow: a routine with the flow as its target starts it. */
type Choice = TriggerKind | 'clock';

const CHOICES: readonly { value: Choice; label: MessageKey }[] = [
  { value: 'manual', label: 'Ręcznie' },
  ...(HAS_CLOCK ? [{ value: 'clock', label: 'O porze' } as const] : []),
  { value: 'routine', label: 'Po innej automatyzacji' },
  { value: 'wait', label: 'Po zdarzeniu' },
];
const TIMES: readonly { value: Schedule['kind']; label: MessageKey }[] = [
  { value: 'daily', label: 'Codziennie' }, { value: 'weekdays', label: 'Dni robocze' }, { value: 'weekly', label: 'Co tydzień' }, { value: 'hourly', label: 'Co godzinę' },
];
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** The schedule of another kind, with the hour that was chosen. */
function scheduleAs(kind: Schedule['kind'], old: Schedule): Schedule {
  const time = 'time' in old ? old.time : '09:00';
  if (kind === 'hourly') return { kind, minute: 0 };
  if (kind === 'weekly') return { kind, day: 1, time };
  return { kind: kind === 'weekdays' ? kind : 'daily', time };
}

function ClockFields({ clock, flow }: { clock: RoutineView; flow: Flow }) {
  const { tr, language } = useI18n();
  const { schedule } = clock;
  const save = (next: Schedule): void => void told(saveRoutine(clockRoutine(flow.base, next, routineOf(clock))));
  return (
    <div className="automation-form__row">
      <Field label={tr('Kiedy')}>
        <Select value={schedule.kind} testId="workflow-clock-kind" onChange={(e) => save(scheduleAs(e.target.value as Schedule['kind'], schedule))}>
          {/* Set elsewhere: it stays until another one is chosen. */}
          {!TIMES.some(({ value }) => value === schedule.kind) && <option value={schedule.kind}>{tr('Własna pora')}</option>}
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
      {schedule.kind === 'hourly' && (
        <Field label={tr('Minuta')}>
          <NumberField value={schedule.minute} min={0} max={59} testId="workflow-clock-minute" onChange={(minute) => save({ ...schedule, minute })} />
        </Field>
      )}
      {(schedule.kind === 'daily' || schedule.kind === 'weekdays' || schedule.kind === 'weekly') && (
        <Field label={tr('Godzina')}>
          <Input type="time" value={schedule.time} testId="workflow-clock-time" onChange={(time) => { if (time) save({ ...schedule, time }); }} />
        </Field>
      )}
    </div>
  );
}

/** Whether a flow that starts by itself does: that the user agreed to it, and that its own clock is on. */
export function useTriggerState(flow: Flow, routines: readonly RoutineView[]): { startsItself: boolean; isOn: boolean; clock: RoutineView | undefined; turn: (on: boolean) => Promise<void> } {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const isAgreed = useRoutinesOn();
  const clock = HAS_CLOCK ? clockOf(routines, flow.base.id) : undefined;
  const startsItself = flow.doc.trigger !== 'manual' || clock !== undefined;
  return {
    startsItself,
    clock,
    isOn: isAgreed && (clock === undefined || clock.enabled),
    turn: async (on) => {
      if (on && !isAgreed && !await confirm({ title: tr('Włączyć tę automatyzację?'), message: tr(WAKES), confirmLabel: tr('Włącz') })) return;
      if (clock && clock.enabled !== on && !await told(saveRoutine({ ...routineOf(clock), enabled: on }))) return;
      if (on) setRoutinesOn(true);
    },
  };
}

export function TriggerForm({ flow, routines, errorOf }: { flow: Flow; routines: readonly RoutineView[]; errorOf: (field: FormError['field']) => string | undefined }) {
  const { tr } = useI18n();
  const { doc, edit } = flow;
  const found = foundVariables(doc.steps);
  const { startsItself, isOn, clock, turn } = useTriggerState(flow, routines);
  const choice: Choice = clock ? 'clock' : doc.trigger;

  async function choose(next: Choice): Promise<void> {
    if (next === choice) return;
    if (clock && !await removeRoutine(clock.id)) return;
    if (next !== 'clock') { edit({ trigger: next }); return; }
    edit({ trigger: 'manual' });
    // The clock needs a flow that is there.
    const saved = await flow.ready();
    if (saved) await told(saveRoutine(clockRoutine(saved, { kind: 'daily', time: '09:00' }, undefined)));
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
      {clock && <ClockFields clock={clock} flow={flow} />}
      {startsItself && (clock
        ? <Switch checked={isOn} label={tr('Włączona')} testId="workflow-trigger-on" onChange={(on) => void turn(on)} />
        : !isOn && (
          <div className="flow-trigger__off">
            <p className="automation-quiet">{tr('Sama nie ruszy, dopóki jej nie włączysz.')}</p>
            <Button size="sm" testId="workflow-trigger-on" onClick={() => void turn(true)}>{tr('Włącz')}</Button>
          </div>
        ))}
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
