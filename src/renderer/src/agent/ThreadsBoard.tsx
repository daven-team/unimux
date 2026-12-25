/** The "Wątki" page: every chat thread, CLI cell and waiting workflow run by what it needs from the user. Reached only through `import()` (panelRegistry.tsx). */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ChatThread } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { markOf, wordOf, type AppState } from '../../../shared/stateMarks';
import { needsYou, waitAge, waitState, waitText, waitTone } from '../../../shared/waiting';
import { useAgentLooks } from '../catalog/agentLooks';
import { ProviderIcon } from '../components/ProviderIcons';
import { StatusMark as StateMark } from '../components/StatusMark';
import { errorText, tr as say, useI18n } from '../i18n';
import { openWorkflowRun } from '../routines/openRuns';
import { StopAllAgentsButton } from '../routines/StopAllAgents';
import { setAppMode } from '../shell/appModeActions';
import { toast, useStore } from '../store';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { openMenu } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';
import { Item } from '../ui/Item';
import { PanelList } from '../ui/Panel';
import type { MenuItem } from '../ui/types';
import { revealWaiting, useWaitClock } from '../waiting';
import { AgentAvatar } from './AgentAvatar';
import { agentStatus, moodOf } from './agentDirectory';
import { openThread, useAgent } from './agentUi';
import { useBoardFeed, type ShownCell } from './boardFeed';
import { boardSections, heldState, type BoardSection, type HeldState, type WaitingRun } from './boardSections';
import { failText } from './chatText';
import { threadCostText } from './costText';
import { CUT_OFF } from './nextStep';
import { initThreadIndex } from './threadIndex';
import { StatusMark, UnreadBadge, useThreadTitle } from './threadMarks';
import { archiveItem } from './threadMenu';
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
  menu?: readonly MenuItem[];
}

function Row({ testId, media, title, reason, place, cost, meta, onOpen, menu }: RowProps) {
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
      onContextMenu={menu && ((e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, menu);
      })}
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
  const { standstill } = thread;
  const known = thread.unseenFailure ?? (thread.status === 'error' ? thread.failure : undefined) ?? held?.failed;
  const isAtRest = shown !== 'needsYou' && shown !== 'working';
  // An error of an earlier build has no kind.
  const failed = shown === 'error' ? known ?? 'provider' : isAtRest ? known : undefined;
  const isLimited = held?.limited || standstill === 'limit';
  let wait: MessageKey | undefined;
  if (isAtRest && standstill === 'cut-off') wait = CUT_OFF;
  else if (isAtRest && standstill === 'queue') wait = held?.wait ?? 'Kolejka czeka na Ciebie';
  const status = failed ? failed === 'limit' ? 'limit' : 'error' : wait ? shown === 'cutOff' ? 'cutOff' : 'needsYou' : isAtRest && isLimited ? 'limit' : shown;
  let reason: ReactNode = null;
  if (question) reason = <Reason tone="attention">{question}</Reason>;
  else if (failed) reason = <Reason tone={failed === 'limit' ? undefined : 'error'}>{tr(failText(failed))}</Reason>;
  else if (thread.openQuestions) reason = <Reason tone="attention">{tr('Pytanie czeka na odpowiedź')}</Reason>;
  else if (thread.status === 'needsYou') reason = <Reason tone="attention">{tr('Agent czeka na Twoją odpowiedź')}</Reason>;
  else if (wait) reason = <Reason tone="attention">{tr(wait)}</Reason>;
  else if (status === 'limit') reason = <Reason>{tr('Osiągnięto limit użycia')}</Reason>;
  else if (status === 'idle' && held && held.queued > 0) reason = <Reason>{tr('W kolejce ({count})', { count: held.queued })}</Reason>;
  return (
    <Row
      testId={`board-entry-thread-${thread.id}`}
      media={<AgentAvatar agent={agent} mood={moodOf([thread], agent, status)} />}
      title={title}
      reason={reason}
      place={`${agent.name} · ${project}`}
      cost={threadCostText(thread, language)}
      meta={<><StatusMark status={status} threads={[thread]} isSaid={reason !== null} /><UnreadBadge count={thread.unread} /><Age at={thread.updatedAt} now={now} /></>}
      onOpen={() => { setAppMode('agent'); openThread(thread.id); }}
      menu={[archiveItem(thread)]}
    />
  );
}

function CellRow({ cell, section, now }: { cell: ShownCell; section: BoardSection; now: number }) {
  const { tr } = useI18n();
  const { cellId, title, provider, place, wait, queued, updatedAt } = cell;
  let reason: ReactNode = null;
  let state: AppState = section === 'working' ? 'working' : 'rest';
  // A finished turn is what the section says already.
  if (section !== 'working' && wait && wait.kind !== 'done' && (section === 'needsYou' || needsYou(wait) || wait.kind === 'limit')) {
    const { key, params } = waitText(wait);
    const tone = waitTone(wait.kind);
    reason = <Reason tone={tone === 'attention' || tone === 'error' ? tone : undefined}>{tr(key, params)}</Reason>;
    if (tone !== 'done') state = waitState(wait.kind);
  } else if (section === 'waiting') {
    reason = <Reason>{tr('W kolejce ({count})', { count: queued })}</Reason>;
  }
  const [mark, word] = [markOf(state, 'cell'), wordOf(state)];
  return (
    <Row
      testId={`board-entry-cell-${cellId}`}
      media={<span className="board-entry__cell"><ProviderIcon provider={provider} /></span>}
      title={title}
      reason={reason}
      place={`${tr('Komórka CLI')} · ${place}`}
      meta={<>{mark && <StateMark kind={mark} label={reason === null && word ? tr(word.key) : undefined} />}<Age at={updatedAt} now={now} /></>}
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
  const { threads, cells, runs, questions } = useBoardFeed();
  const held = useHeldStates(threads);
  const [isDoneOpen, setDoneOpen] = useState(false);
  useAgentLooks(threads);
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
