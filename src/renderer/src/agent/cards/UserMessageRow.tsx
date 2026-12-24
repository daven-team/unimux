import type { Entry } from '../threadModel';
import { Chip } from '../../ui/Chip';
import { fileName } from '../chatText';
import { MediaRemovedNote } from '../MediaRemovedNote';

export function UserMessageRow({ threadId, entry: { text, attachments } }: { threadId: string; entry: Extract<Entry, { kind: 'user' }> }) {
  return (
    <div className="chat-user">
      {text && <div className="chat-user__text">{text}</div>}
      {attachments.length > 0 && (
        <div className="chat-user__files">
          {attachments.map(({ kind, path, media }, i) => (
            <span key={i} className="chat-user__file">
              <Chip icon={kind === 'image' ? 'capture' : 'file'} title={path}>{fileName(path)}</Chip>
              {media && <MediaRemovedNote threadId={threadId} mediaId={media.id} />}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
