/** One flow on the whole page: its canvas or its list, its runs, and everything that is done with it. It is saved by itself. */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { RoutineView } from '../../../../shared/routines';
import { describeSchedule } from '../../../../shared/scheduleText';
import type { StepKind, StepPath, Workflow, WorkflowRunState } from '../../../../shared/workflows';
import { findAgent, goneAgent, useDirectory } from '../../agent/agentDirectory';
import { useAgentLooks } from '../../catalog/agentLooks';
import { useAgentNames } from '../../catalog/useAgentNames';
import { useI18n } from '../../i18n';
import { useUnsavedEdits } from '../../shell/unsavedEdits';
import { useStore } from '../../store';
import { Button, Callout, IconButton, Input, openMenuAt, SegmentedControl, toast, useConfirm } from '../../ui';
import { ActionButton } from '../../ui/ActionButton';
import type { MenuItem } from '../../ui/types';
import { WorkHead } from '../../ui/WorkHead';
import { inTerminal, useAgents, usualAgent } from '../agentChoice';
import { VariablesDialog, VersionsDialog } from '../AutomationDialogs';
import { useRemoveWorkflow } from '../AutomationRow';
import { removeRoutine } from '../routineActions';
import { RunState } from '../RunState';
import { isOpenRun, runTime, workflowRunLook } from '../runText';
import { StepResult } from '../RunView';
import { StepForm, usualTarget } from '../StepForm';
import { cancelRun, duplicateWorkflow, retryRun, saveWorkflow, startWorkflow, tryStep } from '../workflowActions';
import { WorkflowEditor } from '../WorkflowEditor';
import { allSteps, pathOf, stepAt, STEP_KINDS, STEP_MENU, startVariables, suggestedName, type FormError } from '../workflowForm';
import { heirOf, placeBehind } from './flowEdit';
import { FlowCanvas, type CanvasHandle } from './FlowCanvas';
import { flowLayout, TRIGGER, type FlowNodePlace } from './flowLayout';
import { FlowNodeMemo, nameOfStep, textOfStep, type NodeAction, type NodeText } from './FlowNode';
import { readyFlows, type ReadyFlow } from './readyFlows';
import { canTry, failedStep, stepStates, usualRun } from './runOnFlow';
import { RunsDrawer } from './RunsDrawer';
import { TriggerForm, useTriggerState } from './TriggerForm';
import { docOf, useFlow } from './useFlow';
import './flow.css';

type View = 'canvas' | 'list';
/** Narrower than this the list is shown at first. */
const LIST_BELOW = 900;
/** What the user chose holds until the app closes. */
let chosenView: View | null = null;

const KIND_WORDS = {
  prompt: 'Daje polecenie agentowi i czeka na odpowiedź.',
  approval: 'Pyta Cię, czy iść dalej.',
  notify: 'Pokazuje Ci wiadomość i idzie dalej.',
  condition: 'Idzie dalej tylko wtedy, gdy warunek jest spełniony.',
  branch: 'Wybiera jedną z dwóch dróg.',
  script: 'Uruchamia program w folderze projektu.',
} as const satisfies Record<StepKind, string>;

export interface FlowPageHandle {
  /** Saves and asks before anything is lost; whether the page may close. */
  leave: () => Promise<boolean>;
}

interface Props {
  workflow: Workflow;
  /** As the list has it now. */
  live: Workflow | undefined;
  /** The names that are taken. */
  names: readonly string[];
  /** Of this flow, the newest first; `null`: they could not be read, or were not yet. */
  runs: readonly WorkflowRunState[] | null;
  routines: readonly RoutineView[];
  /** The run that a notification leads to. */
  wantedRunId?: string;
  onWanted: () => void;
  /** It has an id since its first save. */
  onSaved: (id: string) => void;
  onClose: () => void;
  ref?: Ref<FlowPageHandle>;
}

type OpenDialog = { kind: 'run'; workflow: Workflow } | { kind: 'try'; workflow: Workflow; stepId: string } | { kind: 'versions'; workflow: Workflow };

export function FlowPage({ workflow, live, names, runs, routines, wantedRunId, onWanted, onSaved, onClose, ref }: Props) {
  const { tr, language, errorText } = useI18n();
  const confirm = useConfirm();
  const removeWorkflow = useRemoveWorkflow();
  const agents = useAgents(workflow.projectId);
  const settings = useStore((st) => st.s.settings);
  const profiles = useStore((st) => st.s.profiles);
  const flow = useFlow({ workflow, live, save: saveWorkflow });
  const { doc, base, problem } = flow;
  const { steps } = doc;
  const page = useRef<HTMLElement>(null);
  const canvas = useRef<CanvasHandle>(null);

  // ---- the view, and which node is open ----

  const [isNarrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = page.current;
    if (!el) return undefined;
    const measure = () => { if (el.clientWidth > 0) setNarrow(el.clientWidth < LIST_BELOW); };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    return () => resized.disconnect();
  }, []);
  const [choice, setChoice] = useState(chosenView);
  const view: View = choice ?? (isNarrow ? 'list' : 'canvas');
  const isNew = workflow.id === '' && workflow.steps.length === 1;
  const [openId, setOpenId] = useState<string | null>(isNew ? workflow.steps[0].id : null);
  const [currentId, setCurrentId] = useState(isNew ? workflow.steps[0].id : TRIGGER);
  /** What the next drawing gives the keyboard to: its element may not be there yet. */
  const wish = useRef<string | null>(isNew ? workflow.steps[0].id : null);
  /** In the list the keyboard goes to a row, but for a new step into its form. */
  const isFormWanted = useRef(isNew);
  const [, ask] = useState(0);
  const focusOn = (id: string): void => { wish.current = id; ask((n) => n + 1); };
  useEffect(() => {
    const id = wish.current;
    if (id === null) return;
    wish.current = null;
    if (view === 'canvas') { canvas.current?.focus(id); return; }
    const rows = [...page.current?.querySelectorAll<HTMLElement>('[data-step]') ?? []];
    const form = page.current?.querySelector<HTMLElement>('.workflow-editor__form');
    const field = problem ? page.current?.querySelector<HTMLElement>('[aria-invalid="true"]') : isFormWanted.current ? form?.querySelector<HTMLElement>('textarea, input') : null;
    isFormWanted.current = false;
    (field ?? rows.find((row) => row.dataset.step === id) ?? page.current?.querySelector<HTMLElement>('[data-testid="workflow-add"]'))?.focus();
  });
  const selectedId = openId !== null && openId !== TRIGGER ? openId : steps[0]?.id ?? null;
  const open = (id: string): void => { setCurrentId(id); setOpenId(id); focusOn(id); };
  const fold = (): void => {
    if (openId === null) return;
    const hadKeyboard = page.current?.querySelector('.flow-node__form')?.contains(document.activeElement);
    setOpenId(null);
    if (hadKeyboard) focusOn(openId);
  };
  // What is missing is shown where it is missing.
  useEffect(() => {
    if (problem?.stepId) open(problem.stepId);
    else if (problem?.field === 'routine' || problem?.field === 'wait') open(TRIGGER);
  }, [problem]);
  const errorOf = (field: FormError['field'], stepId?: string) => (problem?.field === field && problem.stepId === stepId ? errorText(problem.error) : undefined);

  // ---- the runs ----

  const openRun = runs?.find((run) => isOpenRun(run) && !run.readOnly);
  const [shownId, setShownId] = useState<string | null>(null);
  const [hasDrawer, setDrawer] = useState(false);
  const isFirstLook = useRef(true);
  useEffect(() => {
    if (runs === null || !isFirstLook.current) return;
    isFirstLook.current = false;
    setShownId((id) => id ?? usualRun(runs)?.runId ?? null);
  }, [runs]);
  // One that begins is shown, and stays in sight when it is over.
  useEffect(() => { if (openRun) setShownId(openRun.runId); }, [openRun?.runId]);
  const wanted = useRef(onWanted);
  wanted.current = onWanted;
  useEffect(() => {
    if (wantedRunId === undefined || !runs) return;
    setShownId(wantedRunId);
    setDrawer(true);
    wanted.current();
  }, [wantedRunId, runs]);
  const shown = runs?.find((run) => run.runId === shownId) ?? null;
  const states = useMemo(() => stepStates(shown), [shown]);
  const failed = failedStep(shown);
  const asking = [...states].find(([, state]) => state.isAsking)?.[0] ?? null;
  // The question comes up by itself, but never over what the user is writing.
  useEffect(() => {
    if (asking === null || openId !== null || view !== 'canvas' || !pathOf(steps, asking)) return;
    setOpenId(asking);
    setCurrentId(asking);
  }, [asking]);
  // Once its form is there, all of it comes into sight; and so does the step at which a run failed.
  useEffect(() => { if (asking !== null && openId === asking) canvas.current?.show(asking, true); }, [asking, openId]);
  useEffect(() => { if (failed !== null && openId === null) canvas.current?.show(failed, false); }, [failed]);

  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  /** What was pressed and is under way: the button of a step, or `trigger`. */
  const [busy, setBusy] = useState<string | null>(null);
  async function begin(what: string, work: () => Promise<unknown>): Promise<void> {
    if (busy !== null) return;
    setBusy(what);
    await work();
    setBusy(null);
  }
  const started = async (hasStarted: Promise<boolean>): Promise<boolean> => {
    const isStarted = await hasStarted;
    if (isStarted) flow.seal();
    return isStarted;
  };
  const start = (): Promise<void> => begin(TRIGGER, async () => {
    const saved = await flow.ready();
    if (!saved) return;
    if (saved.inputs.length > 0) setDialog({ kind: 'run', workflow: saved });
    else await started(startWorkflow(saved.id, {}));
  });
  const attempt = async (saved: Workflow, stepId: string, vars?: Record<string, string>): Promise<boolean> => {
    const { hasStarted, missing } = await tryStep(saved.id, stepId, vars);
    if (missing) setDialog({ kind: 'try', workflow: { ...saved, inputs: missing }, stepId });
    return hasStarted;
  };
  const tryOne = (stepId: string): Promise<void> => begin(stepId, async () => {
    const saved = await flow.ready();
    if (saved) await started(attempt(saved, stepId));
  });
  const goOn = (): Promise<void> => begin(failed ?? '', async () => {
    // What was put right in the step belongs to it.
    if (shown && await flow.ready()) await started(retryRun(shown.runId));
  });

  // ---- the steps ----

  const addMenu = (button: HTMLElement, path: StepPath | null): void => {
    // Without a place: behind the step that is open or was chosen last, else at the end.
    const place = path ?? (currentId === TRIGGER ? [steps.length] : placeBehind(steps, currentId));
    const add = (kind: StepKind): void => {
      const id = flow.addStep(place, kind, usualTarget(agents));
      isFormWanted.current = true;
      open(id);
    };
    openMenuAt(button, STEP_MENU.flatMap((kinds, i): MenuItem[] => [
      ...(i > 0 ? [{ separator: true } as const] : []),
      ...kinds.map((kind) => ({ id: kind, label: tr(STEP_KINDS[kind].label), description: tr(KIND_WORDS[kind]), icon: STEP_KINDS[kind].icon, testId: `workflow-add-${kind}`, onSelect: () => add(kind) })),
    ]), { label: tr('Dodaj krok') });
  };
  const remove = (id: string): void => {
    const path = pathOf(steps, id);
    if (!path) return;
    const heir = heirOf(steps, path);
    const back = flow.removeStep(id);
    setCurrentId(heir);
    setOpenId(view === 'list' && heir !== TRIGGER ? heir : null);
    focusOn(heir);
    toast({ tone: 'neutral', text: tr('Usunięto krok.'), durationMs: 8000, action: { label: tr('Cofnij'), onClick: () => { back(); setCurrentId(id); focusOn(id); } } });
  };
  const move = (from: StepPath, to: StepPath): void => {
    const id = stepAt(steps, from)?.id;
    flow.moveStep(from, to);
    if (id !== undefined && openId === null) focusOn(id);
  };

  // ---- the ready flows, while nothing was made yet ----

  const isBlank = base.id === '' && !flow.canUndo && !flow.canRedo && steps.length <= 1;
  const [ready, setReady] = useState<readonly ReadyFlow[]>([]);
  const agentRef = usualAgent(agents) || 'builtin:claude';
  useEffect(() => {
    if (!isBlank) return undefined;
    let isGone = false;
    void readyFlows(tr, language, agentRef, names, workflow.projectId).then((all) => { if (!isGone) setReady(all); });
    return () => { isGone = true; };
  }, [isBlank, language, agentRef, workflow.projectId]);
  const take = ({ draft }: ReadyFlow): void => {
    flow.edit(docOf(draft));
    setOpenId(null);
    void flow.flush();
    focusOn(TRIGGER);
  };

  // ---- the page itself ----

  useUnsavedEdits(flow.state !== 'saved');
  const leave = async (): Promise<boolean> => {
    if (await flow.flush() || !flow.isChanged()) return true;
    if (!await confirm({
      title: tr('Odrzucić niezapisane zmiany?'), message: tr('Zmiany w tej automatyzacji nie zostały zapisane.'), confirmLabel: tr('Odrzuć zmiany'), tone: 'danger',
    })) return false;
    flow.drop();
    return true;
  };
  const close = async (): Promise<void> => { if (await leave()) onClose(); };
  useImperativeHandle(ref, () => ({ leave }));
  const known = useRef(onSaved);
  known.current = onSaved;
  useEffect(() => { if (base.id) known.current(base.id); }, [base.id]);
  // Removed elsewhere.
  const wasThere = useRef(live !== undefined);
  useEffect(() => {
    if (live) { wasThere.current = true; return; }
    if (!wasThere.current) return;
    flow.drop();
    toast({ tone: 'danger', text: tr('Tej automatyzacji już nie ma.') });
    onClose();
  }, [live]);

  const [draftName, setDraftName] = useState<string | null>(null);
  const name = doc.name.trim() || suggestedName(steps) || tr('Nowa automatyzacja');
  const rename = (isKept: boolean): void => {
    if (isKept && draftName !== null && draftName.trim() !== doc.name) flow.edit({ name: draftName.trim() });
    setDraftName(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.target as HTMLElement).closest('input, textarea') || !page.current?.contains(e.target as Node)) return;
    const key = e.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    e.preventDefault();
    e.stopPropagation();
    if (key === 'y' || e.shiftKey) flow.redo();
    else flow.undo();
  };

  // ---- what stands on the nodes ----

  const refs = useMemo(() => [...new Set(allSteps(steps).flatMap(({ step }) => (step.kind === 'prompt' && step.target.kind === 'agent' && step.target.agentRef ? [step.target.agentRef] : [])))], [steps]);
  const nameOf = useAgentNames(refs, true);
  useAgentLooks(refs.map((one) => ({ agentRef: one })));
  const directory = useDirectory();
  const trigger = useTriggerState(flow, routines);
  const triggerText = (): NodeText => {
    const off = trigger.startsItself && !trigger.isOn ? ` \u00b7 ${tr('Wyłączona')}` : '';
    if (trigger.clock) return { who: tr('O porze') + off, text: describeSchedule(trigger.clock.schedule, tr, language) };
    if (doc.trigger === 'wait') return { who: tr('Po zdarzeniu') + off, text: doc.waitName || tr('Podaj nazwę zdarzenia.'), isHint: !doc.waitName };
    if (doc.trigger === 'routine') return { who: tr('Po innej automatyzacji') + off, text: doc.routineId ? routines.find(({ id }) => id === doc.routineId)?.name ?? tr('Usunięta automatyzacja') : tr('Wybierz automatyzację.'), isHint: !doc.routineId };
    const asked = startVariables(steps, doc.inputs, base.inputs);
    return { who: tr('Ręcznie'), text: asked.length > 0 ? tr('Zapyta o: {names}', { names: asked.join(', ') }) : tr('Rusza, gdy naciśniesz przycisk.') };
  };

  /** The buttons are drawn only when their look changes, so they reach what is there when they are pressed. */
  const desk = useRef({ start, tryOne, goOn, open, fold });
  desk.current = { start, tryOne, goOn, open, fold };
  const onOpen = useCallback((id: string) => desk.current.open(id), []);
  const onFold = useCallback(() => desk.current.fold(), []);

  const runAction: NodeAction = openRun
    ? { label: tr('Zatrzymaj'), icon: 'stop', testId: 'flow-stop', onClick: () => void cancelRun(openRun.runId) }
    : { label: tr('Uruchom'), icon: 'play', testId: 'flow-start', isPrimary: true, isBusy: busy === TRIGGER, onClick: () => void desk.current.start() };
  const stepAction = (id: string): NodeAction | null => {
    const step = pathOf(steps, id) && allSteps(steps).find((one) => one.step.id === id)?.step;
    if (!step) return null;
    if (states.get(id)?.isAsking) return { label: tr('Odpowiedz'), icon: 'chevron-right', testId: `flow-answer-${id}`, onClick: () => desk.current.open(id) };
    if (failed === id) return { label: tr('Ponów od tego kroku'), icon: 'refresh', testId: `flow-retry-${id}`, isBusy: busy === id, isOff: openRun !== undefined, onClick: () => void desk.current.goOn() };
    return canTry(step) ? { label: tr('Uruchom krok'), icon: 'play', testId: `flow-try-${id}`, isBusy: busy === id, isOff: openRun !== undefined, onClick: () => void desk.current.tryOne(id) } : null;
  };

  /** The form of a node, the same on the canvas and beside the list. */
  const formOf = (id: string): ReactNode => {
    if (id === TRIGGER) return <TriggerForm flow={flow} routines={routines} errorOf={errorOf} />;
    const path = pathOf(steps, id);
    const step = path && stepAt(steps, path);
    if (!step) return null;
    const state = states.get(id);
    const action = stepAction(id);
    return (
      <>
        {shown && state && <StepResult run={shown} step={step} state={state} onRetry={failed === id && !openRun ? () => void goOn() : undefined} isRetrying={busy === id} />}
        <StepForm key={id} step={step} agents={agents} whoError={errorOf('who', id)} whatError={errorOf('what', id)} onChange={(next) => flow.changeStep(next)} onRemove={() => remove(id)}>
          {action && !state?.isAsking && canTry(step) && <Button iconRight="play" loading={busy === id} disabled={openRun !== undefined} testId={`workflow-try-${id}`} onClick={() => void tryOne(id)}>{tr('Uruchom krok')}</Button>}
        </StepForm>
      </>
    );
  };

  const layout = useMemo(() => flowLayout(steps, doc.layout), [steps, doc.layout]);
  const renderNode = ({ id, h, step }: FlowNodePlace, isCurrent: boolean): ReactNode => {
    let content: NodeText;
    if (!step) content = triggerText();
    else {
      content = textOfStep(step, tr);
      if (step.kind === 'prompt') {
        const { target } = step;
        const profile = target.kind === 'cell' ? profiles.find((one) => one.id === target.profileId) : undefined;
        content = target.kind === 'agent'
          ? { ...content, isMono: false, who: target.agentRef ? nameOf(target.agentRef) : tr('Wybierz agenta'), agent: findAgent(target.agentRef, directory) ?? goneAgent(target.agentRef, undefined, settings) }
          : { ...content, isMono: false, who: profile ? inTerminal(profile.name, tr) : tr('Usunięty profil') };
      }
    }
    const state = states.get(id);
    return (
      <FlowNodeMemo
        key={id}
        id={id}
        height={h}
        name={step ? nameOfStep(step, tr) : tr('Start')}
        icon={step ? STEP_KINDS[step.kind].icon : 'bolt'}
        content={content}
        state={state}
        failure={state?.status === 'failed' ? tr('Nie udało się. Otwórz, aby zobaczyć dlaczego.') : null}
        action={step ? stepAction(id) : runAction}
        isCurrent={isCurrent}
        onOpen={onOpen}
        onClose={onFold}
      >
        {openId === id ? formOf(id) : null}
      </FlowNodeMemo>
    );
  };

  const isUnsaved = flow.state === 'open' || flow.state === 'failed';
  const said = [trigger.startsItself && tr(trigger.isOn ? 'Włączona' : 'Wyłączona'), flow.state === 'saving' ? tr('Zapisuję...') : flow.state === 'saved' && base !== workflow && tr('Zapisano')].filter(Boolean).join(' \u00b7 ');
  const more: MenuItem[] = base.id === '' ? [] : [
    ...(base.version > 1 ? [{ id: 'versions', label: tr('Starsze wersje'), icon: 'history', testId: 'flow-versions', onSelect: () => setDialog({ kind: 'versions', workflow: base }) } satisfies MenuItem] : []),
    { id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'flow-duplicate', onSelect: () => void duplicateWorkflow(base).then((isDone) => { if (isDone) toast({ tone: 'neutral', text: tr('Kopia jest na liście automatyzacji.') }); }) },
    { separator: true },
    {
      id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'flow-remove', onSelect: () => void removeWorkflow({ id: base.id, name }).then((isGone) => {
        if (!isGone) return;
        wasThere.current = false;
        flow.drop();
        if (trigger.clock) void removeRoutine(trigger.clock.id);
        onClose();
      }),
    },
  ];

  return (
    <section ref={page} className="flow-page" data-testid="flow-page" data-view={view} aria-label={name} onKeyDown={onKeyDown}>
      <WorkHead
        mark="workflows"
        path={[
          { label: tr('Automatyzacje'), onClick: () => void close(), stays: true, testId: 'flow-back' },
          ...(draftName === null ? [{ label: name, onClick: () => setDraftName(doc.name), ariaLabel: tr('Zmień nazwę: {name}', { name }), testId: 'flow-rename' }] : []),
        ]}
        detail={draftName !== null && (
          <Input
            size="sm"
            value={draftName}
            maxLength={120}
            placeholder={suggestedName(steps)}
            autoFocus
            aria-label={tr('Nazwa')}
            data-ui-own-escape=""
            testId="workflow-name"
            onChange={setDraftName}
            onBlur={() => rename(true)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); rename(e.key === 'Enter'); } }}
          />
        )}
        state={said || undefined}
        action={openRun
          ? { label: tr('Zatrzymaj'), icon: 'stop', testId: 'workflow-stop', onClick: () => void cancelRun(openRun.runId) }
          : { label: tr('Uruchom'), icon: 'play', primary: view === 'list', loading: busy === TRIGGER, testId: 'workflow-run', onClick: () => void start() }}
        more={more}
        moreTestId="flow-more"
      >
        {isUnsaved && <Button size="sm" variant="ghost" icon="warning" testId="flow-unsaved" onClick={() => void flow.ready()}>{tr('Niezapisane: pokaż, czego brakuje')}</Button>}
        <SegmentedControl<View>
          className="flow-page__views"
          size="sm"
          tabs
          value={view}
          ariaLabel={tr('Widok')}
          options={[{ value: 'canvas', label: tr('Kanwa'), testId: 'flow-view-canvas' }, { value: 'list', label: tr('Lista'), testId: 'flow-view-list' }]}
          onChange={(next) => { chosenView = next; setChoice(next); }}
        />
        <ActionButton variant="ghost" collapses action={{ label: tr('Uruchomienia'), icon: 'history', testId: 'flow-runs-open', onClick: () => setDrawer(!hasDrawer) }} />
      </WorkHead>
      {problem && !problem.field && <div className="flow-page__problem"><Callout tone="danger" testId="workflow-error">{errorText(problem.error)}</Callout></div>}
      <div className="flow-page__body">
        {view === 'canvas' ? (
          <FlowCanvas
            ref={canvas}
            tree={doc}
            layout={layout}
            states={states}
            currentId={currentId === TRIGGER || pathOf(steps, currentId) ? currentId : TRIGGER}
            openId={openId}
            renderNode={renderNode}
            onCurrent={setCurrentId}
            onClose={fold}
            onMove={move}
            onPlace={(tree) => flow.editTree(() => tree)}
            onRemove={remove}
            onAdd={addMenu}
            onTidy={Object.keys(doc.layout).length > 0 ? () => flow.edit({ layout: {} }) : undefined}
            onUndo={flow.canUndo ? flow.undo : undefined}
            onRedo={flow.canRedo ? flow.redo : undefined}
          >
            {shown && (
              <div className="flow-shown" data-testid="flow-shown">
                <RunState look={workflowRunLook(shown)} status={shown.status} />
                <span className="flow-shown__time">{[shown.onlyStep !== undefined && tr('Tylko ten krok'), runTime(shown.startedAt, language)].filter(Boolean).join(' \u00b7 ')}</span>
                {!openRun && <IconButton icon="close" size="xs" label={tr('Ukryj stan uruchomienia')} testId="flow-shown-hide" onClick={() => setShownId(null)} />}
              </div>
            )}
            {isBlank && ready.length > 0 && (
              <div className="flow-ready" role="group" aria-label={tr('Zacznij od gotowego')} data-testid="flow-ready">
                <span className="flow-ready__words">{tr('Albo zacznij od gotowego')}</span>
                {ready.map((one) => <Button key={one.id} size="sm" testId={`flow-ready-${one.id}`} onClick={() => take(one)}>{one.title}</Button>)}
              </div>
            )}
          </FlowCanvas>
        ) : (
          <WorkflowEditor flow={flow} states={states} selectedId={selectedId} onSelect={(id) => { setOpenId(id); setCurrentId(id); }} onAdd={addMenu} head={<TriggerForm flow={flow} routines={routines} errorOf={errorOf} />}>
            {selectedId === null ? null : formOf(selectedId)}
          </WorkflowEditor>
        )}
        {hasDrawer && <RunsDrawer runs={runs} shownId={shownId} onShow={setShownId} onClose={() => setDrawer(false)} />}
      </div>
      {dialog?.kind === 'run' && <VariablesDialog workflow={dialog.workflow} onStart={(vars) => started(startWorkflow(dialog.workflow.id, vars))} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'try' && <VariablesDialog key={dialog.workflow.inputs.join()} workflow={dialog.workflow} onStart={(vars) => started(attempt(dialog.workflow, dialog.stepId, vars))} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'versions' && <VersionsDialog workflow={dialog.workflow} onClose={() => setDialog(null)} />}
    </section>
  );
}
