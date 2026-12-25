/** One row of the chat: picks the card for what the row holds. */
import { memo, useRef, type JSX } from 'react';
import type { ChatItem } from '../../../../shared/chatEvents';
import type { ProviderId } from '../../../../shared/providers';
import { tr as say, useI18n } from '../../i18n';
import { toast } from '../../store';
import { openMenuAt } from '../../ui/ContextMenu';
import { IconButton } from '../../ui/IconButton';
import { AgentAvatar } from '../AgentAvatar';
import { branchThread, useAgent } from '../agentUi';
import { addQuote, contentOf } from '../composerContent';
import { composerField } from '../composerField';
import { plainAnswer } from '../plainAnswer';
import { ownWords } from '../quotes';
import type { ChatRow, Entry, ThreadModel } from '../threadModel';
import { useThread } from '../threadIndex';
import { chatWire } from '../wire';
import { OutcomeRow, QuestionRow } from './ApprovalCard';
import { AssistantRow } from './AssistantRow';
import { CommandCard } from './CommandCard';
import { ErrorRow } from './ErrorRow';
import { FileChangeCard } from './FileChangeCard';
import { MediaCard } from './MediaCard';
import { NoticeRow } from './NoticeRow';
import { PlanCard } from './PlanCard';
import { StepsRow } from './StepsRow';
import { SubagentCard } from './SubagentCard';
import { RefusedSteps, RowThread } from './threadContext';
import { TurnFooter } from './TurnFooter';
import { UserMessageRow } from './UserMessageRow';
import { hasFailed, refusedSteps, stoppedSteps, WorkRow } from './WorkRow';
import './cards.css';

type StoredItem = Extract<Entry, { kind: 'item' }>;

interface ContentProps {
  threadId: string;
  row: ChatRow;
  /** The entries of the row that are still held, in its order. */
  entries: readonly Entry[];
  expanded?: boolean;
  cwd: string;
  refused?: ReadonlySet<ChatItem>;
}

function ItemCard({ row, entry: { item, streaming }, expanded, cwd }: { row: ChatRow; entry: StoredItem; expanded?: boolean; cwd: string }) {
  switch (item.kind) {
    case 'agentMessage': return <AssistantRow entry={{ kind: 'item', item, streaming }} media={row.media} cwd={cwd} />;
    case 'command': return <CommandCard entry={{ kind: 'item', item, streaming }} expanded={expanded} cwd={cwd} />;
    case 'fileChange': return <FileChangeCard entry={{ kind: 'item', item, streaming }} expanded={expanded} cwd={cwd} />;
    case 'plan': return <PlanCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'subagent': return <SubagentCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'media': return <MediaCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'question': return <QuestionRow item={item} />;
    default: return <StepsRow entries={[{ kind: 'item', item, streaming }]} expanded={expanded} cwd={cwd} />;
  }
}

function Content({ threadId, row, entries, expanded, cwd }: ContentProps) {
  const [entry] = entries;
  if (row.work) return <WorkRow {...row.work} entries={entries} />;
  switch (entry?.kind) {
    case 'user': return <UserMessageRow entry={entry} />;
    case 'item':
      return row.kind === 'steps'
        ? <StepsRow entries={entries.filter((e) => e.kind === 'item')} expanded={expanded ?? row.isUnfolded} cwd={cwd} />
        : <ItemCard row={row} entry={entry} expanded={expanded} cwd={cwd} />;
    case 'turnEnd': return row.kind === 'error' ? <ErrorRow entry={entry} threadId={threadId} /> : <TurnFooter entry={entry} hasWork={row.hasWork} />;
    case 'approval': return <OutcomeRow entry={entry} />;
    case 'notice': return <NoticeRow entry={entry} />;
    default: return null;
  }
}

/**
 * Whether a thread can branch at the row: at a message of the user or a completed one of the agent.
 * An answer cut off by a stop or a crash streams no more, but the service knows only completed ones.
 */
const isBranchable = (entry: Entry | undefined): boolean =>
  entry?.kind === 'user' || entry?.kind === 'item' && entry.item.kind === 'agentMessage' && entry.item.endedAt !== null;

/** The words of a message as they were written, and when; `null` for what is none, or still being written. */
function messageOf(entry: Entry | undefined): { text: string; at: number } | null {
  if (entry?.kind === 'user') return { text: entry.text, at: entry.at };
  if (entry?.kind !== 'item' || entry.item.kind !== 'agentMessage' || entry.streaming) return null;
  return { text: entry.item.text, at: entry.item.endedAt ?? entry.item.startedAt };
}

/** What the user marked in the row the button is in. */
function markedIn(button: Element): string {
  const selection = window.getSelection();
  const row = button.closest('.chat-row');
  const isInside = selection && row && row.contains(selection.anchorNode) && row.contains(selection.focusNode);
  return isInside ? selection.toString().trim() : '';
}

function copyMessage(text: string): void {
  window.mc.clipboardWrite(text);
  toast(say('Skopiowano'));
}

/** Puts the words as a quote above the field of the composer; the user writes on in the field. */
function quoteMessage(threadId: string, text: string): void {
  addQuote(threadId, text);
  composerField()?.focus();
}

function RowMenu({ threadId, itemId, entry }: { threadId: string; itemId: string; entry: Entry | undefined }) {
  const { tr, language } = useI18n();
  /** The press of the button may end the selection before its click. */
  const marked = useRef('');
  const message = messageOf(entry);
  const text = message?.text.trim() ? message.text : '';
  const canBranch = isBranchable(entry);
  if (!text && !canBranch) return null;
  const time = message && new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(message.at);
  return (
    <IconButton
      className="chat-row__menu"
      icon="more-horizontal"
      label={time ? tr('Więcej, {time}', { time }) : tr('Więcej')}
      aria-haspopup="menu"
      testId={`chat-row-menu-${itemId}`}
      onPointerDown={(e) => { marked.current = markedIn(e.currentTarget); }}
      onClick={(e) => {
        const part = markedIn(e.currentTarget) || marked.current;
        marked.current = '';
        // A message that waits for its picture goes as it was sent.
        const isLocked = contentOf(threadId).due === true;
        openMenuAt(e.currentTarget, [
          ...(text ? [
            { id: 'copy', label: tr('Kopiuj'), icon: 'copy' as const, testId: `chat-row-copy-${itemId}`, onSelect: () => copyMessage(text) },
            { id: 'quote', label: tr('Cytuj'), icon: 'chat' as const, disabled: isLocked, testId: `chat-row-quote-${itemId}`, onSelect: () => quoteMessage(threadId, part || (entry?.kind === 'user' ? ownWords(text) : plainAnswer(text) || text)) },
          ] : []),
          ...(canBranch ? [{ id: 'branch', label: tr('Rozgałęź od tego miejsca'), icon: 'branch' as const, testId: `chat-row-branch-${itemId}`, onSelect: () => void branchThread(threadId, itemId) }] : []),
        ]);
      }}
    />
  );
}

/** Whose answer begins here. */
function SpeakerLine({ agentRef, provider }: { agentRef: string; provider: ProviderId }) {
  const agent = useAgent(agentRef, provider);
  return <div className="chat-row__speaker" data-testid="chat-speaker"><AgentAvatar agent={agent} />{agent.name}</div>;
}

/** Apart from the row: a thread changes with every count of its tokens, and the cards must not be drawn again for that. */
function Speaker({ threadId }: { threadId: string }) {
  const thread = useThread(threadId);
  return thread ? <SpeakerLine agentRef={thread.agentRef} provider={thread.provider} /> : null;
}

const NONE: ReadonlySet<ChatItem> = new Set();

const beginsTurn = (entry: Entry | undefined): boolean => entry?.kind === 'user' && entry.id === `${entry.turnId}:0`;

/** The steps of a row that ended with an error though nothing in them failed: the user refused them, whose requests have rows of
 *  their own, or stopped the turn. */
function unfailedIn({ order, entries }: ThreadModel, row: ChatRow, held: readonly Entry[]): ReadonlySet<ChatItem> {
  if (row.work || !held.some((e) => e.kind === 'item' && hasFailed(e.item))) return NONE;
  const at = order.indexOf(row.entryIds[0]);
  let from = at;
  while (from > 0 && !beginsTurn(entries.get(order[from])) && entries.get(order[from - 1])?.kind !== 'turnEnd') from--;
  const end = order.findIndex((key, i) => i > at && (entries.get(key)?.kind === 'turnEnd' || beginsTurn(entries.get(key))));
  const refused = refusedSteps(order.slice(from, end < 0 ? undefined : end).flatMap((key) => entries.get(key) ?? []), true);
  return new Set([...refused, ...stoppedSteps(held)]);
}

function RowFrame(props: ContentProps) {
  const { threadId, row, entries, refused = NONE } = props;
  // The row of a turn has the first of its steps too.
  const itemId = row.work ? row.key : row.entryIds[0];
  return (
    <RowThread value={threadId}>
      <div className={`chat-row chat-row--${row.kind}`} data-testid={`chat-row-${itemId}`} data-row-kind={row.kind}>
        {row.isReply && <Speaker threadId={threadId} />}
        <RefusedSteps value={refused}><Content {...props} /></RefusedSteps>
        {(row.kind === 'user' || row.kind === 'assistant') && <RowMenu threadId={threadId} itemId={itemId} entry={entries[0]} />}
      </div>
    </RowThread>
  );
}

interface StoredRowProps {
  threadId: string;
  row: ChatRow;
  expanded?: boolean;
  cwd: string;
}

/** Reads its entries as it draws: another version of the row is what tells that they changed. */
const StoredRow = memo(
  function StoredRow({ threadId, row, expanded, cwd }: StoredRowProps) {
    const model = chatWire().store(threadId).get();
    const entries = row.entryIds.flatMap((id) => model.entries.get(id) ?? []);
    return <RowFrame threadId={threadId} row={row} entries={entries} expanded={expanded} cwd={cwd} refused={unfailedIn(model, row, entries)} />;
  },
  (a, b) => a.threadId === b.threadId && a.row.key === b.row.key && a.row.version === b.row.version && a.row.isReply === b.row.isReply && a.expanded === b.expanded && a.cwd === b.cwd,
);

export function ChatRowView({ threadId, row, expanded }: { threadId: string; row: ChatRow; expanded?: boolean }): JSX.Element {
  return <StoredRow threadId={threadId} row={row} expanded={expanded} cwd={useThread(threadId)?.cwd ?? ''} />;
}

/** The row over given entries, without a store. */
export function ChatRowViewForTest({ entries, threadId = '', ...props }: Omit<StoredRowProps, 'threadId'> & { threadId?: string; entries: Record<string, Entry> }): JSX.Element {
  return <RowFrame {...props} threadId={threadId} entries={props.row.entryIds.map((id) => entries[id])} />;
}

export { FileChangeCard as FileChangeCardForTest };
