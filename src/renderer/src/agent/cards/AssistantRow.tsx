import { AssistantMarkdown } from '../AssistantMarkdown';
import type { CardProps } from './entries';

export function AssistantRow({ entry: { item, streaming }, cwd }: CardProps<'agentMessage'>) {
  return <AssistantMarkdown text={item.text} streaming={streaming} cwd={cwd} />;
}
