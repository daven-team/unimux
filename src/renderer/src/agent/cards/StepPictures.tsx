/** The pictures of a step: a few small ones, and the viewer has the rest. */
import type { ChatMedia } from '../../../../shared/chatMedia';
import { STEP_TILES_SHOWN } from '../mediaLayout';
import { MediaFiles, MediaThumbs } from './MediaCard';
import { useRowThread } from './threadContext';

export function StepPictures({ items }: { items: readonly ChatMedia[] }) {
  const threadId = useRowThread();
  if (items.length === 0) return null;
  return (
    <div className="chat-step__pictures">
      <MediaThumbs owner={{ thread: threadId }} items={items} max={STEP_TILES_SHOWN} />
      {/* One with too many pixels to be drawn. */}
      <MediaFiles threadId={threadId} items={items} />
    </div>
  );
}
