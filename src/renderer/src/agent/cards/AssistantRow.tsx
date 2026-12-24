import { AssistantMarkdown } from '../AssistantMarkdown';
import type { CardProps } from './entries';
import { MediaFiles } from './MediaCard';
import { useRowThread } from './threadContext';

export function AssistantRow({ entry: { item, streaming } }: CardProps<'agentMessage'>) {
  const threadId = useRowThread();
  return (
    <>
      <AssistantMarkdown text={item.text} streaming={streaming} media={item.media} />
      {item.media && <MediaFiles threadId={threadId} items={item.media} />}
    </>
  );
}
