/** The pictures of a message that is being written, and the choices for those that the agent cannot see. */
import { useEffect, useState } from 'react';
import type { Attachment } from '../../../shared/chat';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Spinner } from '../ui/Spinner';
import { fileName } from './chatText';
import { isPasted } from './composerLogic';
import { ownerOf, pictureError, readPicture, saveToProject } from './pictureCopy';
import './pictures.css';

type Preview = { url: string } | 'missing' | null;

/** The content of a kept picture for an `img`; `null` while it is read. */
function usePreview(attachment: Attachment, threadId: string | null): Preview {
  const [preview, setPreview] = useState<Preview>(null);
  const { media, draft } = attachment;
  useEffect(() => {
    if (!media) return undefined;
    let url: string | null = null;
    let isShown = true;
    readPicture(ownerOf(attachment, threadId), media).then((blob) => {
      if (!isShown) return;
      url = URL.createObjectURL(blob);
      setPreview({ url });
    }, () => { if (isShown) setPreview('missing'); });
    return () => {
      isShown = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [media?.id, draft, threadId]);
  return media ? preview : 'missing';
}

interface PictureProps {
  attachment: Attachment;
  threadId: string | null;
  testId: string;
  onRemove: () => void;
}

function Picture({ attachment, threadId, testId, onRemove }: PictureProps) {
  const { tr } = useI18n();
  const preview = usePreview(attachment, threadId);
  const [isLarge, setIsLarge] = useState(false);
  const name = attachment.media?.name ?? fileName(attachment.path);
  const drawn = preview !== null && preview !== 'missing' ? preview.url : null;
  return (
    <li className="chat-picture" data-testid={testId}>
      <Button
        variant="ghost"
        className="chat-picture__open"
        aria-label={tr('Powiększ obraz {name}', { name })}
        title={preview === 'missing' && attachment.media ? tr('Tego obrazu już nie ma.') : name}
        disabled={drawn === null}
        onClick={() => setIsLarge(true)}
      >
        {drawn !== null ? <img src={drawn} alt="" draggable={false} /> : preview === null ? <Spinner size={16} /> : <Icon name="capture" size={16} />}
      </Button>
      <IconButton className="chat-picture__remove" icon="close" size="sm" variant="secondary" label={tr('Usuń obraz {name}', { name })} testId={`${testId}-remove`} onClick={onRemove} />
      <Dialog open={isLarge && drawn !== null} onClose={() => setIsLarge(false)} title={name} size="xl" testId="chat-picture-large">
        <img className="chat-picture__large" src={drawn ?? undefined} alt={name} />
      </Dialog>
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
        <li key={`adding-${i}`} className="chat-picture" data-testid="chat-attach-adding"><Spinner size={16} label={tr('Dodaję obraz')} /></li>
      ))}
    </ul>
  );
}

interface UnseenPicturesProps {
  attachments: readonly Attachment[];
  threadId: string | null;
  place: { thread: string } | { project: string };
  /** The message goes on without `gone`; `paths`: where they were saved. */
  onChoose: (gone: readonly Attachment[], paths: string[]) => void;
}

/** What to do with pasted pictures when the agent sees none. */
export function UnseenPictures({ attachments, threadId, place, onChoose }: UnseenPicturesProps) {
  const { tr } = useI18n();
  const [isSaving, setIsSaving] = useState(false);
  const unseen = attachments.filter(isPasted);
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
