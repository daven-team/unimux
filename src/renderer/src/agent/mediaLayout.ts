/** The sizes of pictures and files in the chat. The rows of the list count with them before a picture is there, so nothing jumps when it comes. */
import { isDrawnAtOnce, type ChatMedia } from '../../../shared/chatMedia';

/** One picture alone is drawn inside this, never larger than it is. */
export const PICTURE_WIDTH = 480;
export const PICTURE_HEIGHT = 360;
/** Smaller than this nothing can be clicked. */
export const PICTURE_LEAST = 48;
/** What stands in for a picture that waits for a click or is gone. */
export const PLAIN_HEIGHT = 120;
/** The sides of the tiles: several pictures of a message, those of a user's message, those of a step. */
export const TILE = { lg: 160, md: 96, sm: 64 } as const;
export type TileSize = keyof typeof TILE;
/** The tiles of one message before "+n". */
export const TILES_SHOWN = 8;
/** The same for the steps of the agent: they say what it did, the answer is what counts. */
export const STEP_TILES_SHOWN = 4;
/** Between tiles and between the parts of a card (--space-4). */
export const MEDIA_GAP = 8;
/** One line of a file card, and the border around all of them. */
export const FILE_LINE = 48;
const CARD_BORDER = 2;

type Sized = Pick<ChatMedia, 'width' | 'height'>;

export const isPicture = ({ kind }: Pick<ChatMedia, 'kind'>): boolean => kind === 'image';

/** The box of a picture that stands alone, with room for it. */
export function pictureBox({ width = 0, height = 0 }: Sized): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: PICTURE_LEAST, height: PICTURE_LEAST };
  const scale = Math.min(1, PICTURE_WIDTH / width, PICTURE_HEIGHT / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The same box where it can be clicked: a very narrow or flat picture stands in the middle of a wider or higher one. */
export function pictureFrame(media: Sized): { width: number; height: number } {
  const { width, height } = pictureBox(media);
  return { width: Math.max(PICTURE_LEAST, width), height: Math.max(PICTURE_LEAST, height) };
}

/** How high it is in a list of `room` px. */
export function pictureHeight(media: Sized, room: number): number {
  const box = pictureFrame(media);
  const drawn = room > 0 ? Math.min(box.width, room) : box.width;
  return Math.max(PICTURE_LEAST, box.height * drawn / box.width);
}

/** The height of `count` tiles that fill rows of `room` px. The large ones get smaller before they stand one under another. */
export function tilesHeight(count: number, size: TileSize, room: number): number {
  if (count === 0) return 0;
  const side = size === 'lg' && room > 0 ? Math.min(TILE.lg, (room - MEDIA_GAP) / 2) : TILE[size];
  const columns = Math.max(1, Math.floor((room + MEDIA_GAP) / (side + MEDIA_GAP)));
  const rows = Math.ceil(count / columns);
  return rows * side + (rows - 1) * MEDIA_GAP;
}

export const filesHeight = (count: number): number => (count === 0 ? 0 : count * FILE_LINE + CARD_BORDER);

/** The height of what the agent shows in a row of its own, without a caption. */
export function mediaHeight(items: readonly ChatMedia[], room: number): number {
  const pictures = items.filter(isPicture);
  const files = items.length - pictures.length;
  const alone = pictures.length === 1 ? pictures[0] : null;
  const drawn = alone ? (isDrawnAtOnce(alone) ? pictureHeight(alone, room) : PLAIN_HEIGHT) : tilesHeight(Math.min(pictures.length, TILES_SHOWN), 'lg', room);
  return drawn + filesHeight(files) + (drawn > 0 && files > 0 ? MEDIA_GAP : 0);
}
