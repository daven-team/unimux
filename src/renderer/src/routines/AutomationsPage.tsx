/** The page of what runs by itself (rail page `workflows`, a lazy chunk): the tasks with a clock and the flows with steps in one list. */
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { Routine } from '../../../shared/routines';
import type { Workflow } from '../../../shared/workflows';
import { createProject } from '../actions';
import { freeTitle } from '../catalog/agentForm';
import { useAgentNames } from '../catalog/useAgentNames';
import { tr as trNow, useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { Button, IconButton, openMenuAt, useConfirm } from '../ui';
import { PageFrame, type PageState } from '../ui/PageFrame';
import type { MenuItem } from '../ui/types';
import { useWaitClock } from '../waitClock';
import { inTerminal, useAgents, usualAgent } from './agentChoice';
import { AskDialog, VariablesDialog, VersionsDialog } from './AutomationDialogs';
import { settleRequests, useAskDraft, useAutomationRequests } from './automationRequests';
import { StepsRow, TaskRow } from './AutomationRow';
import { groupAutomations, someStart, useAutomations, waitsForUser, WAKES, wakesWith, type Automation } from './automations';
import { FlowArt } from './FlowArt';
import { forgetWanted, useWantedRoutine, useWantedRun, useWantsNew } from './openRuns';
import { AskForm, RequestRows } from './RequestRows';
import { RoutineEditor } from './RoutineEditor';
import { endPause, routineOf, setRoutineEnabled, setRoutinesOn, useAllPaused, useRoutinesOn } from './routineActions';
import { useOpenWaits, WaitsList } from './WaitsList';
import { WakesNote } from './WakesNote';
import { newWorkflow, saveWorkflow, startWorkflow } from './workflowActions';
import { WorkflowEditor } from './WorkflowEditor';
import { triggerParts } from './workflowForm';
import './automations.css';

type OpenDialog =
  | { kind: 'ask' }
  | { kind: 'task'; routine: Routine | null }
  | { kind: 'steps' | 'run' | 'versions'; workflow: Workflow };

export function AutomationsPage() {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  const isOn = useRoutinesOn();
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const activeId = useStore((st) => st.s.activeProjectId);
  // One of the list, also when the active one was just removed.
  const projectId = projects.some(({ id }) => id === activeId) ? activeId : projects[0]?.id ?? null;
  const now = useWaitClock(true);
  const { items, routines, workflows, runs, failed, runsFailed, reload } = useAutomations(new Date(now).toDateString());
  const waits = useOpenWaits();
  const requests = useAutomationRequests();
  const agents = useAgents(projectId ?? '');
  const nameOf = useAgentNames(routines.flatMap(({ target }) => (target.kind === 'agent' ? target.agentRef : [])), true);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const closeDialog = () => setDialog(null);
  useEffect(() => { if (items) settleRequests(items.map(({ id }) => id)); }, [items, requests]);
  /** For screen readers: the region is always there, only its words change. */
  const [said, setSaid] = useState('');

  // ---- which rows are open, and what stands first ----

  const [open, setOpen] = useState<Readonly<Record<string, boolean>>>({});
  const show = (id: string, isShown = true) => setOpen((all) => ({ ...all, [id]: isShown }));
  const waiting = useMemo(() => runs?.filter(waitsForUser) ?? [], [runs]);
  /** What waited since the page was opened keeps its place after the answer: a row does not run away from under the hand. */
  const [waited, setWaited] = useState<ReadonlySet<string>>(new Set());
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const fresh = waiting.filter(({ runId }) => !seen.current.has(runId));
    if (fresh.length === 0) return;
    for (const { runId } of fresh) seen.current.add(runId);
    setWaited((all) => new Set([...all, ...fresh.map(({ workflowId }) => workflowId)]));
    setOpen((all) => ({ ...all, ...Object.fromEntries(fresh.map(({ workflowId }) => [workflowId, true])) }));
  }, [waiting]);
  const first = useMemo(() => new Set([...waited, ...waiting.map(({ workflowId }) => workflowId)]), [waited, waiting]);
  const groups = useMemo(() => groupAutomations(items ?? [], first, projectId, projects.map(({ id }) => id)), [items, first, projectId, projects]);

  // ---- what a notification or another page asks for ----

  const wantedRoutine = useWantedRoutine();
  const wantedRun = useWantedRun();
  const wantsNew = useWantsNew();
  const wantedId = wantedRoutine ?? wantedRun?.workflowId ?? null;
  const hasNothing = items?.length === 0 && requests.length === 0 && !waits?.length;
  // Something came while the user was writing: the field stays under the hand until the words are sent or gone.
  const draft = useAskDraft();
  const wasEmpty = useRef(false);
  const isKept = wasEmpty.current && draft.trim() !== '' && requests.length === 0 && wantedId === null;
  const isEmpty = hasNothing || isKept;
  useEffect(() => {
    if (wantsNew && items) {
      if (!isEmpty && projectId) setDialog({ kind: 'ask' });
      forgetWanted();
      return;
    }
    if (wantedId === null || !items) return;
    const isGone = !items.some(({ id }) => id === wantedId);
    const isRunGone = wantedRun?.runId !== undefined && runs !== null && !runs.some(({ runId }) => runId === wantedRun.runId);
    if (isGone || isRunGone) {
      toast(trNow(!isGone ? 'Tego uruchomienia już nie ma.' : 'Tej automatyzacji już nie ma.'), 'error');
      forgetWanted();
    }
    if (!isGone) show(wantedId);
  }, [wantedId, wantedRun, wantsNew, items, runs, isEmpty, projectId]);

  // ---- the pause of them all ----

  const startsSome = someStart({ routines, workflows });
  const isTeamPaused = useAllPaused();
  /** The user paused them here, so the line says so also when none starts by itself. */
  const [hasPaused, setHasPaused] = useState(false);
  const isOff = !isOn && (startsSome || hasPaused);
  const isPaused = !!items?.length && (isTeamPaused || isOff);
  function pauseAll(): void {
    setHasPaused(true);
    setRoutinesOn(false);
    moveTo.current = 'resume';
  }
  async function resumeAll(): Promise<void> {
    if (isTeamPaused && !await endPause()) return;
    if (isOff) setRoutinesOn(true);
    setHasPaused(false);
    setSaid(tr('Automatyzacje znów działają.'));
    moveTo.current = 'more';
  }
  const wasPaused = useRef<boolean | null>(null);
  useEffect(() => {
    if (!items) return;
    if (isPaused && wasPaused.current === false) setSaid(tr('Automatyzacje są wstrzymane.'));
    wasPaused.current = isPaused;
  }, [isPaused, items, tr]);

  // ---- where the keyboard goes when its element is gone ----

  const content = useRef<HTMLElement>(null);
  const moveTo = useRef<'resume' | 'more' | null>(null);
  useEffect(() => {
    const target = moveTo.current;
    if (target === null || (target === 'resume') !== isPaused) return;
    moveTo.current = null;
    content.current?.querySelector<HTMLElement>(target === 'resume' ? '.automation-notice--paused button' : '.ui-page__buttons > :last-child')?.focus({ preventScroll: true });
  });
  // The field of the empty page went with it: to what came in its place.
  useEffect(() => {
    if (wasEmpty.current && !isEmpty && document.activeElement === document.body) content.current?.querySelector<HTMLElement>('.automation-request:last-child, .automation__main')?.focus();
    wasEmpty.current = isEmpty;
  }, [isEmpty]);

  // ---- what the user does ----

  const newItems = (starters: readonly MenuItem[], hasField: boolean): MenuItem[] => [
    ...(hasField ? [] : [{ id: 'ask', label: tr('Poproś agenta'), icon: 'agent', testId: 'automation-new-ask', onSelect: () => setDialog({ kind: 'ask' }) } satisfies MenuItem]),
    { id: 'task', label: tr('Ustaw porę samodzielnie'), icon: 'schedule', testId: 'automation-new-task', onSelect: () => setDialog({ kind: 'task', routine: null }) },
    { id: 'steps', label: tr('Ułóż kroki samodzielnie'), icon: 'workflows', testId: 'automation-new-steps', onSelect: () => { if (projectId) setDialog({ kind: 'steps', workflow: newWorkflow(projectId) }); } },
    ...(starters.length > 0 ? [{ separator: true } as const, { header: tr('Na początek') }, ...starters] : []),
  ];
  /** The ready ones load with the menu; without them it has the other ways. */
  async function openNew(button: HTMLElement, hasField: boolean): Promise<void> {
    const starters = await Promise.all([import('../starterGallery/content'), import('../starterGallery/drafts')]).then(([{ STARTER_WORKFLOWS }, { workflowDraft }]) => (
      STARTER_WORKFLOWS.map((item): MenuItem => ({
        id: item.id,
        label: tr(item.title),
        icon: 'workflows',
        testId: `automation-new-${item.id}`,
        onSelect: () => {
          if (!projectId) return;
          const name = freeTitle(tr(item.title), workflows.map((workflow) => workflow.name));
          setDialog({ kind: 'steps', workflow: workflowDraft(item, language, usualAgent(agents) || 'builtin:claude', name, projectId) });
        },
      }))
    ), () => []);
    if (button.isConnected) openMenuAt(button, newItems(starters, hasField), { label: tr('Nowa automatyzacja') });
  }

  async function start(workflow: Workflow, vars: Record<string, string>): Promise<boolean> {
    const hasStarted = await startWorkflow(workflow.id, vars);
    if (hasStarted) show(workflow.id);
    return hasStarted;
  }
  async function run(workflow: Workflow): Promise<void> {
    if (workflow.inputs.length > 0) setDialog({ kind: 'run', workflow });
    else await start(workflow, {});
  }
  /** Of the only one that is paused, while all are: it can start only when they may, so the user hears what that means. */
  async function resume(item: Extract<Automation, { kind: 'task' }>): Promise<void> {
    const wakes = wakesWith(isOn, { routines, workflows }, { id: item.id, startsItself: true });
    if (wakes && !await confirm({ title: tr('Wznowić „{name}”?', { name: item.routine.name }), message: tr(WAKES), confirmLabel: tr('Wznów') })) return;
    if (await setRoutineEnabled(item.routine, true) && wakes) setRoutinesOn(true);
  }

  // ---- the rows ----

  const triggerText = ({ trigger }: Workflow): string => {
    const { kind, name } = triggerParts(trigger);
    if (kind === 'manual') return tr('Ręcznie');
    if (kind === 'wait') return tr('Po zdarzeniu: {name}', { name });
    return tr('Po automatyzacji: {name}', { name: routines.find(({ id }) => id === name)?.name ?? tr('Usunięta automatyzacja') });
  };
  const projectName = (id: string): string => projects.find((p) => p.id === id)?.name ?? tr('Usunięty projekt');
  const row = (item: Automation, isInGroup: boolean) => {
    const { id } = item;
    const shared = {
      place: isInGroup || item.projectId === projectId ? null : projectName(item.projectId),
      isOpen: open[id] ?? first.has(id),
      onToggle: () => show(id, !(open[id] ?? first.has(id))),
      isWanted: wantedId === id && wantedRun?.runId === undefined,
    };
    if (item.kind === 'task') {
      const { target } = item.routine;
      const profile = target.kind === 'cell' ? profiles.find((p) => p.id === target.profileId) : undefined;
      const who = target.kind === 'agent' ? nameOf(target.agentRef) : profile ? inTerminal(profile.name, tr) : tr('Usunięty profil');
      return <TaskRow key={id} {...shared} routine={item.routine} who={who} now={now} isHeld={isPaused} onEdit={() => setDialog({ kind: 'task', routine: routineOf(item.routine) })} onResume={() => void resume(item)} />;
    }
    const { workflow } = item;
    return (
      <StepsRow
        key={id}
        {...shared}
        workflow={workflow}
        trigger={triggerText(workflow)}
        runs={runs?.filter(({ workflowId }) => workflowId === id) ?? null}
        wantedRunId={wantedRun?.workflowId === id ? wantedRun.runId : undefined}
        onRun={() => run(workflow)}
        onEdit={() => setDialog({ kind: 'steps', workflow })}
        onVersions={() => setDialog({ kind: 'versions', workflow })}
      />
    );
  };

  let state: PageState | null = null;
  if (items === null) state = failed ? { kind: 'error', onRetry: reload } : { kind: 'loading' };
  else if (isEmpty) {
    const screen = { title: tr('Niech robi się samo'), behind: <FlowArt /> };
    state = projectId
      ? { kind: 'empty', ...screen, content: <AskForm projectId={projectId} /> }
      : { kind: 'noProject', ...screen, action: { label: tr('Otwórz folder'), icon: 'folder', testId: 'automations-open-folder', onClick: () => void createProject() } };
  }

  const newButton = { icon: 'plus', testId: 'automation-new', onClick: (e: MouseEvent<HTMLButtonElement>) => void openNew(e.currentTarget, false) } as const;
  const controls = () => {
    if (state?.kind === 'empty') return <IconButton icon="plus" size="lg" label={tr('Nowa automatyzacja')} aria-haspopup="menu" testId="automation-new" onClick={(e) => void openNew(e.currentTarget, true)} />;
    // The filled button of the page is then the consent of the run that waits.
    return !state && waiting.length > 0 && projectId ? <Button {...newButton} aria-haspopup="menu">{tr('Nowa automatyzacja')}</Button> : undefined;
  };

  return (
    <>
      <div role="status" className="sr-only" data-testid="automations-status">{said}</div>
      <PageFrame
        ref={content}
        title={tr('Automatyzacje')}
        width="list"
        testId="automations-page"
        state={state}
        controls={controls()}
        primary={projectId && waiting.length === 0 ? { ...newButton, label: tr('Nowa automatyzacja') } : undefined}
        more={isOn && !isTeamPaused && items?.length ? [{ id: 'pause-all', label: tr('Wstrzymaj wszystko'), icon: 'pause', testId: 'automations-pause-all', onSelect: pauseAll }] : undefined}
        moreTestId="automations-more"
      >
        {isPaused && (
          <div className="automation-notice automation-notice--paused" data-testid="automations-paused">
            <span>{tr('Automatyzacje są wstrzymane.')}</span>
            <Button size="sm" testId="automations-resume" onClick={() => void resumeAll()}>{tr('Wznów')}</Button>
            {!isOn && startsSome && <WakesNote testId="automations-paused-wakes" />}
          </div>
        )}
        {runsFailed && (
          <div className="automation-notice" data-testid="automations-runs-failed">
            <span>{tr('Nie udało się wczytać uruchomień.')}</span>
            <Button size="sm" testId="automations-runs-again" onClick={reload}>{tr('Spróbuj ponownie')}</Button>
          </div>
        )}
        <RequestRows onWords={setSaid} />
        {groups.map(({ projectId: groupId, items: inside }) => (
          <section key={groupId ?? ''} className="automation-group">
            {groupId !== null && <h2 className="automation-group__title">{projectName(groupId)}</h2>}
            <ul className="automation-list" aria-label={groupId === null ? tr('Automatyzacje') : projectName(groupId)}>{inside.map((item) => row(item, groupId !== null))}</ul>
          </section>
        ))}
        <WaitsList waits={waits} />
      </PageFrame>
      {dialog?.kind === 'ask' && projectId && <AskDialog projectId={projectId} onClose={closeDialog} />}
      {dialog?.kind === 'task' && <RoutineEditor routine={dialog.routine} onClose={closeDialog} />}
      {dialog?.kind === 'steps' && <WorkflowEditor workflow={dialog.workflow} onSave={saveWorkflow} onClose={closeDialog} />}
      {dialog?.kind === 'run' && <VariablesDialog workflow={dialog.workflow} onStart={(vars) => start(dialog.workflow, vars)} onClose={closeDialog} />}
      {dialog?.kind === 'versions' && <VersionsDialog workflow={dialog.workflow} onClose={closeDialog} />}
    </>
  );
}

export default AutomationsPage;
