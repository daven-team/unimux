/** Pictures for a message: kept by unimux in a draft of their own until the message goes (`chat.media`), with a smaller copy for
 *  the agent where the picture is too large for it. */
import type { Attachment, ChatResult } from '../../../shared/chat';
import type { ChatMedia, MediaOwner } from '../../../shared/chatMedia';
import type { MessageKey } from '../../../shared/i18n';
import { tr } from '../i18n';
import { chatFailure } from './chatCall';
import { ChatRequestError, failureOf, failureText } from './chatErrors';
import { changeContent, contentOf } from './composerContent';
import { readPicture } from './mediaThumb';

/** The largest picture an agent takes (Rust `AGENT_PICTURE_BYTES`), and the longest side that still helps it. */
export const AGENT_BYTES = 5 * 1024 * 1024;
export const AGENT_SIDE = 2000;
/** In one message. */
export const MAX_PICTURES = 10;

const UNUSABLE: MessageKey = 'Agent nie może użyć tego obrazu. Działają PNG, JPG, GIF i WebP.';

/** The copy the agent gets: `null` is the picture itself, `'tooLarge'` one that moves, which cannot be made smaller here. */
export function smallerSize({ size, width = 0, height = 0, frames = 1 }: Pick<ChatMedia, 'size' | 'width' | 'height' | 'frames'>): { width: number; height: number } | 'tooLarge' | null {
  if (frames > 1) return size > AGENT_BYTES ? 'tooLarge' : null;
  const scale = Math.min(1, AGENT_SIDE / Math.max(width, height, 1));
  if (scale === 1 && size <= AGENT_BYTES) return null;
  const scaled = (side: number): number => Math.max(1, Math.round(side * scale));
  return { width: scaled(width), height: scaled(height) };
}

/** Draws a picture anew, as small as the agent needs it. */
async function redraw(source: Blob, size: { width: number; height: number } | null, isPhoto: boolean): Promise<Blob> {
  const bitmap = await createImageBitmap(source);
  try {
    const { width, height } = size ?? bitmap;
    const canvas = document.createElement('canvas');
    // A photo never needs more than one round, a picture full of noise may.
    for (let scale = 1; scale > 0.1; scale *= 0.7) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const pen = canvas.getContext('2d');
      if (!pen) break;
      pen.imageSmoothingQuality = 'high';
      // PNG keeps letters sharp and what is transparent. JPEG has nothing transparent, so white stands there.
      for (const type of isPhoto ? ['image/jpeg'] : ['image/png', 'image/jpeg']) {
        if (type === 'image/jpeg') {
          pen.fillStyle = 'white';
          pen.fillRect(0, 0, canvas.width, canvas.height);
        }
        pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const drawn = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, type, 0.9); });
        if (drawn && drawn.size <= AGENT_BYTES) return drawn;
      }
    }
    throw new Error('the picture stays too large');
  } finally {
    bitmap.close();
  }
}

const bytesOf = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer());

async function got<T>(call: Promise<ChatResult<T>>): Promise<Extract<ChatResult<T>, { ok: true }>> {
  const result = await call;
  if (!result.ok) throw new ChatRequestError(result);
  return result as Extract<ChatResult<T>, { ok: true }>;
}

const refuse = (key: MessageKey): never => { throw new ChatRequestError({ code: 'refused', key }); };

/** Who has a picture: its draft, or the thread that a message comes back from. */
export const ownerOf = ({ draft }: Attachment, threadId: string | null): MediaOwner => (draft === undefined ? { thread: threadId ?? '' } : { draft });

/** Deletes what the drafts of `attachments` have. */
export function dropPictures(attachments: readonly Attachment[]): void {
  for (const { draft, media, small } of attachments) {
    if (draft === undefined) continue;
    for (const kept of [media, small]) {
      // One that stays is removed with the drafts nobody sent.
      if (kept) void chatFailure(() => window.mc.chat.media.remove({ draft }, kept.id));
    }
  }
}

/** When each picture was given to its composer. One of an earlier message or run has no turn and stands before the others. */
const turns = new WeakMap<Attachment, number>();
let lastTurn = 0;

/** `attachments` with `added` in the order the user gave them: a small picture is ready before a large one. */
function inOrder(attachments: readonly Attachment[], added: Attachment, turn: number): Attachment[] {
  turns.set(added, turn);
  const isLater = (a: Attachment): boolean => (turns.get(a) ?? 0) > turn;
  return [...attachments.filter((a) => !isLater(a)), added, ...attachments.filter(isLater)];
}

/** Adds a picture to the message of a composer. A rejection says why it cannot go to an agent as a picture. */
async function addPicture(key: string, path: string | null, keep: (owner: MediaOwner) => Promise<{ media: ChatMedia; source?: Blob }>): Promise<void> {
  const { attachments, adding = 0 } = contentOf(key);
  if (attachments.length + adding >= MAX_PICTURES) {
    throw new Error(tr('W jednej wiadomości może być najwyżej tyle obrazów: {count}.', { count: MAX_PICTURES }));
  }
  const turn = ++lastTurn;
  // Before anything is waited for: a message that is sent now goes with the picture.
  changeContent(key, { adding: adding + 1 });
  const draft = crypto.randomUUID();
  const owner = { draft };
  let added: Attachment | null = null;
  try {
    const { media, source } = await keep(owner);
    added = { kind: 'image', path: path ?? media.name, mime: media.mime, media, draft };
    if (media.kind !== 'image') refuse(UNUSABLE);
    const size = smallerSize(media);
    if (size === 'tooLarge') refuse('Ten ruchomy obraz jest za duży dla agenta. Limit to 5 MB.');
    else if (size) {
      const drawn = await redraw(source ?? await readPicture(owner, media), size, media.mime === 'image/jpeg').catch(() => null);
      if (drawn) added.small = (await got(window.mc.chat.media.add(owner, await bytesOf(drawn), media.name))).media;
      // As it is, one with too many pixels is still taken.
      else if (media.size > AGENT_BYTES) refuse(UNUSABLE);
    }
    changeContent(key, { attachments: inOrder(contentOf(key).attachments, added, turn) });
  } catch (e) {
    if (added) dropPictures([added]);
    throw e;
  } finally {
    changeContent(key, { adding: Math.max(0, (contentOf(key).adding ?? 1) - 1) });
  }
}

/** What to tell the user about a picture that was not added. */
export const pictureError = (e: unknown): string => (e instanceof ChatRequestError ? tr(failureText(failureOf(e))) : e instanceof Error ? e.message : String(e));

const KEPT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** The name of a screenshot says nothing: every one is "image.png". */
function nameOf(file: File): string {
  if (file.name && !/^(image|unknown|blob)?\.?\w{0,4}$/i.test(file.name)) return file.name;
  const time = new Date().toTimeString().slice(0, 8).replaceAll(':', '.');
  return `${tr('Obraz {time}', { time })}.${file.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'}`;
}

/** Adds a picture from the clipboard. One of another type, like a BMP, becomes a PNG where the window can draw it. */
export const addPasted = (key: string, file: File): Promise<void> => addPicture(key, null, async (owner) => {
  let source: Blob = file;
  let name = nameOf(file);
  if (!KEPT_TYPES.includes(file.type)) {
    source = await redraw(file, null, false).catch(() => refuse(UNUSABLE));
    name = name.replace(/(\.[^.]*)?$/, source.type === 'image/jpeg' ? '.jpg' : '.png');
  }
  const { media } = await got(window.mc.chat.media.add(owner, await bytesOf(source), name));
  return { media, source };
});

/** Adds a file the user dropped or chose. */
export const addPictureFile = (key: string, abs: string): Promise<void> => addPicture(key, abs, (owner) => got(window.mc.chat.media.addPath(owner, abs)));

/** Saves pictures into the folder of a thread or a project; their paths there. */
export async function saveToProject(attachments: readonly Attachment[], threadId: string | null, place: { thread: string } | { project: string }): Promise<string[]> {
  const paths: string[] = [];
  for (const attachment of attachments) {
    if (attachment.media) paths.push((await got(window.mc.chat.media.saveToProject(ownerOf(attachment, threadId), attachment.media.id, place))).path);
  }
  return paths;
}
