/** Pictures and files in the chat: one picture with its proportions, several as tiles, and a line for each file. */
import { useState } from 'react';
import { isDrawnAtOnce, type ChatMedia, type MediaOrigin, type MediaOwner } from '../../../../shared/chatMedia';
import { formatBytes } from '../../../../shared/sftpView';
import type { MessageKey } from '../../../../shared/i18n';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { openMenuAt } from '../../ui/ContextMenu';
import { cx } from '../../ui/cx';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { mediaMenu, openMedia, revealMedia } from '../mediaActions';
import { MediaRemovedNote } from '../MediaRemovedNote';
import { isPicture, pictureFrame, TILES_SHOWN, type TileSize } from '../mediaLayout';
import { usePicture } from '../mediaThumb';
import { openMediaViewer } from '../MediaViewer';
import type { CardProps } from './entries';
import { useRowThread } from './threadContext';
import './mediaCard.css';

/** Where it came from, for who cannot see the row around it. */
const ORIGINS: Partial<Record<MediaOrigin, MessageKey>> = {
  handedOver: 'od agenta',
  generated: 'utworzony przez agenta',
  viewed: 'agent go obejrzał',
};

/** The name of a file: in a narrow place it loses its middle, never the extension, which tells what it is. */
export function MediaName({ name }: { name: string }) {
  const dot = name.lastIndexOf('.');
  const at = dot > 0 && name.length - dot <= 12 ? dot : name.length;
  return <bdi className="chat-media__name" title={name}><span>{name.slice(0, at)}</span><span>{name.slice(at)}</span></bdi>;
}

/** What stands in for a picture. */
function PlainPicture({ name, note, isRemoved }: { name: string; note: string; isRemoved: boolean }) {
  return (
    <span className={cx('chat-media__plain', isRemoved && 'is-removed')}>
      <Icon name="capture" size={16} />
      <MediaName name={name} />
      <span className="chat-media__note" data-testid={isRemoved ? 'chat-media-removed' : undefined}>{note}</span>
    </span>
  );
}

interface PictureProps {
  owner: MediaOwner;
  /** The pictures the viewer goes through. */
  items: readonly ChatMedia[];
  at: number;
  /** How many more there are after the last one shown. */
  more?: number;
  /** Alone in its row, in its own proportions. */
  isAlone?: boolean;
}

/** One picture: a click opens it in the viewer. */
export function MediaPicture({ owner, items, at, more = 0, isAlone = false }: PictureProps) {
  const { tr } = useI18n();
  const media = items[at];
  const isWaiting = !isDrawnAtOnce(media);
  const { src, problem, isRemoved, onError } = usePicture(owner, media, !isWaiting);
  const note = problem ? tr(problem) : isWaiting ? tr('Duży obraz. Kliknij, żeby go zobaczyć.') : null;
  const origin = ORIGINS[media.origin];
  const box = pictureFrame(media);
  const isSmall = (media.width ?? 0) < 160 && (media.height ?? 0) < 160;
  return (
    <span
      className={cx('chat-media__picture', isAlone && 'chat-media__picture--alone', note !== null && 'is-plain', isSmall && 'is-small')}
      style={isAlone && note === null ? { width: box.width, aspectRatio: `${box.width} / ${box.height}` } : undefined}
    >
      <Button
        variant="ghost"
        aria-label={[media.name, origin && tr(origin), note, more > 0 && tr('i jeszcze {count}', { count: more })].filter(Boolean).join(', ')}
        aria-haspopup="dialog"
        title={isAlone && note !== null ? undefined : [media.name, note].filter(Boolean).join(': ')}
        testId={`chat-media-${media.id}`}
        onClick={() => openMediaViewer(owner, items, at)}
      >
        {note !== null
          ? <PlainPicture name={media.name} note={note} isRemoved={isRemoved} />
          : src !== null && <img src={src} alt="" loading={src.startsWith('blob:') ? undefined : 'lazy'} decoding="async" draggable={false} onError={onError} />}
        {more > 0 && <span className="chat-media__more" aria-hidden="true">+{more}</span>}
      </Button>
    </span>
  );
}

const TILES: Record<TileSize, string> = { lg: 'chat-media__tiles--lg', md: 'chat-media__tiles--md', sm: 'chat-media__tiles--sm' };

/** Pictures as square tiles; a click opens the viewer with all of them. Files among `items` are left out. */
export function MediaThumbs({ owner, items, size = 'sm', max = TILES_SHOWN }: { owner: MediaOwner; items: readonly ChatMedia[]; size?: TileSize; max?: number }) {
  const pictures = items.filter(isPicture);
  if (pictures.length === 0) return null;
  const shown = pictures.slice(0, max);
  return (
    <div className={cx('chat-media__tiles', TILES[size])}>
      {shown.map((media, i) => (
        <MediaPicture key={media.id} owner={owner} items={pictures} at={i} more={i === max - 1 ? pictures.length - shown.length : 0} />
      ))}
    </div>
  );
}

function FileLine({ threadId, media }: { threadId: string; media: ChatMedia }) {
  const { tr, language } = useI18n();
  const [isCopy, setIsCopy] = useState(false);
  const { name, size } = media;
  const about = [formatBytes(size, language), isCopy && tr('kopia z czatu')].filter(Boolean).join(' · ');
  return (
    <li className="chat-media__file" data-testid={`chat-media-${media.id}`}>
      <Icon name="file" size={16} />
      <div className="chat-media__about">
        <MediaName name={name} />
        <span className="chat-media__note">{about}</span>
        <MediaRemovedNote threadId={threadId} mediaId={media.id} />
      </div>
      <Button size="sm" aria-label={`${tr('Otwórz')}: ${name}`} testId={`chat-media-open-${media.id}`} onClick={() => void openMedia(threadId, media).then(setIsCopy)}>{tr('Otwórz')}</Button>
      <IconButton className="chat-media__reveal" size="sm" icon="folder" label={tr('Pokaż w menedżerze plików')} testId={`chat-media-reveal-${media.id}`} onClick={() => void revealMedia(threadId, media).then(setIsCopy)} />
      <IconButton size="sm" icon="more-horizontal" label={tr('Więcej')} aria-haspopup="menu" testId={`chat-media-menu-${media.id}`} onClick={(e) => openMenuAt(e.currentTarget, mediaMenu(threadId, media))} />
    </li>
  );
}

/** The files among `items`, one line each. Pictures are left out. */
export function MediaFiles({ threadId, items }: { threadId: string; items: readonly ChatMedia[] }) {
  const files = items.filter((media) => !isPicture(media));
  if (files.length === 0) return null;
  return (
    <Card padding="none" className="chat-media__files">
      <ul>{files.map((media) => <FileLine key={media.id} threadId={threadId} media={media} />)}</ul>
    </Card>
  );
}

/** What the agent shows in a row of its own. */
export function MediaCard({ entry: { item } }: CardProps<'media'>) {
  const threadId = useRowThread();
  const pictures = item.items.filter(isPicture);
  const owner = { thread: threadId };
  return (
    <figure className="chat-media">
      {pictures.length === 1 ? <MediaPicture owner={owner} items={pictures} at={0} isAlone /> : <MediaThumbs owner={owner} items={pictures} size="lg" />}
      <MediaFiles threadId={threadId} items={item.items} />
      {item.caption && <figcaption dir="auto">{item.caption}</figcaption>}
    </figure>
  );
}
