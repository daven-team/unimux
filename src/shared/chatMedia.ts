/**
 * Pictures and files of a chat (1.3.0): the mirror of Rust `unimux_chat::event::ChatMedia` and `unimux_chat::media`, whose
 * module doc has the rules. An event names a picture, its content comes from `mediaUrl` (an `img` of a thread) or from
 * `window.mc.chat.media.read` (drafts, and whoever needs the bytes). The page never gets the place of a copy.
 */
import type { ChatResult } from './chat';

/** `image`: the chat can draw it. Everything else, an SVG or a picture too large to draw too, is a `file`. */
export type MediaKind = 'image' | 'file';
export type MediaOrigin = 'handedOver' | 'toolResult' | 'generated' | 'viewed' | 'answer' | 'user';

export interface ChatMedia {
  id: string;
  /** Safe to show and to save under. */
  name: string;
  mime: string;
  size: number;
  sha256: string;
  /** As it is seen: after the turn of a turned photo. */
  width?: number;
  height?: number;
  /** Of a moving picture; counted up to 1000. */
  frames?: number;
  kind: MediaKind;
  origin: MediaOrigin;
  /** Where the original lies. For the user to read and copy: no call takes it. */
  sourcePath?: string;
  /** How the message writes it: the whole span. */
  src?: string;
  fromInternet?: boolean;
}

/** Whose a picture or a file is; a draft is a new uuid, one for each picture that waits in a composer. */
export type MediaOwner = { thread: string } | { draft: string };

/** Where the text of a link leads. `outside`: a file elsewhere on this computer, only to be shown in its folder. */
export type LinkTarget =
  | { kind: 'inside'; path: string; line?: number }
  | { kind: 'outside'; path: string }
  | { kind: 'refused'; reason: RefuseReason };

export type RefuseReason =
  | 'badPath' | 'network' | 'notFound' | 'notAFile' | 'private' | 'tooManyLinks' | 'changed' | 'unreadable';

/** Why unimux took a copy away: to save space, or because the user deleted what the chat kept. */
export type MediaRemoval = 'space' | 'user';

/** What the pictures and files of the chats take. */
export interface MediaUsage {
  /** What `clear` deletes. */
  bytes: number;
  /** Of messages that wait in a queue: it stays. */
  waitingBytes: number;
  /** Of threads that a damaged list may have lost: it stays. */
  lostBytes: number;
}

/** `window.mc.chat.media`. Every refusal has a `key`, a message for the user. */
export interface ChatMediaApi {
  /** Keeps a picture the user pasted. Anything but a picture of at most `PICTURE_BYTES` is refused. */
  add(owner: MediaOwner, bytes: Uint8Array, name: string): Promise<ChatResult<{ media: ChatMedia }>>;
  /**
   * Keeps a copy of a file: one the user dropped or chose in this run (each time it was dropped or chosen it can be added once;
   * a refusal does not count), or one in a project or in a worktree of a cell or a thread.
   */
  addPath(owner: MediaOwner, path: string): Promise<ChatResult<{ media: ChatMedia }>>;
  remove(owner: MediaOwner, mediaId: string): Promise<ChatResult<{ removed: boolean }>>;
  /** The content of a picture. A refusal tells apart one that is gone, one that is too large to be drawn, and no picture. */
  read(owner: MediaOwner, mediaId: string): Promise<ChatResult<{ media: ChatMedia; data: Uint8Array }>>;
  /**
   * Opens it with the program of the system. `isCopy`: the original is gone or changed, so what opened is a copy that can only
   * be read. Never set for what has no `sourcePath`, like a pasted picture: it had no original to lose.
   * `revealed`: a file that could run something is only shown in its folder.
   */
  open(threadId: string, mediaId: string): Promise<ChatResult<{ isCopy: boolean; revealed: boolean }>>;
  reveal(threadId: string, mediaId: string): Promise<ChatResult<{ isCopy: boolean }>>;
  /** Asks where to. `saved: false`: the user closed the question. */
  saveAs(threadId: string, mediaId: string): Promise<ChatResult<{ saved: boolean }>>;
  /** Saves a picture under a free name into the folder a thread works in, or the one of a project: for an agent that sees none. */
  saveToProject(owner: MediaOwner, mediaId: string, place: { thread: string } | { project: string }): Promise<ChatResult<{ path: string }>>;
  /** Tells which drafts a window still has: an old one that nobody has is cleared up, and none is before this was said once. */
  keepDrafts(drafts: readonly string[]): Promise<ChatResult<object>>;
  /** What one chat takes, or all of them. Counts anew with every call. */
  usage(threadId?: string): Promise<ChatResult<{ usage: MediaUsage }>>;
  /** Deletes what one chat keeps, or all of them; the chats stay. A message that waits in a queue keeps its own. */
  clear(threadId?: string): Promise<ChatResult<{ freed: number }>>;
  /** What of a chat is gone, by the id of the picture or file; `chat:mediaRemoved` tells when that changed. */
  removed(threadId: string): Promise<ChatResult<{ removed: Record<string, MediaRemoval> }>>;
}

/** The largest picture that is kept (Rust `PICTURE_BYTES`). */
export const PICTURE_BYTES = 20 * 1024 * 1024;
/** What the pictures of one draft take together (Rust `DRAFT_BYTES`). */
export const DRAFT_BYTES = 200 * 1024 * 1024;
/** A picture with more pixels, or a longer side, is drawn only after a click (Rust `DRAWN_PIXELS`, `DRAWN_SIDE`). */
export const DRAWN_PIXELS = 16_000_000;
export const DRAWN_SIDE = 8192;

/** Whether a picture is small enough to be drawn without a click. */
export const isDrawnAtOnce = ({ kind, width = 0, height = 0 }: Pick<ChatMedia, 'kind' | 'width' | 'height'>): boolean =>
  kind === 'image' && width * height <= DRAWN_PIXELS && Math.max(width, height) <= DRAWN_SIDE;

/** Whether a message only names it: the agent handed it over or the provider made it, so it has a card of its own in the turn. */
export const hasOwnCard = ({ origin, src }: Pick<ChatMedia, 'origin' | 'src'>): boolean => src !== undefined && origin !== 'answer';

/** The address an `img` draws a picture of a thread from. WebView2 serves an own scheme over http, WKWebView as it is. */
export const mediaUrl = (platform: string, threadId: string, mediaId: string): string =>
  `${platform === 'win32' ? 'http://unimux-media.localhost' : 'unimux-media://localhost'}/${encodeURIComponent(threadId)}/${encodeURIComponent(mediaId)}`;
