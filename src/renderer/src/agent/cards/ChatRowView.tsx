/** One row of the chat: picks the card for what the row holds. */
import { memo, useContext, useRef, type JSX, type MouseEvent } from 'react';
import type { ChatItem } from '../../../../shared/chatEvents';
import type { Language } from '../../../../shared/languages';
import { madeAgentRef } from '../../../../shared/madeAgent';
import type { ProviderId } from '../../../../shared/providers';
import { tr as say, useI18n } from '../../i18n';
import { modelNameOf } from '../../models/modelNames';
import { toast } from '../../store';
import { openMenu, openMenuAt } from '../../ui/ContextMenu';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import type { MenuItem } from '../../ui/types';
import { AgentAvatar } from '../AgentAvatar';
import { stampText, turnTime } from '../chatText';
import { addQuote, contentOf } from '../composerContent';
import { composerField } from '../composerField';
import { turnCostText } from '../costText';
import { useDay } from '../ledgerCosts';
import { MessageMarks, UnreadLine } from '../message/MessageMarks';
import { messageItems } from '../message/messageMenu';
import { plainAnswer } from '../plainAnswer';
import { ownWords } from '../quotes';
import { useAgent } from '../useAgent';
import { stopReadAloud, useReading } from '../voice/readAloud';
import { isSameRow, type ChatRow, type Entry, type ThreadModel } from '../threadModel';
import { useThread } from '../threadIndex';
import { chatWire } from '../wire';
import { OutcomeRow, QuestionRow } from './ApprovalCard';
import { AssistantRow } from './AssistantRow';
import { AutomaticRow } from './AutomaticRow';
import { ErrorRow } from './ErrorRow';
import { FileChangeCard } from './FileChangeCard';
import { HelpersRow } from './HelpersRow';
import { MadeAgentCard } from './MadeAgentCard';
import { MediaCard } from './MediaCard';
import { MissedRow } from './MissedRow';
import { NoticeRow } from './NoticeRow';
import { PlanCard } from './PlanCard';
import { hasFailed, refusedSteps, stoppedSteps } from './stepOutcome';
import { StepLines } from './StepLine';
import { StoppedRow } from './StoppedRow';
import { SubagentCard } from './SubagentCard';
import { CompactChat, RefusedSteps, RowThread } from './threadContext';
import { UserMessageRow } from './UserMessageRow';
import { WorkRow } from './WorkRow';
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

function ItemCard({ row, entry: { item, streaming }, cwd }: { row: ChatRow; entry: StoredItem; cwd: string }) {
  switch (item.kind) {
    case 'agentMessage': return <AssistantRow entry={{ kind: 'item', item, streaming }} media={row.media} cwd={cwd} />;
    case 'plan': return <PlanCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'subagent': return <SubagentCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'media': return <MediaCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'question': return <QuestionRow item={item} />;
    default: return null;
  }
}

function Content({ threadId, row, entries, expanded, cwd }: ContentProps) {
  const [entry] = entries;
  if (row.work) return <WorkRow {...row.work} entries={entries} />;
  if (row.kind === 'helpers') return <HelpersRow threads={row.threads ?? []} />;
  if (row.kind === 'madeAgent') {
    const agentRef = entry?.kind === 'item' ? madeAgentRef(entry.item) : null;
    return agentRef && <MadeAgentCard agentRef={agentRef} threadId={threadId} />;
  }
  if (row.kind === 'steps') return <StepLines entries={entries} expanded={expanded} cwd={cwd} />;
  if (row.kind === 'missed') return <MissedRow entries={entries} threadId={threadId} />;
  switch (entry?.kind) {
    case 'user': return row.kind === 'automatic' ? <AutomaticRow entry={entry} /> : <UserMessageRow entry={entry} />;
    case 'item': return <ItemCard row={row} entry={entry} cwd={cwd} />;
    case 'turnEnd': return row.kind === 'error' ? <ErrorRow entry={entry} threadId={threadId} /> : <StoppedRow entry={entry} />;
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

/** What the user marked in the row `el` is in. */
function markedIn(el: Element): string {
  const selection = window.getSelection();
  const row = el.closest('.chat-row');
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

/** What the last answer of a turn took: "1 min 12 s · Sonnet 5.5 · 1,22 $"; empty for any other row. */
function factsOf({ order, entries }: ThreadModel, entry: Entry | undefined, language: Language): string {
  if (entry?.kind !== 'item' || entry.item.kind !== 'agentMessage') return '';
  const { turnId, id } = entry.item;
  const at = order.indexOf(`turn:${turnId}`);
  const end = entries.get(order[at]);
  if (end?.kind !== 'turnEnd') return '';
  const isLast = !order.slice(order.indexOf(id) + 1, at).some((key) => {
    const other = entries.get(key);
    return other?.kind === 'item' && other.item.kind === 'agentMessage' && other.item.turnId === turnId;
  });
  return isLast ? [turnTime(end), end.usage?.model && modelNameOf(end.usage.model), turnCostText(end.usage, language)?.text].filter(Boolean).join(' · ') : '';
}

interface RowActionsProps { threadId: string; itemId: string; entry: Entry | undefined }

/** Whether a right click has a menu of its own there, or a text to paste into. */
const HAS_OWN_MENU = 'a, button, input, textarea, img, video';

/** What the user can do with a message: beside it with the pointer there, and with a right click anywhere on it. */
function useMessageMenu({ threadId, itemId, entry }: RowActionsProps) {
  const { tr, language } = useI18n();
  const message = messageOf(entry);
  const text = message?.text.trim() ? message.text : '';
  const canBranch = isBranchable(entry);
  const quote = (part: string): void => quoteMessage(threadId, part || (entry?.kind === 'user' ? ownWords(text) : plainAnswer(text) || text));
  /** A message that waits for its picture goes as it was sent. */
  const isLocked = (): boolean => contentOf(threadId).due === true;
  const facts = (): string => factsOf(chatWire().store(threadId).get(), entry, language);
  /** The keyboard passes over the line with the facts, so the menu is named by it. */
  const named = (): { label?: string } => ({ label: facts() || undefined });
  const more = (): MenuItem[] => {
    const line = facts();
    return [
      ...(line ? [{ id: 'facts', label: line, disabled: true, testId: 'chat-row-facts' }] : []),
      ...(canBranch ? messageItems({ threadId, itemId, entry: entry! }, tr) : []),
    ];
  };
  const onContextMenu = (e: MouseEvent<HTMLElement>): void => {
    if (e.defaultPrevented || !text && !canBranch || (e.target as Element).closest(HAS_OWN_MENU)) return;
    e.preventDefault();
    const part = markedIn(e.target as Element);
    openMenu(e.clientX, e.clientY, [
      ...(text ? [
        { id: 'quote', label: tr('Odpowiedz'), icon: 'reply' as const, disabled: isLocked(), onSelect: () => quote(part) },
        { id: 'copy', label: tr('Kopiuj'), icon: 'copy' as const, onSelect: () => copyMessage(part || text) },
      ] : []),
      ...more(),
    ], named());
  };
  return { text, at: message?.at, canBranch, quote, isLocked, more, named, onContextMenu };
}

/** On the message that is read aloud: that it is, and a way to stop it there. */
function ReadMark({ threadId, itemId }: { threadId: string; itemId: string }) {
  const { tr } = useI18n();
  const isRead = useReading(({ message }) => message?.itemId === itemId && message.threadId === threadId);
  if (!isRead) return null;
  return (
    <span className="chat-row__read" data-testid={`chat-row-reading-${itemId}`}>
      <Icon name="volume" size={14} />
      <IconButton icon="stop" label={tr('Przestań czytać')} size="sm" testId={`chat-row-read-stop-${itemId}`} onClick={() => void stopReadAloud()} />
    </span>
  );
}

function RowActions({ threadId, itemId, menu }: { threadId: string; itemId: string; menu: ReturnType<typeof useMessageMenu> }) {
  const { tr, language } = useI18n();
  const isCompact = useContext(CompactChat);
  /** The press of the button may end the selection before its click. */
  const marked = useRef('');
  const { text, at, canBranch, quote, isLocked, more, named } = menu;
  if (!text && (isCompact || !canBranch)) return null;
  const time = at !== undefined && new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(at);
  return (
    <div className="chat-row__actions">
      {text && <IconButton icon="copy" label={tr('Kopiuj')} size="sm" testId={`chat-row-copy-${itemId}`} onClick={() => copyMessage(text)} />}
      {text && !isCompact && (
        <IconButton
          icon="reply" label={tr('Odpowiedz')} size="sm" testId={`chat-row-quote-${itemId}`}
          onPointerDown={(e) => { marked.current = markedIn(e.currentTarget); }}
          onClick={(e) => {
            const part = markedIn(e.currentTarget) || marked.current;
            marked.current = '';
            if (!isLocked()) quote(part);
          }}
        />
      )}
      {canBranch && !isCompact && (
        <IconButton
          icon="more-horizontal" label={time ? tr('Więcej, {time}', { time }) : tr('Więcej')} size="sm" aria-haspopup="menu" testId={`chat-row-menu-${itemId}`}
          onClick={(e) => openMenuAt(e.currentTarget, more(), named())}
        />
      )}
      <ReadMark threadId={threadId} itemId={itemId} />
    </div>
  );
}

/** When the user wrote, above the first message and after a pause. */
function Stamp({ at }: { at: number }) {
  const { language } = useI18n();
  return <div className="chat-row__stamp" data-testid="chat-stamp">{stampText(at, useDay(), language)}</div>;
}

/** Whose answer begins here. */
function SpeakerLine({ agentRef, provider }: { agentRef: string; provider: ProviderId }) {
  const agent = useAgent(agentRef, provider);
  return <div className="chat-row__speaker" data-testid="chat-speaker"><AgentAvatar agent={agent} />{agent.name}</div>;
}

/** Only in a channel, where several agents speak. Apart from the row: a thread changes with every count of its tokens, and the cards
 *  must not be drawn again for that. */
function Speaker({ threadId }: { threadId: string }) {
  const thread = useThread(threadId);
  return thread?.channelId ? <SpeakerLine agentRef={thread.agentRef} provider={thread.provider} /> : null;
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
  const refused = refusedSteps(order.slice(from, end < 0 ? undefined : end).flatMap((key) => entries.get(key) ?? []));
  return new Set([...refused, ...stoppedSteps(held)]);
}

function RowFrame(props: ContentProps) {
  const { threadId, row, entries, refused = NONE } = props;
  // The row of a turn has the first of its steps too, that of an agent the step that made it, and that of the agents it started has none.
  const itemId = row.work || row.kind === 'helpers' || row.kind === 'madeAgent' ? row.key : row.entryIds[0];
  const isMessage = row.kind === 'user' || row.kind === 'assistant';
  const menu = useMessageMenu({ threadId, itemId, entry: isMessage ? entries[0] : undefined });
  const isCompact = useContext(CompactChat);
  return (
    <RowThread value={threadId}>
      {isMessage && <UnreadLine threadId={threadId} itemId={itemId} />}
      {row.stamp !== undefined && <Stamp at={row.stamp} />}
      <div className={`chat-row chat-row--${row.kind}`} data-testid={`chat-row-${itemId}`} data-row-kind={row.kind} onContextMenu={isMessage && !isCompact ? menu.onContextMenu : undefined}>
        {row.isReply && <Speaker threadId={threadId} />}
        <RefusedSteps value={refused}><Content {...props} /></RefusedSteps>
        {isMessage && <RowActions threadId={threadId} itemId={itemId} menu={menu} />}
      </div>
      {isMessage && <MessageMarks threadId={threadId} itemId={itemId} isOwn={row.kind === 'user'} />}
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
  (a, b) => a.threadId === b.threadId && isSameRow(a.row, b.row) && a.expanded === b.expanded && a.cwd === b.cwd,
);

export function ChatRowView({ threadId, row, expanded }: { threadId: string; row: ChatRow; expanded?: boolean }): JSX.Element {
  return <StoredRow threadId={threadId} row={row} expanded={expanded} cwd={useThread(threadId)?.cwd ?? ''} />;
}

/** The row over given entries, without a store. */
export function ChatRowViewForTest({ entries, threadId = '', ...props }: Omit<StoredRowProps, 'threadId'> & { threadId?: string; entries: Record<string, Entry> }): JSX.Element {
  return <RowFrame {...props} threadId={threadId} entries={props.row.entryIds.map((id) => entries[id])} />;
}

export { FileChangeCard as FileChangeCardForTest };
