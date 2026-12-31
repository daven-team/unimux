/** The other view of a flow: a list of its steps, for a narrow window, the keyboard and a screen reader. */
import { useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { Step, StepPath } from '../../../shared/workflows';
import { dropEdge, scrollDragList } from '../components/listDrag';
import { useI18n } from '../i18n';
import { Button, Icon } from '../ui';
import { nameOfStep, textOfStep } from './canvas/FlowNode';
import type { StepState } from './canvas/runOnFlow';
import type { Flow } from './canvas/useFlow';
import { RunState } from './RunState';
import { stepLook } from './runText';
import { nextPlace, pathOf, stepAt, STEP_KINDS } from './workflowForm';
import './automations.css';

const STEP_MIME = 'application/x-unimux-workflow-step';

const samePlace = (a: StepPath | null, b: StepPath): boolean => a !== null && a.length === b.length && a.every((part, i) => part === b[i]);

/** What the rows of every block share. */
interface Board {
  selectedId: string | null;
  draggedId: string | null;
  /** Where the dragged step would go. */
  drop: StepPath | null;
  /** What the shown run did at each step. */
  states: ReadonlyMap<string, StepState>;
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
  const title = nameOfStep(step, tr);
  const summary = textOfStep(step, tr).text;
  const state = board.states.get(step.id);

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
        <Icon name={STEP_KINDS[step.kind].icon} size={14} />
        <span className="workflow-step__text">
          <span className="workflow-step__title">{title}</span>
          <span className="workflow-step__summary">{summary}</span>
        </span>
        {state && <RunState look={state.isAsking ? { state: 'permission' } : stepLook(state.status)} status={state.status} />}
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

interface Props {
  flow: Flow;
  states: ReadonlyMap<string, StepState>;
  selectedId: string | null;
  /** The form of the chosen step, with what a run did there. */
  children: ReactNode;
  /** What starts the flow. */
  head: ReactNode;
  onSelect: (id: string) => void;
  onAdd: (button: HTMLElement, path: StepPath) => void;
}

/** The flow as a list: its steps with their blocks at the left, the form of the chosen one at the right. */
export function WorkflowEditor({ flow, states, selectedId, children, head, onSelect, onAdd }: Props) {
  const { tr } = useI18n();
  const { steps } = flow.doc;
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [drop, setDrop] = useState<StepPath | null>(null);
  const list = useRef<HTMLDivElement>(null);
  /** The step that moves keeps the keyboard: its row may be a new element then. */
  const moved = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = moved.current;
    moved.current = null;
    if (id !== null) list.current?.querySelectorAll<HTMLElement>('[data-step]').forEach((el) => { if (el.dataset.step === id) el.focus(); });
  }, [steps]);
  const endDrag = () => { setDraggedId(null); setDrop(null); };

  const board: Board = {
    selectedId,
    draggedId,
    drop,
    states,
    onSelect,
    onMove: (path, direction) => {
      const to = nextPlace(steps, path, direction);
      if (!to) return;
      moved.current = stepAt(steps, path)?.id ?? null;
      flow.moveStep(path, to);
    },
    onAdd,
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
    if (from && drop) flow.moveStep(from, drop);
    endDrag();
  };

  return (
    <div className="workflow-editor" data-testid="workflow-editor">
      <div className="workflow-editor__head">{head}</div>
      <div className="workflow-editor__columns">
        <div ref={list} className="workflow-editor__steps" onDragOver={onDragOver} onDrop={onDrop}>
          <StepList steps={steps} path={[]} label={tr('Kroki')} addId="workflow-add" board={board} />
        </div>
        <section className="workflow-editor__form" data-testid="workflow-form-step" aria-label={tr('Ustawienia kroku')}>
          {children ?? <p className="automation-quiet">{tr(steps.length > 0 ? 'Wybierz krok z listy.' : 'Dodaj pierwszy krok.')}</p>}
        </section>
      </div>
    </div>
  );
}
