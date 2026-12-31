/** One open flow: what is changed on the canvas and in the list, the way back and forth, and that it is saved by itself. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import { newStep, type Step, type StepKind, type StepPath, type StepPlace, type Workflow } from '../../../../shared/workflows';
import { tr } from '../../i18n';
import type { SaveAnswer } from '../workflowActions';
import { allSteps, formFromWorkflow, pathOf, replaceStep, stepAt, suggestedName, workflowFromForm, type FormError, type WorkflowForm } from '../workflowForm';
import { pageWords } from '../pageWords';
import { addAt, changedSteps, moveTo, removeAt, type Tree } from './flowEdit';
import { record, redo, started, undo, type History } from './flowHistory';
import { TRIGGER } from './flowLayout';

export interface FlowDoc extends WorkflowForm { layout: Record<string, StepPlace> }

/** What is wrong and where; without a field it is about the whole flow. */
export interface FlowProblem { error: string; field?: FormError['field']; stepId?: string }

/** `waiting`: it will be saved. `open`: something is missing, so it cannot be. */
export type SaveState = 'saved' | 'waiting' | 'saving' | 'open' | 'failed';

/** So long after the last change it is saved. */
export const SAVE_MS = 600;

export const docOf = (workflow: Workflow): FlowDoc => ({ ...formFromWorkflow(workflow), layout: workflow.layout ?? {} });

/** The flow as it is saved. It always has a name: a missing one never keeps the work from being saved. */
export function workflowOf(doc: FlowDoc, base: Workflow, fallback: string): { workflow: Workflow } | FormError {
  const made = workflowFromForm({ ...doc, name: doc.name.trim() || suggestedName(doc.steps) || fallback }, base);
  if ('error' in made) return made;
  const { layout: _old, ...workflow } = made.workflow;
  const ids = new Set([TRIGGER, ...allSteps(doc.steps).map(({ step }) => step.id)]);
  const layout = Object.fromEntries(Object.entries(doc.layout).filter(([id]) => ids.has(id)));
  return { workflow: { ...workflow, ...(Object.keys(layout).length > 0 ? { layout } : {}) } };
}

/** What a flow says, without the marks that the app gives it. */
const contentOf = ({ version: _version, updatedAt: _updatedAt, layout, ...workflow }: Workflow): string =>
  JSON.stringify([Object.entries(workflow).sort(([a], [b]) => (a < b ? -1 : 1)), Object.entries(layout ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))]);

/** Which step an answer of the app is about: the only changed one that can have it. */
function blamed(error: string, before: Workflow, after: Workflow): string | undefined {
  const isCondition = error === ('Niepoprawny warunek.' satisfies MessageKey);
  const changed = changedSteps(before.steps, after.steps).filter((step) => !isCondition || 'expr' in step);
  return changed.length === 1 ? changed[0].id : undefined;
}

export interface FlowOptions {
  /** As it was opened. */
  workflow: Workflow;
  /** As the app has it now; undefined while it is new, or once it is gone. */
  live: Workflow | undefined;
  save: (workflow: Workflow, goesOn?: number) => Promise<SaveAnswer>;
}

export function useFlow({ workflow, live, save }: FlowOptions) {
  const [history, setHistory] = useState<History<FlowDoc>>(() => started(docOf(workflow)));
  const [base, setBase] = useState(workflow);
  const [state, setState] = useState<SaveState>('saved');
  /** Shown at its field once the user wants to go on, not while they type. */
  const [problem, setProblem] = useState<FlowProblem | null>(null);
  const now = useRef(history);
  /** One that comes with steps (a ready flow) is saved at once, so that it can run and be found again. */
  const [isReady] = useState(() => workflow.id === '' && workflow.steps.length > 0 && !('error' in workflowOf(history.now, workflow, tr('Nowa automatyzacja'))));
  const keep = useRef({
    base: workflow,
    /** What of the user's work the app has. */
    doc: isReady ? null : history.now,
    /** The version made by this editor, which the next save may take the place of. */
    goesOn: undefined as number | undefined,
    /** What this editor saved: a layout makes no version, so an older one that comes late in a list is known by this. */
    mine: new Set([contentOf(workflow)]),
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    running: null as Promise<boolean> | null,
    isDropped: false,
  });
  const saver = useRef(save);
  saver.current = save;

  const isChanged = (): boolean => now.current.now !== keep.current.doc && JSON.stringify(now.current.now) !== JSON.stringify(keep.current.doc);

  /** Whether the app has all of it. Nothing is said here about what is missing: the user may still be writing it. */
  const flush = useCallback(async (): Promise<boolean> => {
    const { current: own } = keep;
    clearTimeout(own.timer);
    own.timer = undefined;
    if (own.running) await own.running;
    if (own.isDropped) return true;
    if (!isChanged()) { setState('saved'); return true; }
    const doc = now.current.now;
    const made = workflowOf(doc, own.base, tr('Nowa automatyzacja'));
    if ('error' in made) { setState('open'); return false; }
    if (own.base.id !== '' && contentOf(made.workflow) === contentOf(own.base)) {
      own.doc = doc;
      setState('saved');
      return true;
    }
    // A new one without a step is nothing yet.
    if (own.base.id === '' && made.workflow.steps.length === 0) { setState('open'); return false; }
    setState('saving');
    const before = own.base;
    const work = saver.current(made.workflow, own.goesOn).then((answer) => {
      if (!answer.ok) {
        const error = answer.error ?? 'Nie udało się zapisać automatyzacji.';
        const stepId = blamed(error, before, made.workflow);
        setProblem({ error: pageWords(error), ...(stepId ? { stepId, field: 'what' as const } : {}) });
        setState('failed');
        return false;
      }
      own.base = answer.workflow ?? made.workflow;
      own.goesOn = own.base.version;
      own.doc = doc;
      own.mine.add(contentOf(own.base));
      setBase(own.base);
      return true;
    });
    own.running = work;
    const isSaved = await work;
    own.running = null;
    // More was written meanwhile.
    return isSaved && flush();
  }, []);

  const put = useCallback((next: History<FlowDoc>): void => {
    if (next === now.current) return;
    now.current = next;
    setHistory(next);
    setProblem(null);
    clearTimeout(keep.current.timer);
    if (!isChanged()) { setState('saved'); return; }
    setState('waiting');
    keep.current.timer = setTimeout(() => void flush(), SAVE_MS);
  }, [flush]);

  /** `group`: letters typed into one field are one step back. */
  const edit = useCallback((change: Partial<FlowDoc>, group: string | null = null): void => {
    put(record(now.current, { ...now.current.now, ...change }, group, Date.now()));
  }, [put]);
  const editTree = useCallback((change: (tree: Tree) => Tree): void => {
    const { steps, layout } = now.current.now;
    const next = change({ steps, layout });
    if (next.steps !== steps || next.layout !== layout) edit({ steps: next.steps, layout: { ...next.layout } });
  }, [edit]);

  // It changed elsewhere (an agent, an older version taken back): shown at once, unless the user has something of their own here.
  useEffect(() => {
    const { current: own } = keep;
    if (!live || own.running || live.version < own.base.version || (live.version === own.base.version && own.mine.has(contentOf(live))) || isChanged()) return;
    own.base = live;
    own.goesOn = undefined;
    own.mine.add(contentOf(live));
    const fresh = started(docOf(live));
    own.doc = fresh.now;
    now.current = fresh;
    setBase(live);
    setHistory(fresh);
    setProblem(null);
  }, [live]);

  useEffect(() => {
    // The page may go before the time is up.
    const { current: own } = keep;
    own.isDropped = false;
    if (own.doc === null) void flush();
    return () => { if (own.timer !== undefined) void flush(); };
  }, [flush]);

  const doc = history.now;
  return useMemo(() => ({
    doc, base, state, problem,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    edit, editTree,
    changeStep: (step: Step, group: string | null = `step.${step.id}`) => edit({ steps: replaceStep(now.current.now.steps, step) }, group),
    addStep: (path: StepPath, kind: StepKind, target: Extract<Step, { kind: 'prompt' }>['target']): string => {
      const empty = newStep(kind, base.projectId);
      const step = empty.kind === 'prompt' ? { ...empty, target } : empty;
      editTree((tree) => addAt(tree, path, step));
      return step.id;
    },
    moveStep: (from: StepPath, to: StepPath) => editTree((tree) => moveTo(tree, from, to)),
    /** Answers how to take it back: as one step while nothing else was changed, else the step alone. */
    removeStep: (id: string): (() => void) => {
      const path = pathOf(now.current.now.steps, id);
      const step = path && stepAt(now.current.now.steps, path);
      if (!path || !step) return () => undefined;
      editTree((tree) => removeAt(tree, path));
      const after = now.current.now;
      return () => {
        if (now.current.now === after) put(undo(now.current));
        else if (!pathOf(now.current.now.steps, id)) editTree((tree) => {
          const back = addAt(tree, path, step);
          return back === tree ? addAt(tree, [tree.steps.length], step) : back;
        });
      };
    },
    undo: () => put(undo(now.current)),
    redo: () => put(redo(now.current)),
    /** The steps as they are now, for what is decided after a change. */
    latest: () => now.current.now,
    /** Saves now; what is missing or wrong is said at its field. The saved flow, or null. */
    ready: async (): Promise<Workflow | null> => {
      if (await flush()) return keep.current.base;
      const made = workflowOf(now.current.now, keep.current.base, tr('Nowa automatyzacja'));
      if ('error' in made) setProblem(made);
      else if (made.workflow.steps.length === 0) setProblem({ error: 'Dodaj pierwszy krok.' satisfies MessageKey });
      return null;
    },
    flush,
    /** The next save makes an older version of what is there: a run has begun with it. */
    seal: () => { keep.current.goesOn = undefined; },
    isChanged,
    /** The user lets go of what is not saved. */
    drop: () => { keep.current.isDropped = true; clearTimeout(keep.current.timer); keep.current.timer = undefined; },
  }), [doc, base, state, problem, history, edit, editTree, put, flush]);
}

export type Flow = ReturnType<typeof useFlow>;
