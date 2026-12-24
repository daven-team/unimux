/** The pictures of a message that is being written, and the choices for those that the agent cannot see. */
import { useState } from 'react';
import type { Attachment } from '../../../shared/chat';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Spinner } from '../ui/Spinner';
import { fileName } from './chatText';
import { MediaPicture } from './cards/MediaCard';
import { ownerOf, pictureError, saveToProject } from './pictureCopy';
import './pictures.css';

interface PictureProps {
  attachment: Attachment;
  threadId: string | null;
  testId: string;
  onRemove: () => void;
}

/** A tile as in the messages. A picture that unimux keeps no copy of is only a name. */
function Picture({ attachment, threadId, testId, onRemove }: PictureProps) {
  const { tr } = useI18n();
  const { media } = attachment;
  const name = media?.name ?? fileName(attachment.path);
  return (
    <li className="chat-picture chat-media__tiles--sm" data-testid={testId}>
      {media
        ? <MediaPicture owner={ownerOf(attachment, threadId)} items={[media]} at={0} />
        : <span className="chat-picture__blank" title={name}><Icon name="capture" size={16} /><span className="sr-only">{name}</span></span>}
      <IconButton className="chat-picture__remove" icon="close" size="sm" variant="secondary" label={tr('Usuń obraz {name}', { name })} testId={`${testId}-remove`} onClick={onRemove} />
    </li>
  );
}

interface PictureListProps {
  attachments: readonly Attachment[];
  adding: number;
  /** The thread that has the pictures without a draft. */
  threadId: string | null;
  onRemove: (attachment: Attachment) => void;
}

export function PictureList({ attachments, adding, threadId, onRemove }: PictureListProps) {
  const { tr } = useI18n();
  if (attachments.length + adding === 0) return null;
  return (
    <ul className="chat-pictures">
      {attachments.map((attachment, i) => (
        <Picture
          key={attachment.media?.id ?? attachment.path}
          attachment={attachment}
          threadId={threadId}
          testId={`chat-attach-${i}`}
          onRemove={() => onRemove(attachment)}
        />
      ))}
      {Array.from({ length: adding }, (_, i) => (
        <li key={`adding-${i}`} className="chat-picture" data-testid="chat-attach-adding"><span className="chat-picture__blank"><Spinner size={16} label={tr('Dodaję obraz')} /></span></li>
      ))}
    </ul>
  );
}

interface UnseenPicturesProps {
  /** The pictures to decide about. */
  unseen: readonly Attachment[];
  threadId: string | null;
  place: { thread: string } | { project: string };
  /** The message goes on without `gone`; `paths`: where they were saved. */
  onChoose: (gone: readonly Attachment[], paths: string[]) => void;
}

/** What to do with pictures that say nothing to the agent, which sees none. */
export function UnseenPictures({ unseen, threadId, place, onChoose }: UnseenPicturesProps) {
  const { tr } = useI18n();
  const [isSaving, setIsSaving] = useState(false);
  if (unseen.length === 0) return null;

  async function save(): Promise<void> {
    setIsSaving(true);
    try {
      onChoose(unseen, await saveToProject(unseen, threadId, place));
    } catch (e) {
      toast(pictureError(e), 'error');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Callout
      tone="warning"
      title={tr('Ten agent nie widzi obrazów.')}
      testId="chat-unseen"
      actions={(
        <>
          <Button size="sm" loading={isSaving} testId="chat-unseen-save" onClick={() => void save()}>{tr('Zapisz w projekcie')}</Button>
          <Button size="sm" variant="ghost" disabled={isSaving} testId="chat-unseen-remove" onClick={() => onChoose(unseen, [])}>{tr('Usuń z wiadomości')}</Button>
        </>
      )}
    >
      {tr('Zapisz obraz w projekcie, a agent dostanie jego ścieżkę. Możesz też wysłać wiadomość bez obrazu.')}
    </Callout>
  );
}
