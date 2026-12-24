/** The steps of a finished turn in one row: how long they took, how many there were, how many failed and how many the user did not allow. */
import type { ApprovalRequest, ChatItem } from '../../../../shared/chatEvents';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { turnTime } from '../chatText';
import type { Entry, WorkOf } from '../threadModel';
import { setTurnOpen } from '../turnFolds';
import { StepPictures } from './StepPictures';

function hasFailed(item: ChatItem): boolean {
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

/**
 * The steps the user did not allow. A request does not name its step: it is one that never ran, with the same command, else the
 * nearest one of its kind before the request, else after it. What nobody answered in time was not refused.
 */
function refusedSteps(entries: readonly Entry[]): ReadonlySet<ChatItem> {
  const refused = new Set<ChatItem>();
  entries.forEach((entry, at) => {
    if (entry.kind !== 'approval' || !ASKS_FOR_STEP.has(entry.request.kind)) return;
    const { request: { kind, details }, outcome } = entry;
    if (outcome?.by !== 'user' || outcome.kind !== 'deny' && outcome.kind !== 'cancel') return;
    const command = (details as { command?: unknown } | null)?.command;
    const isPossible = (e: Entry): e is Extract<Entry, { kind: 'item' }> =>
      e.kind === 'item' && (e.item.kind === 'command') === (kind === 'command') && isUndone(e.item) && !refused.has(e.item);
    const before = entries.slice(0, at).filter(isPossible);
    const after = entries.slice(at).filter(isPossible);
    const same = [...before, ...after].find(({ item }) => item.kind === 'command' && item.command === command);
    const step = same ?? before.at(-1) ?? after[0];
    if (step) refused.add(step.item);
  });
  return refused;
}

/**
 * `entries`: the steps, the requests between them and the end of the turn. An open one has its steps in the rows after it. While
 * the first steps of a long turn are not loaded, nobody knows how many there were.
 */
export function WorkRow({ turnId, isOpen, isCut, entries }: WorkOf & { entries: readonly Entry[] }) {
  const { tr } = useI18n();
  const steps = entries.flatMap((e) => (e.kind === 'item' ? [e.item] : []));
  const end = entries.find((e) => e.kind === 'turnEnd');
  const time = end?.kind === 'turnEnd' ? turnTime(end) : null;
  const refused = refusedSteps(entries);
  const failed = steps.filter((item) => hasFailed(item) && !refused.has(item)).length;
  return (
    <div className="chat-steps chat-work">
      {/* The list keeps the row in its place by the class (`onClickCapture`). */}
      <Button
        className="chat-steps__toggle chat-work__toggle" variant="ghost" size="sm" icon={isOpen ? 'chevron-down' : 'chevron-right'}
        aria-expanded={isOpen} testId="chat-work-toggle" onClick={() => setTurnOpen(turnId, !isOpen)}
      >
        {time !== null ? tr('Zajęło {time}', { time }) : isCut && tr('Przerwano')}
        {!isCut && `${time === null ? '' : ' · '}${tr('kroki: {count}', { count: steps.length })}`}
        {failed > 0 && <span className="chat-work__failed"> · {tr(isCut ? 'nieudane: co najmniej {count}' : 'nieudane: {count}', { count: failed })}</span>}
        {refused.size > 0 && ` · ${tr(isCut ? 'odrzucone: co najmniej {count}' : 'odrzucone: {count}', { count: refused.size })}`}
      </Button>
      {!isOpen && <StepPictures items={steps.flatMap((item) => ('media' in item && item.media) || [])} />}
    </div>
  );
}
