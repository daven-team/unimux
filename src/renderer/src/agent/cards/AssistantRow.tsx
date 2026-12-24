import { hasOwnCard, type ChatMedia } from '../../../../shared/chatMedia';
import { AssistantMarkdown } from '../AssistantMarkdown';
import type { CardProps } from './entries';
import { MediaFiles } from './MediaCard';
import { useRowThread } from './threadContext';

/** `media`: the pictures and files of the message, also those that came after it. */
export function AssistantRow({ entry: { item, streaming }, media }: CardProps<'agentMessage'> & { media?: readonly ChatMedia[] }) {
  const threadId = useRowThread();
  return (
    <>
      <AssistantMarkdown text={item.text} streaming={streaming} media={media} />
      {media && <MediaFiles threadId={threadId} items={media.filter((m) => !hasOwnCard(m))} />}
    </>
  );
}
