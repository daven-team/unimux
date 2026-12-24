/** The pictures of a message, large: one at a time, with zoom. It hangs on the chat, not on the row, which the list may drop. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { create } from 'zustand';
import { mediaUrl, type ChatMedia, type MediaOwner, type MediaRemoval } from '../../../shared/chatMedia';
import type { MessageKey } from '../../../shared/i18n';
import { formatBytes } from '../../../shared/sftpView';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { IconButton } from '../ui/IconButton';
import { Spinner } from '../ui/Spinner';
import { revealMedia, saveMedia } from './mediaActions';
import { pictureProblem, readPicture } from './mediaThumb';
import { useMediaRemoval } from './removedMedia';
import './mediaViewer.css';

const useViewer = create<{ shown: { owner: MediaOwner; items: readonly ChatMedia[]; at: number } | null }>(() => ({ shown: null }));

/** Shows `items[at]` large; the arrows go through the rest of `items`, which are all pictures of one owner. */
export function openMediaViewer(owner: MediaOwner, items: readonly ChatMedia[], at: number): void {
  if (items[at]) useViewer.setState({ shown: { owner, items, at } });
}

function closeViewer(): void {
  useViewer.setState({ shown: null });
  // The focus goes back to the picture. One whose row is gone leaves it nowhere.
  setTimeout(() => {
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('[data-testid="chat-list"]')?.focus({ preventScroll: true });
  });
}

/** What stands in place of a picture that unimux took away. */
const GONE: Record<MediaRemoval, MessageKey> = { user: 'Ten plik usunięto z czatu.', space: 'Ten plik usunięto, aby zwolnić miejsce.' };

/** 1 shows the whole picture. */
const MAX_ZOOM = 16;
const ZOOM_STEP = 1.5;
/** How far Shift and an arrow move a picture that is larger than its place. */
const PAN_PX = 80;

/** The whole picture, whatever its size: the user asked for it. */
function useWhole(owner: MediaOwner, media: ChatMedia): { src: string | null; problem: MessageKey | null; onError: () => void } {
  const direct = 'thread' in owner ? mediaUrl(window.mc.platform, owner.thread, media.id) : null;
  const [read, setRead] = useState<string | null>(null);
  const [failed, setProblem] = useState<MessageKey | null>(null);
  // The page still draws a picture it had loaded when its file is gone, so no error tells.
  const removal = useMediaRemoval('thread' in owner ? owner.thread : null, media.id);
  const problem = removal === null ? failed : GONE[removal];
  const onError = () => void pictureProblem(owner, media).then(setProblem);
  useEffect(() => {
    if (direct !== null) return undefined;
    let url: string | null = null;
    let isShown = true;
    readPicture(owner, media).then((blob) => {
      if (!isShown) return;
      url = URL.createObjectURL(blob);
      setRead(url);
    }, () => { if (isShown) onError(); });
    return () => {
      isShown = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, []);
  return { src: problem ? null : direct ?? read, problem, onError };
}

function WholePicture({ owner, media, zoom }: { owner: MediaOwner; media: ChatMedia; zoom: number }) {
  const { tr } = useI18n();
  const { src, problem, onError } = useWhole(owner, media);
  const [isLoaded, setIsLoaded] = useState(false);
  const { width = 1, height = 1 } = media;
  if (problem) return <p className="chat-viewer__missing">{tr(problem)}</p>;
  return (
    <>
      {!isLoaded && <Spinner className="chat-viewer__loading" size={16} label={tr('Wczytywanie…')} />}
      {src !== null && (
        <img
          src={src} alt={media.name} draggable={false} decoding="async" onLoad={() => setIsLoaded(true)} onError={onError}
          style={{ '--picture-w': width, '--picture-h': height, '--zoom': zoom } as CSSProperties}
        />
      )}
    </>
  );
}

/** Where the picture is drawn. It stays when another picture comes, as it has the focus. */
function Stage({ owner, media, zoom }: { owner: MediaOwner; media: ChatMedia; zoom: number }) {
  const stage = useRef<HTMLDivElement>(null);
  const before = useRef(zoom);
  // The middle of what is seen stays the middle.
  useLayoutEffect(() => {
    const el = stage.current!;
    const by = zoom / before.current;
    before.current = zoom;
    if (by === 1) return;
    el.scrollLeft = (el.scrollLeft + el.clientWidth / 2) * by - el.clientWidth / 2;
    el.scrollTop = (el.scrollTop + el.clientHeight / 2) * by - el.clientHeight / 2;
  }, [zoom]);
  return (
    <div ref={stage} className="chat-viewer__stage" role="group" aria-label={media.name} tabIndex={0} data-testid="chat-viewer-stage">
      <WholePicture key={media.id} owner={owner} media={media} zoom={zoom} />
    </div>
  );
}

function Viewer({ owner, items, at }: { owner: MediaOwner; items: readonly ChatMedia[]; at: number }) {
  const { tr, language } = useI18n();
  const [zoom, setZoom] = useState(1);
  const media = items[at];
  const threadId = 'thread' in owner ? owner.thread : null;

  function show(next: number): void {
    // Round and round: a button that turns off under the focus would take the keys with it.
    const index = (next + items.length) % items.length;
    if (index === at) return;
    setZoom(1);
    useViewer.setState({ shown: { owner, items, at: index } });
  }
  const zoomBy = (by: number) => setZoom((now) => Math.min(MAX_ZOOM, Math.max(1, now * by)));

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const stage = e.currentTarget.querySelector('.chat-viewer__stage');
    const pan = (left: number, top: number) => stage?.scrollBy({ left, top });
    const keys: Record<string, () => void> = {
      ArrowLeft: () => (e.shiftKey ? pan(-PAN_PX, 0) : show(at - 1)),
      ArrowRight: () => (e.shiftKey ? pan(PAN_PX, 0) : show(at + 1)),
      ArrowUp: () => pan(0, -PAN_PX),
      ArrowDown: () => pan(0, PAN_PX),
      Home: () => show(0),
      End: () => show(items.length - 1),
      '+': () => zoomBy(ZOOM_STEP),
      '=': () => zoomBy(ZOOM_STEP),
      '-': () => zoomBy(1 / ZOOM_STEP),
      _: () => zoomBy(1 / ZOOM_STEP),
      0: () => setZoom(1),
    };
    const act = Object.hasOwn(keys, e.key) ? keys[e.key] : undefined;
    if (!act) return;
    e.preventDefault();
    act();
  }

  const about = [
    items.length > 1 && tr('{n} z {total}', { n: at + 1, total: items.length }),
    media.width && media.height && `${media.width} × ${media.height}`,
    formatBytes(media.size, language),
  ].filter(Boolean).join(' · ');
  return (
    <Dialog
      open onClose={closeViewer} title={media.name} size="xl" className="chat-viewer" testId="chat-viewer" onKeyDown={onKeyDown}
      footer={(
        <>
          <span className="chat-viewer__about" role="status">{about}</span>
          {items.length > 1 && (
            <>
              <IconButton icon="chevron-left" label={tr('Poprzedni obraz')} testId="chat-viewer-previous" onClick={() => show(at - 1)} />
              <IconButton icon="chevron-right" label={tr('Następny obraz')} testId="chat-viewer-next" onClick={() => show(at + 1)} />
            </>
          )}
          <IconButton icon="minus" label={tr('Pomniejsz')} testId="chat-viewer-zoom-out" onClick={() => zoomBy(1 / ZOOM_STEP)} />
          <IconButton icon="plus" label={tr('Powiększ')} testId="chat-viewer-zoom-in" onClick={() => zoomBy(ZOOM_STEP)} />
          <IconButton icon="maximize" label={tr('Pokaż cały obraz')} testId="chat-viewer-fit" onClick={() => setZoom(1)} />
          {threadId !== null && (
            <>
              <IconButton icon="folder" label={tr('Pokaż w menedżerze plików')} testId="chat-viewer-reveal" onClick={() => void revealMedia(threadId, media)} />
              <Button icon="save" testId="chat-viewer-save" onClick={() => void saveMedia(threadId, media)}>{tr('Zapisz jako…')}</Button>
            </>
          )}
        </>
      )}
    >
      <Stage owner={owner} media={media} zoom={zoom} />
    </Dialog>
  );
}

/** Draws the viewer; mounted once, by the chat. */
export function MediaViewerHost() {
  const shown = useViewer((s) => s.shown);
  useEffect(() => () => useViewer.setState({ shown: null }), []);
  return shown && <Viewer {...shown} />;
}
