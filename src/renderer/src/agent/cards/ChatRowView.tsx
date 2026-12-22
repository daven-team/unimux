/** One row of the chat: picks the card for what the row holds. */
import { memo, type JSX } from 'react';
import type { ChatRow, Entry } from '../threadModel';
import { useThread } from '../threadIndex';
import { chatWire } from '../wire';
import { OutcomeRow } from './ApprovalCard';
import { AssistantRow } from './AssistantRow';
import { CommandCard } from './CommandCard';
import { ErrorRow } from './ErrorRow';
import { FileChangeCard } from './FileChangeCard';
import { NoticeRow } from './NoticeRow';
import { PlanCard } from './PlanCard';
import { StepsRow } from './StepsRow';
import { SubagentCard } from './SubagentCard';
import { TurnFooter } from './TurnFooter';
import { UserMessageRow } from './UserMessageRow';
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

function ItemCard({ entry: { item, streaming }, expanded, cwd }: { entry: StoredItem; expanded?: boolean; cwd: string }) {
  switch (item.kind) {
    case 'agentMessage': return <AssistantRow entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'command': return <CommandCard entry={{ kind: 'item', item, streaming }} expanded={expanded} cwd={cwd} />;
    case 'fileChange': return <FileChangeCard entry={{ kind: 'item', item, streaming }} expanded={expanded} cwd={cwd} />;
    case 'plan': return <PlanCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'subagent': return <SubagentCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    default: return <StepsRow entries={[{ kind: 'item', item, streaming }]} expanded={expanded} cwd={cwd} />;
  }
}

function Content({ threadId, row, entries, expanded, cwd }: ContentProps) {
  const [entry] = entries;
  switch (entry?.kind) {
    case 'user': return <UserMessageRow entry={entry} />;
    case 'item':
      return row.kind === 'steps'
        ? <StepsRow entries={entries.filter((e) => e.kind === 'item')} expanded={expanded} cwd={cwd} />
        : <ItemCard entry={entry} expanded={expanded} cwd={cwd} />;
    case 'turnEnd': return row.kind === 'error' ? <ErrorRow entry={entry} threadId={threadId} /> : <TurnFooter entry={entry} />;
    case 'approval': return <OutcomeRow entry={entry} />;
    case 'notice': return <NoticeRow entry={entry} />;
    default: return null;
  }
}

function RowFrame(props: ContentProps) {
  return <div data-testid={`chat-row-${props.row.entryIds[0]}`} data-row-kind={props.row.kind}><Content {...props} /></div>;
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
  (a, b) => a.threadId === b.threadId && a.row.key === b.row.key && a.row.version === b.row.version && a.expanded === b.expanded && a.cwd === b.cwd,
);

export function ChatRowView({ threadId, row, expanded }: { threadId: string; row: ChatRow; expanded?: boolean }): JSX.Element {
  return <StoredRow threadId={threadId} row={row} expanded={expanded} cwd={useThread(threadId)?.cwd ?? ''} />;
}

/** The row over given entries, without a store. */
export function ChatRowViewForTest({ entries, threadId = '', ...props }: Omit<StoredRowProps, 'threadId'> & { threadId?: string; entries: Record<string, Entry> }): JSX.Element {
  return <RowFrame {...props} threadId={threadId} entries={props.row.entryIds.map((id) => entries[id])} />;
}

export { FileChangeCard as FileChangeCardForTest };
