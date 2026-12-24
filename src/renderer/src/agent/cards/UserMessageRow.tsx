import type { Entry } from '../threadModel';
import { Chip } from '../../ui/Chip';
import { fileName } from '../chatText';
import { MediaThumbs } from './MediaCard';
import { useRowThread } from './threadContext';

/** Pictures unimux keeps are drawn; what is only a path, like all of an older message, is a name. */
export function UserMessageRow({ entry: { text, attachments } }: { entry: Extract<Entry, { kind: 'user' }> }) {
  const threadId = useRowThread();
  const pictures = attachments.flatMap(({ media }) => (media?.kind === 'image' ? [media] : []));
  const names = attachments.filter(({ media }) => media?.kind !== 'image');
  return (
    <div className="chat-user">
      {text && <div className="chat-user__text">{text}</div>}
      <MediaThumbs owner={{ thread: threadId }} items={pictures} size="md" max={pictures.length} />
      {names.length > 0 && (
        <div className="chat-user__files">
          {names.map(({ kind, path, media }, i) => (
            <Chip key={i} icon={kind === 'image' ? 'capture' : 'file'} title={path}>{media?.name ?? fileName(path)}</Chip>
          ))}
        </div>
      )}
    </div>
  );
}
