import type { Entry } from '../threadModel';
import { Chip } from '../../ui/Chip';
import { fileName } from '../chatText';

export function UserMessageRow({ entry: { text, attachments } }: { entry: Extract<Entry, { kind: 'user' }> }) {
  return (
    <div className="chat-user">
      {text && <div className="chat-user__text">{text}</div>}
      {attachments.length > 0 && (
        <div className="chat-user__files">
          {attachments.map(({ kind, path }, i) => (
            <Chip key={i} icon={kind === 'image' ? 'capture' : 'file'} title={path}>{fileName(path)}</Chip>
          ))}
        </div>
      )}
    </div>
  );
}
