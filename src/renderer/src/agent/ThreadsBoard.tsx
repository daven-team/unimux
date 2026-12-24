/** The "Wątki" page: every chat thread, CLI cell and waiting workflow run by what it needs from the user. Reached only through `import()` (panelRegistry.tsx). */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { cellLabel } from '../../../shared/agentWork';
import type { ChatThread } from '../../../shared/chat';
import { threadIdOf } from '../../../shared/conductor';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { getProfile } from '../../../shared/state';
import type { AppState } from '../../../shared/types';
import { needsYou, waitAge, waitText, waitTone, type WaitMark } from '../../../shared/waiting';
import { ProviderIcon } from '../components/ProviderIcons';
import { errorText, tr as say, useI18n } from '../i18n';
import { questionText, useMcpDialogs } from '../mcpDialogs';
import { useWaitingRuns } from '../routines/approvals';
import { openWorkflowRun } from '../routines/openRuns';
import { StopAllAgentsButton } from '../routines/StopAllAgents';
import { setAppMode } from '../shell/appModeActions';
import { toast, useStore } from '../store';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { cx } from '../ui/cx';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';
import { Item } from '../ui/Item';
import { PanelList } from '../ui/Panel';
import { revealWaiting, useWaitClock } from '../waiting';
import { AgentAvatar } from './AgentAvatar';
import { agentStatus, type AgentStatus } from './agentDirectory';
import { openThread, useAgent } from './agentUi';
import { boardSections, heldState, type BoardCell, type BoardSection, type HeldState, type WaitingRun } from './boardSections';
import { failText } from './chatText';
import { threadCostText } from './costText';
import { initThreadIndex, useThreads } from './threadIndex';
import { StatusMark, UnreadBadge, useThreadTitle } from './threadMarks';
import { chatWire } from './wire';
import './threadsBoard.css';

const LABELS: Record<BoardSection, MessageKey> = {
  needsYou: 'Potrzebuje Ciebie', working: 'Pracuje', waiting: 'Czeka', unread: 'Nieprzeczytane', done: 'Zakończone',
};
const COLUMNS: readonly BoardSection[] = ['needsYou', 'working', 'waiting', 'unread'];

type Held = Readonly<Record<string, HeldState>>;

/** What the loaded models add to the index. A model that is not loaded says nothing, and none is loaded for this. */
function useHeldStates(threads: readonly ChatThread[]): Held {
  // Every store, as a model may be on its way while the board opens.
  const stores = useMemo(() => threads.map(({ id }) => ({ id, store: chatWire().store(id) })), [threads]);
  const subscribe = useCallback((listener: () => void) => {
    const offs = stores.map(({ store }) => store.subscribe(listener));
    return () => { for (const off of offs) off(); };
  }, [stores]);
  // A string stays the same while text streams, so only a real change draws the board again.
  const states = useSyncExternalStore(subscribe, () => JSON.stringify(
    stores.filter(({ store }) => store.get().version > 0).map(({ id, store }) => [id, heldState(store.get())]),
  ));
  return useMemo(() => Object.fromEntries(JSON.parse(states) as [string, HeldState][]), [states]);
}

/** A cell with what its row shows. */
interface ShownCell extends BoardCell {
  provider: ProviderId;
  place: string;
}

function useBoardCells(): ShownCell[] {
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const statuses = useStore((st) => st.ui.statuses);
  const waits = useStore((st) => st.ui.waits);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  return projects.flatMap((project) => project.tabs.flatMap((tab) => tab.cells.map((cell) => {
    const profile = getProfile({ profiles } as AppState, cell.profileId);
    const wait: WaitMark | undefined = waits[cell.id];
    return {
      cellId: cell.id,
      projectId: project.id,
      tabId: tab.id,
      title: cellLabel(cell, sessionTitles, profile.name),
      agent: !cell.ssh && profile.cli !== 'shell',
      status: statuses[cell.id],
      wait,
      queued: cell.promptQueue?.items.length ?? 0,
      updatedAt: wait?.since ?? 0,
      provider: profile.cli,
      place: `${tab.name} · ${project.name}`,
    };
  })));
}

/** What the agents of chats ask in the dialogs of this window, like whether they may show a file; by thread, the oldest question. */
function useQuestions(): ReadonlyMap<string, string> {
  const { tr } = useI18n();
  const dialogs = useMcpDialogs();
  return useMemo(() => new Map(dialogs.flatMap((dialog): [string, string][] => {
    const threadId = threadIdOf(dialog.cell);
    return threadId === null ? [] : [[threadId, questionText(dialog, tr)]];
  }).reverse()), [dialogs, tr]);
}

/** Reads the thread index, also when Agent mode was not opened yet; true once it was read or could not be. */
function useIsIndexRead(): boolean {
  const [isRead, setRead] = useState(false);
  useEffect(() => {
    initThreadIndex()
      .catch((e: unknown) => toast(say('Nie udało się wczytać wątków: {error}', { error: errorText(e instanceof Error ? e.message : String(e)) }), 'error'))
      .finally(() => setRead(true));
  }, []);
  return isRead;
}

function Age({ at, now }: { at: number; now: number }) {
  const { tr, language } = useI18n();
  if (at <= 0) return null;
  const age = waitAge(at, now);
  return <span title={new Date(at).toLocaleString(language)}>{tr(age.key, age.params)}</span>;
}

interface RowProps {
  testId: string;
  media: ReactNode;
  title: string;
  /** Why it is in its section, when the section alone does not say it. */
  reason: ReactNode;
  place: string;
  cost?: string | null;
  meta: ReactNode;
  onOpen: () => void;
}

function Row({ testId, media, title, reason, place, cost, meta, onOpen }: RowProps) {
  return (
    <Item
      className="board-entry"
      testId={testId}
      media={media}
      title={<span title={title}>{title}</span>}
      description={(
        <>
          {reason}
          <span className="board-entry__place" title={place}>{place}</span>
        </>
      )}
      meta={(
        <span className="board-entry__side">
          <span className="board-entry__marks">{meta}</span>
          {cost && <span className="board-entry__cost">{cost}</span>}
        </span>
      )}
      onClick={onOpen}
    />
  );
}

const Reason = ({ tone, children }: { tone?: 'attention' | 'error'; children: ReactNode }) => (
  <span className={cx('board-entry__reason', tone && `board-entry__reason--${tone}`)}>{children}</span>
);

/** `question`: what its agent asks in a dialog of this window. */
function ThreadRow({ thread, held, question, now }: { thread: ChatThread; held: HeldState | undefined; question: string | undefined; now: number }) {
  const { tr, language } = useI18n();
  const title = useThreadTitle()(thread);
  const agent = useAgent(thread.agentRef, thread.provider);
  const project = useStore((st) => st.s.projects.find((p) => p.id === thread.projectId)?.name ?? '');
  const shown = agentStatus([thread]);
  const failed = shown === 'idle' ? held?.failed : undefined;
  const wait = shown === 'idle' && !held?.limited ? held?.wait : undefined;
  const status = failed ? 'error' : wait ? 'needsYou' : shown;
  let reason: ReactNode = null;
  if (question) reason = <Reason tone="attention">{question}</Reason>;
  else if (failed) reason = <Reason tone="error">{tr(failText(failed))}</Reason>;
  else if (thread.openQuestions) reason = <Reason tone="attention">{tr('Pytanie czeka na odpowiedź')}</Reason>;
  else if (wait) reason = <Reason tone="attention">{tr(wait)}</Reason>;
  else if (status === 'idle' && held?.limited) reason = <Reason tone="error">{tr('Osiągnięto limit użycia')}</Reason>;
  else if (status === 'idle' && held && held.queued > 0) reason = <Reason>{tr('W kolejce ({count})', { count: held.queued })}</Reason>;
  return (
    <Row
      testId={`board-entry-thread-${thread.id}`}
      media={<AgentAvatar agent={agent} />}
      title={title}
      reason={reason}
      place={`${agent.name} · ${project}`}
      cost={threadCostText(thread, language)}
      meta={<><StatusMark status={status} /><UnreadBadge count={thread.unread} /><Age at={thread.updatedAt} now={now} /></>}
      onOpen={() => { setAppMode('agent'); openThread(thread.id); }}
    />
  );
}

function cellStatus(section: BoardSection, wait: WaitMark | undefined): AgentStatus {
  if (section === 'working') return 'working';
  if (section !== 'needsYou' || !wait) return 'idle';
  return waitTone(wait.kind) === 'attention' ? 'needsYou' : 'error';
}

function CellRow({ cell, section, now }: { cell: ShownCell; section: BoardSection; now: number }) {
  const { tr } = useI18n();
  const { cellId, title, provider, place, wait, queued, updatedAt } = cell;
  let reason: ReactNode = null;
  // A finished turn is what the section says already.
  if (section !== 'working' && wait && wait.kind !== 'done' && (section === 'needsYou' || needsYou(wait) || wait.kind === 'limit')) {
    const { key, params } = waitText(wait);
    const tone = waitTone(wait.kind);
    reason = <Reason tone={tone === 'done' ? undefined : tone}>{tr(key, params)}</Reason>;
  } else if (section === 'waiting') {
    reason = <Reason>{tr('W kolejce ({count})', { count: queued })}</Reason>;
  }
  return (
    <Row
      testId={`board-entry-cell-${cellId}`}
      media={<span className="board-entry__cell"><ProviderIcon provider={provider} /></span>}
      title={title}
      reason={reason}
      place={`${tr('Komórka CLI')} · ${place}`}
      meta={<><StatusMark status={cellStatus(section, wait)} /><Age at={updatedAt} now={now} /></>}
      onOpen={() => { setAppMode('cli'); revealWaiting(cellId); }}
    />
  );
}

/** A workflow run that waits for an approval. Its page has the whole question and the buttons: nothing is decided here. */
function RunRow({ run, now }: { run: WaitingRun; now: number }) {
  const { tr } = useI18n();
  const project = useStore((st) => st.s.projects.find((p) => p.id === run.projectId)?.name ?? '');
  return (
    <Row
      testId={`board-entry-run-${run.runId}`}
      media={<Icon name="workflows" />}
      title={run.title}
      reason={run.question && <Reason tone="attention">{run.question}</Reason>}
      place={`${tr('Przepływ pracy')} · ${project}`}
      meta={<><StatusMark status="needsYou" /><Age at={run.at} now={now} /></>}
      onOpen={() => openWorkflowRun(run)}
    />
  );
}

function Count({ label, count }: { label: string; count: number }) {
  if (count === 0) return null;
  const text = `${label}: ${count}`;
  return <Badge role="img" aria-label={text} title={text}>{count}</Badge>;
}

export function ThreadsBoard() {
  const { tr } = useI18n();
  const isRead = useIsIndexRead();
  const now = useWaitClock(true);
  const projects = useStore((st) => st.s.projects);
  const all = useThreads();
  const questions = useQuestions();
  // A thread of a removed project cannot be opened. One whose agent asks in a dialog waits for the user as well.
  const threads = useMemo(() => (
    all.filter((t) => projects.some((p) => p.id === t.projectId)).map((t) => (questions.has(t.id) ? { ...t, needsYou: true } : t))
  ), [all, projects, questions]);
  const cells = useBoardCells();
  const runs = useWaitingRuns();
  const held = useHeldStates(threads);
  const [isDoneOpen, setDoneOpen] = useState(false);
  const sections = boardSections({ threads, cells, runs, now, held });
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const cellsById = new Map(cells.map((cell) => [cell.cellId, cell]));

  const entriesOf = (section: BoardSection) => (sections[section].length === 0
    ? isRead && <EmptyState description={tr('Nic tu nie ma')} />
    : (
      <PanelList ariaLabel={tr(LABELS[section])}>
        {sections[section].map((entry) => {
          if (entry.kind === 'thread') return <ThreadRow key={entry.threadId} thread={threadsById.get(entry.threadId)!} held={held[entry.threadId]} question={questions.get(entry.threadId)} now={now} />;
          if (entry.kind === 'run') return <RunRow key={entry.run.runId} run={entry.run} now={now} />;
          return <CellRow key={entry.cellId} cell={cellsById.get(entry.cellId)!} section={section} now={now} />;
        })}
      </PanelList>
    ));

  return (
    <div className="board-page" data-testid="threads-board" aria-busy={!isRead}>
      <div className="board-head">
        <h1 className="board-title">{tr('Wątki')}</h1>
        <StopAllAgentsButton />
      </div>
      <div className="board-columns">
        {COLUMNS.map((section) => (
          <section key={section} className={cx('board-section', `board-section--${section}`)} data-testid={`board-section-${section}`}>
            <div className="board-section__head">
              <h2 className="board-section__title">{tr(LABELS[section])}</h2>
              <Count label={tr(LABELS[section])} count={sections[section].length} />
            </div>
            {entriesOf(section)}
          </section>
        ))}
      </div>
      <section className="board-section board-section--done" data-testid="board-section-done">
        <div className="board-section__head">
          <h2 className="board-section__title">
            <Button variant="ghost" size="sm" testId="board-done-toggle" icon={isDoneOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isDoneOpen} onClick={() => setDoneOpen(!isDoneOpen)}>
              {tr(LABELS.done)}
            </Button>
          </h2>
          <Count label={tr(LABELS.done)} count={sections.done.length} />
        </div>
        {isDoneOpen && entriesOf('done')}
      </section>
    </div>
  );
}
