/**
 * Where an `img` of the chat gets its picture. A small one of a thread comes from the address of the app. A large one would take
 * the memory of all its pixels for a few hundred on the screen, so the chat draws a small copy of it, and only one picture at a
 * time in the whole window is unpacked for that. The pictures of a draft have no address: they are read.
 */
import { useEffect, useRef, useState } from 'react';
import { mediaUrl, type ChatMedia, type MediaOwner } from '../../../shared/chatMedia';
import type { MessageKey } from '../../../shared/i18n';
import { REMOVED, useMediaRemoval } from './removedMedia';

/** Up to here a picture is drawn as it is. */
export const DRAWN_AS_IS = 2_500_000;
/** The longer side of a small copy. */
export const SMALL_SIDE = 960;
/** How many addresses of read pictures are kept, those used last. */
const KEPT = 64;

type Sized = Pick<ChatMedia, 'width' | 'height'>;

const isLarge = ({ width = 0, height = 0 }: Sized): boolean => width * height > DRAWN_AS_IS;

/** The address of a picture that needs no reading, else `null`. */
export const directUrl = (owner: MediaOwner, media: Sized & Pick<ChatMedia, 'id'>): string | null =>
  'thread' in owner && !isLarge(media) ? mediaUrl(window.mc.platform, owner.thread, media.id) : null;

/** The content of a picture as a new address; whoever asks revokes it. */
export async function readPicture(owner: MediaOwner, media: Pick<ChatMedia, 'id' | 'mime'>): Promise<Blob> {
  const result = await window.mc.chat.media.read(owner, media.id);
  if (!result.ok) throw new Error(result.message ?? result.code);
  return new Blob([result.data as BlobPart], { type: media.mime });
}

/** What the service says of a file that is not there. */
const GONE: readonly MessageKey[] = ['Tego pliku już nie ma.', 'Ten plik usunięto, aby zwolnić miejsce.', 'Ten plik usunięto z czatu.'];

/** Why a picture is not drawn, for the user: the service is asked whether its file is still there. */
export async function pictureProblem(owner: MediaOwner, { id }: Pick<ChatMedia, 'id'>): Promise<MessageKey> {
  const result = await window.mc.chat.media.read(owner, id).catch(() => null);
  const why = result?.ok === false ? GONE.find((key) => key === result.key) : undefined;
  return why ?? 'Nie udało się pokazać tego obrazu.';
}

async function smaller(whole: Blob, media: ChatMedia): Promise<Blob> {
  const bitmap = await createImageBitmap(whole);
  try {
    const scale = Math.min(1, SMALL_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no canvas');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Only a photo has no transparent parts for sure.
    const type = media.mime === 'image/jpeg' ? media.mime : 'image/png';
    return await new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), type, 0.85));
  } finally {
    bitmap.close();
  }
}

/** The tail of the pictures that wait for each other. */
let last: Promise<unknown> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = last.then(work, work);
  last = mine.catch(() => {});
  return mine;
}

interface Kept {
  url: Promise<string>;
  /** The rows that wait for it or show it. */
  users: number;
}

/** A Map keeps the order of insertion: the first one was used longest ago. */
const kept = new Map<string, Kept>();

const keyOf = (owner: MediaOwner, { id }: Pick<ChatMedia, 'id'>): string => `${'thread' in owner ? owner.thread : owner.draft}/${id}`;

function forgetOld(): void {
  for (const [key, entry] of kept) {
    if (kept.size <= KEPT) return;
    if (entry.users > 0) continue;
    kept.delete(key);
    entry.url.then((url) => URL.revokeObjectURL(url), () => {});
  }
}

/**
 * The address of a picture that has to be read, for as long as the caller wants it: call `done` then. One that nobody waits for
 * any more when its turn comes (the user scrolled past it) is not made.
 */
export function readUrl(owner: MediaOwner, media: ChatMedia): { url: Promise<string>; done: () => void } {
  const key = keyOf(owner, media);
  let entry = kept.get(key);
  if (!entry) {
    const mine: Kept = {
      users: 0,
      url: inTurn(async () => {
        if (mine.users === 0) throw new Error('not wanted');
        const whole = await readPicture(owner, media);
        return URL.createObjectURL(isLarge(media) ? await smaller(whole, media) : whole);
      }),
    };
    // What failed is tried again by the next row that shows it.
    mine.url.catch(() => { if (kept.get(key) === mine) kept.delete(key); });
    entry = mine;
  }
  const mine = entry;
  mine.users++;
  kept.delete(key);
  kept.set(key, mine);
  forgetOld();
  let isDone = false;
  return {
    url: mine.url,
    done: () => {
      if (isDone) return;
      isDone = true;
      mine.users--;
    },
  };
}

export interface PictureSource {
  /** `null` while it is read. */
  src: string | null;
  /** Why there is none. */
  problem: MessageKey | null;
  /** unimux took it away. */
  isRemoved: boolean;
  /** For `onError` of the `img`. */
  onError: () => void;
}

/** What an `img` draws for `media`; nothing is read while `isAsked` is false or its file is taken away. */
export function usePicture(owner: MediaOwner, media: ChatMedia, isAsked = true): PictureSource {
  const key = keyOf(owner, media);
  const removal = useMediaRemoval('thread' in owner ? owner.thread : null, media.id);
  const isWanted = isAsked && removal === null;
  const direct = isWanted ? directUrl(owner, media) : null;
  const [read, setRead] = useState<{ key: string; src: string | null; problem: MessageKey | null }>({ key, src: null, problem: null });
  const shown = useRef(key);
  shown.current = key;
  const onError = () => void pictureProblem(owner, media).then((problem) => { if (shown.current === key) setRead({ key, src: null, problem }); });
  useEffect(() => {
    if (!isWanted || direct !== null) return undefined;
    let isShown = true;
    const { url, done } = readUrl(owner, media);
    url.then(
      (src) => { if (isShown) setRead({ key, src, problem: null }); },
      () => { if (isShown) onError(); },
    );
    return () => {
      isShown = false;
      done();
    };
  }, [key, isWanted, direct]);
  // The same picture may come again; what went wrong while it was away says nothing then.
  useEffect(() => (removal === null ? undefined : () => setRead({ key: '', src: null, problem: null })), [removal]);
  if (removal !== null) return { src: null, problem: REMOVED[removal], isRemoved: true, onError };
  const known = read.key === key ? read : { src: null, problem: null };
  return { src: known.problem ? null : direct ?? known.src, problem: known.problem, isRemoved: false, onError };
}
