/** One step of the work in a quiet line. A click opens what the agent ran, changed or found there. */
import { memo, useContext } from 'react';
import type { ChatItem } from '../../../../shared/chatEvents';
import { isBrowserUse } from '../../../../shared/browserSteps';
import { controlDetail, controlStepOf, isControl } from '../../../../shared/control';
import { shortText } from '../../../../shared/secretMask';
import { LABEL_CHARS, pastLabel, stepLabel } from '../../../../shared/stepLabel';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/types';
import { AssistantMarkdown } from '../AssistantMarkdown';
import { fileName } from '../chatText';
import type { Entry } from '../threadModel';
import { questionsOfCall } from './AnsweredQuestions';
import { OutcomeRow } from './ApprovalCard';
import { CommandCard } from './CommandCard';
import { itemKey, useExpanded } from './entries';
import { FileChangeCard } from './FileChangeCard';
import { hasFailed } from './stepOutcome';
import { StepPictures } from './StepPictures';
import { SubagentCard } from './SubagentCard';
import { CompactChat, RefusedSteps } from './threadContext';
import { ToolCallCard } from './ToolCallCard';
import { WebSearchCard } from './WebSearchCard';

export type StepEntry = Extract<Entry, { kind: 'item' | 'approval' }>;
type ItemEntry = Extract<Entry, { kind: 'item' }>;

function iconOf(item: ChatItem): IconName {
  switch (item.kind) {
    case 'command': return 'terminal';
    case 'fileChange': return 'edit';
    case 'webSearch': return 'search';
    case 'subagent': return 'agent';
    case 'reasoning': return 'circle';
    case 'toolCall': {
      if (isControl(item)) return 'monitor';
      if (isBrowserUse(item)) return 'globe';
      const label = stepLabel(item);
      const key = label && 'key' in label ? label.key : '';
      return key === 'Czyta {name}' ? 'file' : key === 'Szuka w plikach' ? 'search' : key.startsWith('Zmienia') ? 'edit' : 'plug';
    }
    default: return 'circle';
  }
}

/** The first words of a thought, without its signs of Markdown. */
const thought = (text: string): string => shortText(text.trimStart().split('\n', 1)[0].replace(/[*_`#]+/g, '').trim(), LABEL_CHARS * 2);

/** Whether nothing came of a step that is over: it never ran, or it changed or read nothing. */
function isUndone(item: ChatItem, isRefused: boolean): boolean {
  if (item.kind === 'command') return isRefused;
  return item.kind === 'fileChange' ? item.changes.length === 0 : hasFailed(item);
}

/** In the present only while it runs. */
function useStepText({ item, streaming, isStopped }: ItemEntry): string {
  const { tr } = useI18n();
  const isCompact = useContext(CompactChat);
  const isRefused = useContext(RefusedSteps).has(item) && !isStopped;
  const isRunning = streaming || item.kind === 'subagent' && item.status === 'running';
  if (item.kind === 'reasoning') return visibleText(thought(item.text)) || tr(isRunning ? 'Myśli' : 'Namysł');
  if (item.kind === 'toolCall' && questionsOfCall(item)) return tr('Pytanie agenta');
  if (item.kind === 'fileChange' && isCompact && item.changes.length > 1) return visibleText(item.changes.map(({ path }) => fileName(path)).join(', '));
  const now = stepLabel(item);
  const label = now && !isRunning ? pastLabel(now, isUndone(item, isRefused)) : now;
  return !label ? '' : visibleText('text' in label ? label.text : tr(label.key, label.params));
}

/** What the open step shows. */
function Detail({ entry: { item, streaming }, cwd, expanded }: { entry: ItemEntry; cwd: string; expanded?: boolean }) {
  switch (item.kind) {
    case 'reasoning': return <div className="chat-step chat-step--reasoning"><AssistantMarkdown text={item.text} streaming={streaming} /></div>;
    case 'command': return <CommandCard entry={{ kind: 'item', item, streaming }} expanded={expanded} cwd={cwd} />;
    case 'fileChange': return <FileChangeCard entry={{ kind: 'item', item, streaming }} expanded={expanded ?? item.changes.length === 1} cwd={cwd} />;
    case 'toolCall': return <ToolCallCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'webSearch': return <WebSearchCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'subagent': return <SubagentCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    default: return null;
  }
}

function ItemLine({ entry, expanded, cwd }: { entry: ItemEntry; expanded?: boolean; cwd: string }) {
  const { item } = entry;
  const { tr } = useI18n();
  const isCompact = useContext(CompactChat);
  const isRefused = useContext(RefusedSteps).has(item);
  const [isChosen, toggle] = useExpanded(`step:${itemKey(item)}`, expanded);
  const text = useStepText(entry);
  const program = item.kind === 'toolCall' ? controlStepOf(item) : null;
  // A change that was declined or failed changed no file, a thought may still have no word, and the line of a step in a program may say all of it.
  const isEmpty = item.kind === 'fileChange' ? item.changes.length === 0 : item.kind === 'reasoning' ? item.text.trim() === '' : !!program && !program.text && !controlDetail(program);
  const canOpen = !isCompact && !isEmpty;
  const isOpen = canOpen && isChosen;
  const words = (
    <>
      <span className="chat-step-line__text">{text}</span>
      {hasFailed(item) && !isRefused && <Icon name="danger" size={12} title={tr('błąd')} className="chat-step-line__failed" />}
    </>
  );
  return (
    <div className={cx('chat-step-line', item.kind === 'reasoning' && 'chat-step-line--thought')} data-testid={`chat-step-${item.id}`}>
      {canOpen
        ? <Button className="chat-step-line__toggle" variant="ghost" size="sm" inline icon={iconOf(item)} aria-expanded={isOpen} testId={`chat-step-toggle-${item.id}`} onClick={toggle}>{words}</Button>
        : <div className="chat-step-line__toggle"><Icon name={iconOf(item)} size={14} />{words}</div>}
      {isOpen && <div className="chat-step-line__detail"><Detail entry={entry} cwd={cwd} expanded={expanded} /></div>}
      {!isOpen && 'media' in item && item.media && <div className="chat-step-line__detail"><StepPictures items={item.media} /></div>}
    </div>
  );
}

/** Drawn again only for another entry: the open steps of a long turn are many, and only the newest one changes. */
export const StepLine = memo(function StepLine({ entry, expanded, cwd }: { entry: StepEntry; expanded?: boolean; cwd: string }) {
  if (entry.kind === 'item') return <ItemLine entry={entry} expanded={expanded} cwd={cwd} />;
  const isAllowed = !['deny', 'cancel'].includes(entry.outcome?.kind ?? 'deny');
  return (
    <div className="chat-step-line chat-step-line--asked" data-testid={`chat-step-approval:${entry.request.requestId}`}>
      <Icon name={isAllowed ? 'check' : 'close'} size={14} />
      <OutcomeRow entry={entry} />
    </div>
  );
});

/** Steps that follow each other. */
export function StepLines({ entries, expanded, cwd }: { entries: readonly Entry[]; expanded?: boolean; cwd: string }) {
  return (
    <div className="chat-step-lines">
      {entries.map((entry) => {
        if (entry.kind === 'item') return <StepLine key={entry.item.id} entry={entry} expanded={expanded} cwd={cwd} />;
        return entry.kind === 'approval' ? <StepLine key={entry.request.requestId} entry={entry} cwd={cwd} /> : null;
      })}
    </div>
  );
}
