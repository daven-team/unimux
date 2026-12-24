/** Pictures and files the agent shows: their names until they are drawn (A4). */
import { Card } from '../../ui/Card';
import { MediaRemovedNote } from '../MediaRemovedNote';
import type { CardProps } from './entries';

export function MediaCard({ threadId, entry: { item } }: CardProps<'media'> & { threadId: string }) {
  return (
    <Card padding="none" className="chat-card">
      <ul className="chat-files">
        {item.items.map((media) => (
          <li key={media.id} className="chat-file">
            <div className="chat-file__head">
              <bdi className="chat-subagent__name">{media.name}</bdi>
              <MediaRemovedNote threadId={threadId} mediaId={media.id} />
            </div>
          </li>
        ))}
      </ul>
      {item.caption && <div className="chat-subagent__text" tabIndex={0}>{item.caption}</div>}
    </Card>
  );
}
