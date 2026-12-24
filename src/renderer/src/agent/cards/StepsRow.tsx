/** What the agent did between two messages (reasoning, tool calls, web searches): only their number until the user asks. */
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { Spinner } from '../../ui/Spinner';
import { AssistantMarkdown } from '../AssistantMarkdown';
import type { Entry } from '../threadModel';
import { itemKey, useExpanded } from './entries';
import { StepPictures } from './StepPictures';
import { ToolCallCard } from './ToolCallCard';
import { WebSearchCard } from './WebSearchCard';

type StepEntry = Extract<Entry, { kind: 'item' }>;

function Step({ entry: { item, streaming }, cwd }: { entry: StepEntry; cwd: string }) {
  switch (item.kind) {
    case 'reasoning': return <div className="chat-step chat-step--reasoning"><AssistantMarkdown text={item.text} streaming={streaming} cwd={cwd} /></div>;
    case 'toolCall': return <ToolCallCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    case 'webSearch': return <WebSearchCard entry={{ kind: 'item', item, streaming }} cwd={cwd} />;
    default: return null;
  }
}

export function StepsRow({ entries, expanded, cwd }: { entries: readonly StepEntry[]; expanded?: boolean; cwd: string }) {
  const { tr } = useI18n();
  const [open, toggle] = useExpanded(`steps:${itemKey(entries[0].item)}`, expanded);
  const pictures = entries.flatMap(({ item }) => (item.kind === 'toolCall' ? item.media ?? [] : []));
  return (
    <div className="chat-steps">
      <Button className="chat-steps__toggle" variant="ghost" size="sm" icon={open ? 'chevron-down' : 'chevron-right'} aria-expanded={open} testId="chat-steps-toggle" onClick={toggle}>
        {tr('Kroki: {count}', { count: entries.length })}
      </Button>
      {entries.some((e) => e.streaming) && <Spinner size={12} label={tr('pracuje')} />}
      {open
        ? <div className="chat-steps__list">{entries.map((e) => <Step key={e.item.id} entry={e} cwd={cwd} />)}</div>
        : <StepPictures items={pictures} />}
    </div>
  );
}
