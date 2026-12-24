/** One row of the chat: picks the card for what the row holds. */
import { memo, type JSX } from 'react';
import type { ProviderId } from '../../../../shared/providers';
import { useI18n } from '../../i18n';
import { openMenuAt } from '../../ui/ContextMenu';
import { IconButton } from '../../ui/IconButton';
import { AgentAvatar } from '../AgentAvatar';
import { branchThread, useAgent } from '../agentUi';
import type { ChatRow, Entry } from '../threadModel';
import { useThread } from '../threadIndex';
import { chatWire } from '../wire';
import { OutcomeRow } from './ApprovalCard';
import { AssistantRow } from './AssistantRow';
import { CommandCard } from './CommandCard';
import { ErrorRow } from './ErrorRow';
import { FileChangeCard } from './FileChangeCard';
import { MediaCard } from './MediaCard';
import { NoticeRow } from './NoticeRow';
import { PlanCard } from './PlanCard';
import { StepsRow } from './StepsRow';
import { SubagentCard } from './SubagentCard';
import { RowThread } from './threadContext';
import { TurnFooter } from './TurnFooter';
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
}

function ItemCard({ row, entry: { item, streaming }, expanded, cwd }: { row: ChatRow; entry: StoredItem; expanded?: boolean; cwd: string }) {
  switch (item.kind) {
    case 'agentMessage': return <AssistantRow entry={{ kind: 'item', item, streaming }} media={row.media} cwd={cwd} />;
    case 'command': return <CommandCard entry={{ kind: 'item', item, streaming }} expanded={expanded} cwd={cwd} />;
    case 'fileChange': return <FileChangeCard entry={{ kind: 'item', item, streaming }} expanded={expanded} cwd={cwd} />;
    case 'plan': return <PlanCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'subagent': return <SubagentCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'media': return <MediaCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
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

function RowMenu({ threadId, itemId }: { threadId: string; itemId: string }) {
  const { tr } = useI18n();
  return (
    <IconButton
      className="chat-row__menu"
      icon="more-horizontal"
      label={tr('Więcej')}
      aria-haspopup="menu"
      testId={`chat-row-menu-${itemId}`}
      onClick={(e) => openMenuAt(e.currentTarget, [
        { id: 'branch', label: tr('Rozgałęź od tego miejsca'), icon: 'branch', testId: `chat-row-branch-${itemId}`, onSelect: () => void branchThread(threadId, itemId) },
      ])}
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

function RowFrame(props: ContentProps) {
  const { threadId, row, entries } = props;
  // The row of a turn has the first of its steps too.
  const itemId = row.work ? row.key : row.entryIds[0];
  return (
    <RowThread value={threadId}>
      <div className={`chat-row chat-row--${row.kind}`} data-testid={`chat-row-${itemId}`} data-row-kind={row.kind}>
        {row.isReply && <Speaker threadId={threadId} />}
        <Content {...props} />
        {isBranchable(entries[0]) && <RowMenu threadId={threadId} itemId={itemId} />}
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
    const { entries } = chatWire().store(threadId).get();
    return <RowFrame threadId={threadId} row={row} entries={row.entryIds.flatMap((id) => entries.get(id) ?? [])} expanded={expanded} cwd={cwd} />;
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
