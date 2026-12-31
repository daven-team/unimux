/** The form of one task with a clock, in the right panel beside the page: who does it, when and what; the rest waits under "Więcej". */
import { useEffect, useMemo, useState } from 'react';
import { homeOf } from '../../../shared/agentGroups';
import type { AgentEntry } from '../../../shared/catalog';
import type { ModelChoice } from '../../../shared/chat';
import type { ProviderId } from '../../../shared/providers';
import { pageKey } from '../../../shared/rightPanel';
import { ROUTINE_LIMITS, type CellMode, type LimitPolicy, type Routine } from '../../../shared/routines';
import { LOCAL_ZONE } from '../../../shared/scheduleText';
import { chatProviders, useProviderViews, whyNotReady } from '../agent/providerReady';
import { useI18n } from '../i18n';
import { ModelPicker } from '../models/ModelPicker';
import { setBehaviour } from '../settings/behaviour';
import { DetailSlot } from '../shell/DetailSlot';
import { raiseRight } from '../shell/rightPanelStore';
import { useUnsavedEdits } from '../shell/unsavedEdits';
import { getS, useStore } from '../store';
import { Button, Callout, Checkbox, Field, Input, NumberField, SegmentedControl, Select, Switch, Textarea } from '../ui';
import { DetailForm, FormMore } from '../ui/DetailForm';
import { ModelLine, useAgents, usualAgent, usualProfile, WhoSelect } from './agentChoice';
import { useWakes } from './automations';
import { HookAddress } from './HookAddress';
import { pageWords } from './pageWords';
import { runRoutine, saveRoutineHere, setRoutinesOn, useRoutineData } from './routineActions';
import {
  accountSwitching, formFromRoutine, isAtNight, isMoreUnusual, missedOf, nameFromPrompt, providerOf, quietOf, routineFromForm, startOn, timeZones, type FormError, type RoutineForm,
} from './routineForm';
import { ScheduleFields } from './ScheduleFields';
import { WakesNote } from './WakesNote';
import './automations.css';

/** The page the form stands beside. */
export const EDITOR_OWNER = pageKey('workflows');

/** What the file of the agent says; for a built-in one nothing. */
function fileChoice(agent: AgentEntry | undefined): ModelChoice {
  const { model, unimux } = agent?.def ?? {};
  const own = [agent && providerOf(agent) === 'claude' ? model : null, unimux?.model].find((name) => name && name !== 'inherit');
  return { model: own ?? null, effort: unimux?.effort ?? null };
}

/** What the agent works with: its own choice until the user makes another one. */
function ModelField({ agent, provider, value, projectId, onChange }: {
  agent: AgentEntry | undefined; provider: ProviderId; value: RoutineForm['model']; projectId: string; onChange: (model: RoutineForm['model']) => void;
}) {
  const { tr } = useI18n();
  const views = useProviderViews();
  const ready = chatProviders(views ?? []).filter((view) => whyNotReady(view) === null).map(({ id }) => id);
  return (
    <div className="automation-form__model">
      <ModelPicker
        form="field"
        provider={value?.provider ?? provider}
        choice={value ?? fileChoice(agent)}
        isNew
        projectId={projectId}
        offers={(id) => id === provider || ready.includes(id)}
        testId="routine-model-choice"
        onChange={({ model, effort }, chosen) => onChange({ provider: chosen, model, effort })}
      />
      {value ? <Button size="sm" variant="ghost" testId="routine-model-reset" onClick={() => onChange(null)}>{tr('Jak u agenta')}</Button>
        : <span className="automation-quiet">{tr('Jak u agenta')}</span>}
    </div>
  );
}

export interface EditorStart {
  routine: Routine | null;
  /** Who does a new one, until the user chooses somebody else. */
  agentRef?: string;
  /** The day a new one was asked for in the calendar ("2027-01-04"). */
  day?: string;
}

export function RoutineEditor({ routine, agentRef: maker, day, onClose }: EditorStart & { onClose: () => void }) {
  const { tr, errorText } = useI18n();
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const settings = useStore((st) => st.s.settings);
  const [openedAt] = useState(() => Date.now());
  /** What is saved, and the form as it was then. */
  const [base, setBase] = useState(() => {
    // An agent of a project works there alone.
    const projectId = (maker && homeOf(maker)) ?? getS().activeProjectId ?? projects[0]?.id ?? '';
    const form = formFromRoutine(routine, { projectId, profileId: usualProfile(), now: openedAt });
    return { routine, form: { ...form, ...(maker && { agentRef: maker }), ...(day && startOn(day, openedAt)) } };
  });
  const [form, setForm] = useState(base.form);
  // As it was saved: a choice made now is in sight anyway, and one that is put back does not fold it.
  const [isUnusual] = useState(() => isMoreUnusual(form));
  const [keepsAwake, setKeepsAwake] = useState(false);
  const wakes = useWakes({ id: base.routine?.id ?? '', startsItself: form.enabled });
  const hasProject = projects.some((p) => p.id === form.projectId);
  /** `field`: the one that shows it; without one it stands above the buttons. */
  const [error, setError] = useState<{ error: string; field?: FormError['field'] } | null>(null);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState<'save' | 'try' | null>(null);
  const agents = useAgents(form.projectId);
  const zones = useMemo(() => timeZones(base.form.timezone), [base]);
  const { data: allFlows } = useRoutineData(() => window.mc.workflows.list(), '');
  const { data: allTasks } = useRoutineData(() => window.mc.routines.list(), '');
  const errorOf = (field: FormError['field']) => (error?.field === field ? errorText(error.error) : undefined);

  useEffect(() => raiseRight(true), []);

  const change = (part: Partial<RoutineForm>) => {
    setForm((now) => ({ ...now, ...part }));
    setError(null);
    setSaid('');
  };

  const isAgent = form.target === 'agent';
  const isCell = form.target === 'cell';
  const isFlow = form.target === 'workflow';
  // One clock for one flow: another one would start it in the middle of itself.
  const taken = new Set((allTasks ?? []).flatMap(({ id, target }) => (target.kind === 'workflow' && id !== base.routine?.id ? target.workflowId : [])));
  // One that starts after something else has its start already; the one that was chosen stays.
  const flows = (allFlows ?? []).filter(({ id, projectId, trigger }) => projectId === form.projectId && !taken.has(id) && (trigger === 'manual' || id === base.form.workflowId));
  const suggested = isFlow ? flows.find(({ id }) => id === form.workflowId)?.name ?? '' : nameFromPrompt(form.prompt);

  const agentRef = form.agentRef || usualAgent(agents);
  const agent = agents?.find((a) => a.agentRef === agentRef);
  const provider = isAgent ? form.model?.provider ?? (agent && providerOf(agent)) : profiles.find((p) => p.id === form.profileId)?.cli;
  const switching = accountSwitching(provider ?? null, settings.accountSwitch);
  // Until the agents were read, a saved choice is not doubted.
  const isLimitKnown = !isAgent || agents !== null;
  const limitPolicy: LimitPolicy = form.limitPolicy === 'otherAccount' && isLimitKnown && switching === 'never' ? 'waitForReset' : form.limitPolicy;

  const limitHint = () => {
    if (!isLimitKnown) return undefined;
    if (switching === 'never') return tr('Ten dostawca nie pozwala na automatyczną zmianę konta.');
    if (limitPolicy === 'otherAccount' && switching === 'off') return tr('Automatyczne przełączanie kont jest wyłączone w ustawieniach, więc automatyzacja poczeka na reset.');
    return undefined;
  };

  const isChanged = JSON.stringify(form) !== JSON.stringify(base.form);
  const isNew = base.routine === null;
  useUnsavedEdits(isChanged);

  /** The routine as it is saved then; `null` when it could not be. */
  async function save(): Promise<Routine | null> {
    const made = routineFromForm({ ...form, name: form.name.trim() || suggested, agentRef, limitPolicy }, base.routine, Date.now());
    if ('error' in made) {
      setError(made);
      return null;
    }
    const answer = await saveRoutineHere(made.routine);
    if ('error' in answer) {
      setError({ error: pageWords(answer.error) });
      return null;
    }
    if (wakes) setRoutinesOn(true);
    // Not when the time was moved out of the night afterwards.
    if (keepsAwake && isAtNight(form, Date.now())) void setBehaviour({ keepAwake: 'always' });
    const saved = answer.routine ?? made.routine;
    setBase({ routine: saved, form });
    return saved;
  }

  async function submit(): Promise<void> {
    if (busy) return;
    setBusy('save');
    const saved = await save();
    setBusy(null);
    // The address of a new webhook is there now, and the user came for it.
    const hasNewAddress = form.byHook && (isNew || !base.form.byHook) && saved?.id;
    if (saved && !hasNewAddress) onClose();
  }

  /** Runs what is saved, so what is in the form is saved before. */
  async function tryIt(): Promise<void> {
    if (busy) return;
    setBusy('try');
    const needsSave = isNew || isChanged;
    const saved = needsSave ? await save() : base.routine;
    if (saved?.id && await runRoutine(saved.id)) setSaid(tr(needsSave ? 'Zapisano i uruchomiono na próbę.' : 'Uruchomiono na próbę.'));
    setBusy(null);
  }

  const problem = (error && !error.field) || wakes || said ? (
    <>
      {error && !error.field && <Callout tone="danger" testId="routine-error">{errorText(error.error)}</Callout>}
      {wakes && <WakesNote />}
      {said && <p className="automation-quiet" role="status" data-testid="routine-said">{said}</p>}
    </>
  ) : null;
  const name = base.routine?.name ?? tr('Nowa automatyzacja');

  return (
    <DetailSlot owner={EDITOR_OWNER} kind="routine" id={base.routine?.id ?? ''} title={name} isDirty={() => isChanged} onClose={onClose}>
      <DetailForm
        testId="dialog-routine"
        aria-label={name}
        submitLabel={tr('Zapisz')}
        submitTestId="routine-save"
        busy={busy === 'save'}
        disabled={busy === 'try'}
        problem={problem}
        secondary={<Button loading={busy === 'try'} disabled={busy === 'save'} testId="routine-try" onClick={() => void tryIt()}>{tr('Uruchom na próbę')}</Button>}
        onSubmit={() => void submit()}
      >
        <Field label={tr('Włączona')} inline>
          <Switch checked={form.enabled} label={tr('Włączona')} testId="routine-enabled" onChange={(enabled) => change({ enabled })} />
        </Field>
        <Field label={tr('Nazwa')}>
          <Input data-first-focus value={form.name} maxLength={120} placeholder={suggested} testId="routine-name" onChange={(next) => change({ name: next })} />
        </Field>

        <div className="automation-form__part">
          <Field label={tr('Kto')} error={errorOf('who')}>
            <WhoSelect
              agents={agents}
              value={isCell ? { kind: 'cell', profileId: form.profileId } : { kind: 'agent', agentRef }}
              flow={{ flows, chosen: isFlow ? form.workflowId : null, onChoose: (workflowId) => change({ target: 'workflow', workflowId }) }}
              testId="routine-agent"
              onChange={(who) => change(who.kind === 'cell' ? { target: 'cell', profileId: who.profileId } : { target: 'agent', agentRef: who.agentRef, ...(who.agentRef !== agentRef && { model: null }) })}
            />
          </Field>
          {isAgent && !form.model && <ModelLine agent={agent} testId="routine-model" />}
        </div>

        {(projects.length > 1 || !hasProject) && (
          <Field label={tr('Projekt')} error={errorOf('project')}>
            <Select
              value={form.projectId}
              testId="routine-project"
              onChange={(e) => change({
                projectId: e.target.value, agentRef: form.agentRef.startsWith('project:') ? '' : form.agentRef,
                // A flow belongs to its project.
                ...(isFlow && { target: 'agent' as const, workflowId: '' }),
              })}
            >
              {!hasProject && <option value={form.projectId}>{form.projectId ? tr('Usunięty projekt') : tr('Najpierw dodaj projekt')}</option>}
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        )}

        <div className="automation-form__part">
          <SegmentedControl
            fill
            ariaLabel={tr('Kiedy')}
            value={form.byHook ? 'hook' : 'time'}
            testId="routine-when"
            options={[{ value: 'time', label: tr('O porze'), testId: 'routine-when-time' }, { value: 'hook', label: tr('Webhook'), testId: 'routine-when-hook' }]}
            onChange={(when) => change({ byHook: when === 'hook' })}
          />
          {!form.byHook && <ScheduleFields form={form} change={change} openedAt={openedAt} atError={errorOf('at')} keepsAwake={keepsAwake} onKeepsAwake={setKeepsAwake} />}
          {form.byHook && (base.routine?.schedule.kind === 'webhook' && base.routine.id
            ? <HookAddress routineId={base.routine.id} />
            : <p className="automation-quiet" data-testid="routine-hook-later">{tr('Adres pojawi się po zapisaniu.')} {tr('Ten adres działa tylko na tym komputerze.')}</p>)}
        </div>

        {!isFlow && (
          <Field label={tr('Co ma zrobić')} error={errorOf('prompt')}>
            <Textarea value={form.prompt} rows={4} autoGrow maxRows={12} testId="routine-prompt" onChange={(prompt) => change({ prompt })} />
          </Field>
        )}

        <FormMore changed={isUnusual} testId="routine-more">
          {isAgent && agent && (
            <ModelField agent={agent} provider={providerOf(agent)} value={form.model} projectId={form.projectId} onChange={(model) => change({ model })} />
          )}
          {isAgent && (
            <Field label={tr('Gdzie')}>
              <Select value={form.oneThread ? 'same' : 'new'} testId="routine-thread" onChange={(e) => change({ oneThread: e.target.value === 'same' })}>
                <option value="same">{tr('Zawsze ten sam wątek')}</option>
                <option value="new">{tr('Nowy wątek za każdym razem')}</option>
              </Select>
            </Field>
          )}
          {!isFlow && (
            <Field label={tr('Gdy limit się skończy')} hint={limitHint()}>
              <Select value={limitPolicy} testId="routine-limit" onChange={(e) => change({ limitPolicy: e.target.value as LimitPolicy })}>
                <option value="waitForReset">{tr('Poczekaj i uruchom')}</option>
                <option value="skip">{tr('Pomiń')}</option>
                <option value="otherAccount" disabled={switching === 'never'}>{tr('Użyj innego konta')}</option>
              </Select>
            </Field>
          )}
          {!form.byHook && (
            <Field label={tr('Gdy unimux był zamknięty')}>
              <Select value={missedOf(form)} testId="routine-missed" onChange={(e) => change({ missedPolicy: e.target.value === 'runOnce' ? 'runOnce' : 'skip' })}>
                <option value="skip">{tr('Pomiń')}</option>
                <option value="runOnce">{tr('Uruchom raz po starcie')}</option>
              </Select>
            </Field>
          )}
          {isAgent && (
            <div className="automation-form__part">
              <Checkbox checked={quietOf(form)} label={tr('Nie pisz, gdy nie ma nic nowego')} aria-describedby="routine-quiet-hint" testId="routine-quiet" onChange={(quiet) => change({ quiet })} />
              <p id="routine-quiet-hint" className="automation-quiet automation-form__under-box">{tr('Uruchomienie zostanie w historii jako Bez zmian.')}</p>
            </div>
          )}
          {!form.byHook && form.kind !== 'interval' && (
            <Field label={tr('Strefa czasowa')}>
              <Select value={form.timezone} testId="routine-timezone" onChange={(e) => change({ timezone: e.target.value })}>
                <option value={LOCAL_ZONE}>{tr('Czas komputera ({zone})', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}</option>
                {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
              </Select>
            </Field>
          )}
          <Field label={tr('Najwięcej uruchomień na dzień')}>
            <NumberField value={form.maxRunsPerDay} min={1} max={ROUTINE_LIMITS.maxRunsPerDay} testId="routine-max-runs" onChange={(maxRunsPerDay) => change({ maxRunsPerDay })} />
          </Field>
          {isCell && (
            <Field label={tr('Komórka CLI')}>
              <Select value={form.cellMode} testId="routine-cell-mode" onChange={(e) => change({ cellMode: e.target.value as CellMode })}>
                <option value="reuse">{tr('Ta sama komórka')}</option>
                <option value="new">{tr('Za każdym razem nowa komórka')}</option>
              </Select>
            </Field>
          )}
          <Field
            label={tr('Skrypt sprawdzający (opcjonalny)')}
            hint={tr('Program i jego argumenty, każdy w osobnym wierszu. Działa w folderze projektu przed uruchomieniem, za Twoją zgodą. Gdy w ostatnim wierszu wypisze {answer}, agent się nie uruchomi.', { answer: '{"wake": false}' })}
          >
            <Textarea className="automation-form__mono" value={form.script} rows={2} autoGrow spellCheck={false} placeholder={'node\ncheck.mjs'} testId="routine-script" onChange={(script) => change({ script })} />
          </Field>
        </FormMore>
      </DetailForm>
    </DetailSlot>
  );
}
