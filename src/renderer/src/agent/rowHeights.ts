/** The heights of the message list's rows: measured when a row is drawn, estimated by its kind before that. */
import { hasOwnCard, isDrawnAtOnce } from '../../../shared/chatMedia';
import { filesHeight, isPicture, MEDIA_GAP, mediaHeight, PICTURE_LEAST, pictureHeight, STEP_TILES_SHOWN, tilesHeight } from './mediaLayout';
import { isLongQuote } from './quotes';
import type { ChatRow, RowKind } from './threadModel';

const ESTIMATES: Partial<Record<RowKind, number>> = {
  user: 56, assistant: 96, work: 36, automatic: 36, approval: 28, question: 28, stopped: 40, error: 52, missed: 76, helpers: 40, results: 40, madeAgent: 60,
};
const OTHER_ESTIMATE = 48;

/** The space under a row and inside a bubble (`messageList.css`, `cards.css`). */
const ROW_GAP = 12;
/** One step, and the line above a message that says when it was written. */
const STEP_LINE = 28;
const STAMP = 28;
const BUBBLE_SIDES = 24;
/** Each request more in the row of those nobody answered. */
const MISSED_LINE = 20;

/** How wide a bubble gets, and about how wide a letter of a quote is; the lines of a quote, the space around it and the button of
 *  a long one (`quotes.css`). */
const BUBBLE_WIDTH = 0.72;
const QUOTE_LETTER = 6.2;
const QUOTE_BAR = 10;
const QUOTE_LINE = 18;
const QUOTE_GAP = 6;
const QUOTE_FOLDED = 3 * QUOTE_LINE + 26;

/** About how high a quote is before it is drawn: a long one is folded, so it never is far off. */
function quoteHeight(text: string, width: number): number {
  if (isLongQuote(text)) return QUOTE_FOLDED + QUOTE_GAP;
  const letters = Math.max(20, (width * BUBBLE_WIDTH - BUBBLE_SIDES - QUOTE_BAR) / QUOTE_LETTER);
  return text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / letters)), 0) * QUOTE_LINE + QUOTE_GAP;
}

/** The pictures of a row are as high as their sizes say, long before they are loaded. `width`: that of the list. */
export function estimateRowHeight({ kind, media = [], quotes = [], entryIds = [], stamp }: Pick<ChatRow, 'kind' | 'media' | 'quotes'> & Partial<Pick<ChatRow, 'entryIds' | 'stamp'>>, width: number): number {
  if (kind === 'media' && media.length > 0) return mediaHeight(media, width) + ROW_GAP;
  const plain = quotes.reduce((sum, text) => sum + quoteHeight(text, width), kind === 'steps' ? entryIds.length * STEP_LINE + ROW_GAP
    : (ESTIMATES[kind] ?? OTHER_ESTIMATE) + (stamp === undefined ? 0 : STAMP) + (kind === 'missed' ? Math.max(0, entryIds.length - 1) * MISSED_LINE : 0));
  if (media.length === 0) return plain;
  if (kind === 'user') return plain + tilesHeight(media.filter(isPicture).length, 'md', width * BUBBLE_WIDTH - BUBBLE_SIDES);
  if (kind === 'assistant') {
    const own = media.filter((m) => !hasOwnCard(m));
    const pictures = own.filter(isPicture);
    return plain + filesHeight(own.length - pictures.length) + pictures.reduce((sum, m) => sum + (isDrawnAtOnce(m) ? pictureHeight(m, width) : PICTURE_LEAST) + MEDIA_GAP, 0);
  }
  // The steps.
  const pictures = Math.min(media.filter(isPicture).length, STEP_TILES_SHOWN);
  const parts = [tilesHeight(pictures, 'sm', width), filesHeight(media.filter((m) => !isPicture(m)).length)];
  return plain + parts.reduce((sum, height) => sum + (height > 0 ? height + MEDIA_GAP : 0), 0);
}

/** Smaller differences come from rounding and are no change. */
const SAME_PX = 0.1;

export class RowHeightCache {
  /** By row key; only the version measured last, as a streaming row gets a new one with every frame. */
  private readonly heights = new Map<string, { version: number; px: number }>();
  private width = 0;

  constructor(private readonly estimate: (row: ChatRow, width: number) => number) {}

  /** The measured height of this version of the row, else the estimate. */
  height(row: ChatRow): number {
    const known = this.heights.get(row.key);
    return known?.version === row.version ? known.px : this.estimate(row, this.width);
  }

  /**
   * The height to lay the row out with before this version of it is measured: that of the version before. With the estimate
   * a long message would shrink and grow back on every frame it streams, and rows far above it would be drawn for nothing.
   */
  expected(row: ChatRow): number {
    return this.heights.get(row.key)?.px ?? this.estimate(row, this.width);
  }

  /** Stores a height; true when it is not the expected one, so the list has to be laid out again. */
  measured(row: ChatRow, px: number): boolean {
    const changed = Math.abs(px - this.expected(row)) > SAME_PX;
    this.heights.set(row.key, { version: row.version, px });
    return changed;
  }

  /** Another width wraps the text anew: every height is forgotten. */
  setWidth(px: number): void {
    if (Math.abs(px - this.width) <= 1) return;
    this.width = px;
    this.heights.clear();
  }
}
