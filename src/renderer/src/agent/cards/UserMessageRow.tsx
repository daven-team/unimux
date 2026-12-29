import type { Entry } from '../threadModel';
import { Chip } from '../../ui/Chip';
import { fileName } from '../chatText';
import { MediaRemovedNote } from '../MediaRemovedNote';
import { MediaThumbs } from './MediaCard';
import { useRowThread } from './threadContext';
import { UserText } from './UserText';

/** Pictures unimux keeps are drawn; what is only a path, like all of an older message, is a name. */
export function AttachedFiles({ attachments }: Pick<Extract<Entry, { kind: 'user' }>, 'attachments'>) {
  const threadId = useRowThread();
  const pictures = attachments.flatMap(({ media }) => (media?.kind === 'image' ? [media] : []));
  const names = attachments.filter(({ media }) => media?.kind !== 'image');
  return (
    <>
      <MediaThumbs owner={{ thread: threadId }} items={pictures} size="md" max={pictures.length} />
      {names.length > 0 && (
        <div className="chat-user__files">
          {names.map(({ kind, path, media }, i) => (
            <span key={i} className="chat-user__file">
              <Chip icon={kind === 'image' ? 'capture' : 'file'} title={path}>{media?.name ?? fileName(path)}</Chip>
              {media && <MediaRemovedNote threadId={threadId} mediaId={media.id} />}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

export function UserMessageRow({ entry: { id, text, attachments } }: { entry: Extract<Entry, { kind: 'user' }> }) {
  const threadId = useRowThread();
  return (
    <div className="chat-user" data-testid="chat-user">
      {text && <UserText id={`${threadId}/${id}`} text={text} />}
      <AttachedFiles attachments={attachments} />
    </div>
  );
}
