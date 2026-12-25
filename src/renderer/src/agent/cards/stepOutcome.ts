/** What became of a step: it failed, the user did not allow it, or it ended with the turn. */
import type { ApprovalRequest, ChatItem } from '../../../../shared/chatEvents';
import type { Entry } from '../threadModel';

export function hasFailed(item: ChatItem): boolean {
  switch (item.kind) {
    case 'toolCall': return item.isError;
    case 'command': return !!item.isError || item.exitCode !== null && item.exitCode !== 0;
    case 'subagent': return item.status === 'failed';
    default: return false;
  }
}

/** Whether a step that was asked about looks like one that never ran. */
function isUndone(item: ChatItem): boolean {
  switch (item.kind) {
    case 'command': return item.exitCode === null;
    case 'fileChange': return item.changes.length === 0;
    case 'webSearch': return !item.results?.length;
    default: return hasFailed(item);
  }
}

/** Requests for a step; more permissions and questions are none. */
const ASKS_FOR_STEP: ReadonlySet<ApprovalRequest['kind']> = new Set(['command', 'fileChange', 'tool', 'plan']);

type Asked = Extract<Entry, { kind: 'approval' }>;

/** What nobody answered in time was not refused. */
const isRefusal = (entry: Entry): entry is Asked =>
  entry.kind === 'approval' && ASKS_FOR_STEP.has(entry.request.kind)
  && entry.outcome?.by === 'user' && (entry.outcome.kind === 'deny' || entry.outcome.kind === 'cancel');

/** Whether `item` can be the step `request` asked for, by what the request tells: it does not name its step. */
function isAskedFor(item: ChatItem, { kind, summary, details }: ApprovalRequest): boolean {
  // Claude names the tool, an ACP agent has the title of the call as the summary, and an MCP server that asks through Codex names itself.
  const { command, changes, server, tool = summary } = (details ?? {}) as { command?: string; changes?: { path: string }[]; server?: string; tool?: string };
  switch (item.kind) {
    case 'command': return item.command === command;
    case 'fileChange': return kind === 'fileChange';
    case 'webSearch': return tool === 'WebSearch' || tool === 'WebFetch';
    case 'subagent': return tool === 'Agent' || tool === 'Task';
    case 'toolCall':
      if (kind === 'plan') return item.name === 'ExitPlanMode';
      if (server) return item.server === server;
      // An edit of Claude that was not made is a call with only its paths.
      return tool === (item.server ? `mcp__${item.server}__${item.name}` : item.name)
        || !!changes?.length && item.inputSummary === changes.map((change) => change.path).join(', ');
    default: return false;
  }
}

/**
 * The steps the user did not allow, of the `entries` of one turn: those that never ran and fit a refused request. When none fits, or more
 * than were refused, there is none, so that a step that failed keeps its error.
 */
export function refusedSteps(entries: readonly Entry[]): ReadonlySet<ChatItem> {
  const refused = new Set<ChatItem>();
  entries.forEach((entry, at) => {
    if (!isRefusal(entry)) return;
    const { request } = entry;
    const isPossible = (item: ChatItem) => (item.kind === 'command') === (request.kind === 'command') && isUndone(item) && !refused.has(item) && isAskedFor(item, request);
    const itemsOf = (some: readonly Entry[]) => some.flatMap((e) => (e.kind === 'item' ? [e.item] : []));
    const begun = itemsOf(entries.slice(0, at));
    // The step waited for the answer, so it did not end before another one that was there by then began.
    const lastStart = begun.reduce((last, item) => Math.max(last, item.startedAt), 0);
    const waited = begun.filter((item) => isPossible(item) && (item.endedAt === null || item.endedAt >= lastStart));
    const fitting = waited.length ? waited : itemsOf(entries.slice(at)).filter(isPossible).slice(0, 1);
    // Calls made at once may look the same: all of them were refused, or nobody knows which.
    const next = entries.findIndex((e, i) => i > at && e.kind === 'item');
    const alike = entries.slice(at, next < 0 ? undefined : next).filter((e) => isRefusal(e) && fitting[0] && isAskedFor(fitting[0], e.request)).length;
    if (fitting[0] && fitting.length <= alike) refused.add(fitting[0]);
  });
  return refused;
}

/** The steps that ended only because the user stopped the turn. */
export const stoppedSteps = (entries: readonly Entry[]): ChatItem[] => entries.flatMap((entry) => (entry.kind === 'item' && entry.isStopped ? [entry.item] : []));
