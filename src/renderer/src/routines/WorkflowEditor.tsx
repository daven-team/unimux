/** The dialog of one flow with steps: its steps with their blocks at the left, the form of the chosen step at the right. */
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { insertStep, moveStep, newStep, removeStep, type Step, type StepKind, type StepPath, type Workflow } from '../../../shared/workflows';
import { dropEdge, scrollDragList } from '../components/listDrag';
import { useI18n } from '../i18n';
import { useUnsavedEdits } from '../shell/unsavedEdits';
import { Button, Callout, Checkbox, Dialog, Field, Icon, Input, openMenuAt, Select, useConfirm } from '../ui';
import { FormMore } from '../ui/DetailForm';
import type { MenuItem } from '../ui/types';
import { useAgents } from './agentChoice';
import { useWakes } from './automations';
import { showError } from './formErrors';
import { pageWords } from './pageWords';
import { setRoutinesOn, useRoutineData } from './routineActions';
import { StepForm, usualTarget } from './StepForm';
import { WakesNote } from './WakesNote';
import {
  formFromWorkflow, foundVariables, nextPlace, pathOf, replaceStep, scriptText, stepAt, STEP_KINDS, STEP_MENU, suggestedName, workflowFromForm, type FormError, type TriggerKind, type WorkflowForm,
} from './workflowForm';
import './automations.css';

const STEP_MIME = 'application/x-unimux-workflow-step';
const NOT_SAVED: MessageKey = 'Nie udało się zapisać automatyzacji.';
const TRIGGERS: readonly { value: TriggerKind; label: MessageKey }[] = [
  { value: 'manual', label: 'Ręcznie' },
  { value: 'routine', label: 'Po innej automatyzacji' },
  { value: 'wait', label: 'Po zdarzeniu' },
];

const samePlace = (a: StepPath | null, b: StepPath): boolean => a !== null && a.length === b.length && a.every((part, i) => part === b[i]);

/** The second line of a step: what it does, in one line. */
function summaryOf(step: Step): string {
  switch (step.kind) {
    case 'prompt': return step.template;
    case 'condition':
    case 'branch': return step.expr;
    case 'script': return scriptText(step.script).replaceAll('\n', ' ');
    default: return step.text;
  }
}

/** What the rows of every block share. */
interface Board {
  selectedId: string | null;
  draggedId: string | null;
  /** Where the dragged step would go. */
  drop: StepPath | null;
  onSelect: (id: string) => void;
  onMove: (path: StepPath, direction: 'up' | 'down') => void;
  /** Adds a step at `path`, the end of its block. */
  onAdd: (button: HTMLElement, path: StepPath) => void;
  onDrag: (id: string | null) => void;
  onOver: (path: StepPath) => void;
}

function StepRow({ step, path, board }: { step: Step; path: StepPath; board: Board }) {
  const { tr } = useI18n();
  const row = useRef<HTMLDivElement>(null);
  const { icon, label } = STEP_KINDS[step.kind];
  const title = step.title.trim() || tr(label);
  const summary = summaryOf(step).trim();

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    board.onMove(path, e.key === 'ArrowUp' ? 'up' : 'down');
  };
  const onDragStart = (e: DragEvent<HTMLElement>) => {
    e.dataTransfer.setData(STEP_MIME, step.id);
    e.dataTransfer.effectAllowed = 'move';
    if (row.current) e.dataTransfer.setDragImage(row.current, 12, 12);
    board.onDrag(step.id);
  };
  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (board.draggedId === null) return;
    const isBefore = dropEdge(e.currentTarget, e.clientY) === 'before';
    // Under the row of a branch its first block begins.
    const after: StepPath = step.kind === 'branch' ? [...path, 'thenSteps', 0] : [...path.slice(0, -1), (path[path.length - 1] as number) + 1];
    board.onOver(isBefore ? path : after);
  };

  return (
    <div
      ref={row}
      className={step.id === board.selectedId ? 'ui-row workflow-step is-selected' : 'ui-row workflow-step'}
      data-dragged={step.id === board.draggedId || undefined}
      data-drop={samePlace(board.drop, path) || undefined}
      onDragOver={onDragOver}
    >
      <span className="workflow-step__grip" draggable title={tr('Przeciągnij, aby przenieść krok (Alt+strzałka w górę lub w dół)')} onDragStart={onDragStart} onDragEnd={() => board.onDrag(null)}>
        <Icon name="grip" size={14} />
      </span>
      <button
        type="button"
        className="workflow-step__main"
        data-step={step.id}
        data-testid={`workflow-step-${step.id}`}
        aria-current={step.id === board.selectedId ? true : undefined}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onClick={() => board.onSelect(step.id)}
        onKeyDown={onKeyDown}
      >
        <Icon name={icon} size={14} />
        <span className="workflow-step__text">
          <span className="workflow-step__title">{title}</span>
          {summary && <span className="workflow-step__summary">{summary}</span>}
        </span>
      </button>
    </div>
  );
}

function StepList({ steps, path, label, addId, board }: { steps: readonly Step[]; path: StepPath; label: string; addId: string; board: Board }) {
  const { tr } = useI18n();
  const end = [...path, steps.length];
  return (
    <ol className="workflow-steps" aria-label={label}>
      {steps.map((step, i) => {
        const at = [...path, i];
        return (
          <li key={step.id}>
            <StepRow step={step} path={at} board={board} />
            {step.kind === 'branch' && (['thenSteps', 'elseSteps'] as const).map((block) => {
              const name = tr(block === 'thenSteps' ? 'Jeśli' : 'W przeciwnym razie');
              return (
                <div key={block} className="workflow-block">
                  <div className="workflow-block__label">{name}</div>
                  <StepList steps={step[block]} path={[...at, block]} label={name} addId={`workflow-add-${block === 'thenSteps' ? 'then' : 'else'}-${step.id}`} board={board} />
                </div>
              );
            })}
          </li>
        );
      })}
      <li className="workflow-steps__end" data-end-of={path.join('.')} data-drop={samePlace(board.drop, end) || undefined} onDragOver={() => { if (board.draggedId !== null) board.onOver(end); }}>
        <Button size="sm" variant="ghost" icon="plus" aria-haspopup="menu" testId={addId} onClick={(e) => board.onAdd(e.currentTarget, end)}>{tr('Krok')}</Button>
      </li>
    </ol>
  );
}

export interface WorkflowEditorProps {
  workflow: Workflow;
  /** `error` is a message key. */
  onSave: (workflow: Workflow) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

export function WorkflowEditor({ workflow, onSave, onClose }: WorkflowEditorProps) {
  const { tr, errorText } = useI18n();
  const confirm = useConfirm();
  const agents = useAgents(workflow.projectId);
  const { data: routines } = useRoutineData(() => window.mc.routines.list(), '');
  const [start] = useState(() => formFromWorkflow(workflow));
  const [form, setForm] = useState(start);
  const [selectedId, setSelectedId] = useState<string | null>(start.steps[0]?.id ?? null);
  /** `field`: the one that shows it; without one it stands beside the steps. */
  const [error, setError] = useState<{ error: string; field?: FormError['field']; stepId?: string } | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [drop, setDrop] = useState<StepPath | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  /** What the next change of the steps gives the focus to, as the element that had it may be gone or a new one then. */
  const nextFocus = useRef<{ stepId: string } | { endOf: StepPath } | null>(null);

  const { steps } = form;
  const suggested = suggestedName(steps);
  const found = foundVariables(steps);
  const wakes = useWakes({ id: workflow.id, startsItself: form.trigger !== 'manual' });
  const selectedPath = selectedId === null ? null : pathOf(steps, selectedId);
  const selected = selectedPath && stepAt(steps, selectedPath);

  useLayoutEffect(() => {
    const next = nextFocus.current;
    nextFocus.current = null;
    if (next === null) return;
    const all = (selector: string) => [...list.current?.querySelectorAll<HTMLElement>(selector) ?? []];
    const found = 'stepId' in next
      ? all('[data-step]').find((el) => el.dataset.step === next.stepId)
      : all('[data-end-of]').find((el) => el.dataset.endOf === next.endOf.join('.'))?.querySelector('button');
    found?.focus();
  }, [steps]);
  // Above the fields of the step it is about, once they are there.
  useEffect(() => { if (error) showError(body.current); }, [error]);
  const errorOf = (field: FormError['field'], stepId?: string) => (error?.field === field && error.stepId === stepId ? errorText(error.error) : undefined);

  const change = (part: Partial<WorkflowForm>) => {
    setForm((now) => ({ ...now, ...part }));
    setError(null);
  };
  const endDrag = () => { setDraggedId(null); setDrop(null); };

  function add(path: StepPath, kind: StepKind): void {
    const empty = newStep(kind, workflow.projectId);
    const step = empty.kind === 'prompt' ? { ...empty, target: usualTarget(agents) } : empty;
    nextFocus.current = { stepId: step.id };
    change({ steps: insertStep(steps, path, step) });
    setSelectedId(step.id);
  }

  async function remove(step: Step, path: StepPath): Promise<void> {
    if (step.kind === 'branch' && step.thenSteps.length + step.elseSteps.length > 0 && !await confirm({
      title: tr('Usunąć rozgałęzienie?'),
      message: tr('Kroki w jego blokach też zostaną usunięte.'),
      confirmLabel: tr('Usuń'),
      tone: 'danger',
    })) return;
    const block = path.slice(0, -1);
    const index = path[path.length - 1] as number;
    const neighbour = stepAt(steps, [...block, index + 1]) ?? stepAt(steps, [...block, index - 1]);
    nextFocus.current = neighbour ? { stepId: neighbour.id } : { endOf: block };
    change({ steps: removeStep(steps, path) });
    setSelectedId(neighbour?.id ?? null);
  }

  const board: Board = {
    selectedId,
    draggedId,
    drop,
    onSelect: setSelectedId,
    onMove: (path, direction) => {
      const to = nextPlace(steps, path, direction);
      if (!to) return;
      const moved = stepAt(steps, path);
      nextFocus.current = moved ? { stepId: moved.id } : null;
      change({ steps: moveStep(steps, path, to) });
    },
    onAdd: (button, path) => openMenuAt(button, STEP_MENU.flatMap((kinds, i): MenuItem[] => [
      ...(i > 0 ? [{ separator: true } as const] : []),
      ...kinds.map((kind) => ({ id: kind, label: tr(STEP_KINDS[kind].label), icon: STEP_KINDS[kind].icon, testId: `workflow-add-${kind}`, onSelect: () => add(path, kind) })),
    ])),
    onDrag: (id) => { setDraggedId(id); setDrop(null); },
    onOver: (path) => { if (!samePlace(drop, path)) setDrop(path); },
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (draggedId === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    scrollDragList(e.currentTarget, e.clientY);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (draggedId === null) return;
    e.preventDefault();
    const from = pathOf(steps, draggedId);
    if (from && drop) change({ steps: moveStep(steps, from, drop) });
    endDrag();
  };

  async function save(): Promise<void> {
    if (isBusy) return;
    const made = workflowFromForm(form, workflow);
    if ('error' in made) {
      if (made.stepId) setSelectedId(made.stepId);
      setError(made);
      return;
    }
    setBusy(true);
    const answer = await onSave(made.workflow).catch(() => ({ ok: false, error: NOT_SAVED }));
    if (answer.ok) {
      if (wakes) setRoutinesOn(true);
      onClose();
      return;
    }
    setBusy(false);
    setError({ error: pageWords(answer.error ?? NOT_SAVED) });
  }

  const isChanged = JSON.stringify(form) !== JSON.stringify(start);
  useUnsavedEdits(isChanged);
  async function close(): Promise<void> {
    if (!isChanged || await confirm({
      title: tr('Odrzucić niezapisane zmiany?'),
      message: tr('Zmiany w tej automatyzacji nie zostały zapisane.'),
      confirmLabel: tr('Odrzuć zmiany'),
      tone: 'danger',
    })) onClose();
  }

  return (
    <Dialog
      open
      size="xl"
      onClose={() => void close()}
      dismissable={!isBusy}
      title={(workflow.id && workflow.name) || tr('Nowa automatyzacja')}
      testId="workflow-editor"
      className="workflow-editor"
      footer={(
        <>
          {wakes && <WakesNote />}
          <Button disabled={isBusy} testId="workflow-cancel-edit" onClick={() => void close()}>{tr('Anuluj')}</Button>
          <Button variant="primary" loading={isBusy} testId="workflow-save" onClick={() => void save()}>{tr('Zapisz')}</Button>
        </>
      )}
    >
      <div ref={body} className="workflow-editor__body">
        <div className="workflow-editor__head">
          <div className="automation-form__row">
            <Field label={tr('Nazwa')} error={errorOf('name')}>
              <Input value={form.name} maxLength={120} placeholder={suggested} testId="workflow-name" onChange={(name) => change({ name })} />
            </Field>
            <Field label={tr('Co uruchamia')}>
              <Select value={form.trigger} testId="workflow-trigger" onChange={(e) => change({ trigger: e.target.value as TriggerKind })}>
                {TRIGGERS.map(({ value, label }) => <option key={value} value={value}>{tr(label)}</option>)}
              </Select>
            </Field>
            {form.trigger === 'routine' && (
              <Field label={tr('Która automatyzacja')} error={errorOf('routine')}>
                <Select value={form.routineId} testId="workflow-routine" onChange={(e) => change({ routineId: e.target.value })}>
                  {!routines?.some((routine) => routine.id === form.routineId) && <option value={form.routineId}>{tr(form.routineId ? 'Usunięta automatyzacja' : 'Wybierz automatyzację')}</option>}
                  {routines?.map((routine) => <option key={routine.id} value={routine.id}>{routine.name}</option>)}
                </Select>
              </Field>
            )}
            {form.trigger === 'wait' && (
              <Field label={tr('Nazwa zdarzenia')} error={errorOf('wait')} hint={tr('Ta, którą agent podaje, gdy zaczyna czekać na zdarzenie. Treść zdarzenia jest w zmiennej {example}.', { example: '{{payload}}' })}>
                <Input value={form.waitName} maxLength={120} testId="workflow-wait" onChange={(waitName) => change({ waitName })} />
              </Field>
            )}
          </div>
          <FormMore changed={start.inProjectFolder || start.inputs !== ''} testId="workflow-more">
            {form.trigger === 'manual' && (
              <Field label={tr('Zmienne na start (opcjonalne)')} hint={found.length > 0 ? tr('Z kroków: {names}', { names: found.join(', ') }) : tr('Nazwy po przecinku. O wartości zapytamy przy uruchomieniu.')}>
                <Input className="automation-form__mono" value={form.inputs} spellCheck={false} testId="workflow-inputs" onChange={(inputs) => change({ inputs })} />
              </Field>
            )}
            <Checkbox
              checked={form.inProjectFolder}
              label={tr('Zawsze pracuj w folderze projektu, także gdy trwa tam inne uruchomienie')}
              testId="workflow-in-folder"
              onChange={(inProjectFolder) => change({ inProjectFolder })}
            />
          </FormMore>
        </div>
        <div className="workflow-editor__columns">
          <div ref={list} className="workflow-editor__steps" onDragOver={onDragOver} onDrop={onDrop}>
            <StepList steps={steps} path={[]} label={tr('Kroki')} addId="workflow-add" board={board} />
          </div>
          <section className="workflow-editor__form" data-testid="workflow-form-step" aria-label={tr('Ustawienia kroku')}>
            {error && !error.field && <Callout tone="danger" testId="workflow-error">{errorText(error.error)}</Callout>}
            {selected && selectedPath
              ? <StepForm key={selected.id} step={selected} agents={agents} whoError={errorOf('who', selected.id)} whatError={errorOf('what', selected.id)} onChange={(step) => change({ steps: replaceStep(steps, step) })} onRemove={() => void remove(selected, selectedPath)} />
              : <p className="automation-quiet">{tr(steps.length > 0 ? 'Wybierz krok z listy.' : 'Dodaj pierwszy krok.')}</p>}
          </section>
        </div>
      </div>
    </Dialog>
  );
}
