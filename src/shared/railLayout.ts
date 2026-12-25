// How much of the rail fits (1.3.0, plan 03 SH-2.2): the home tile and the "..." tile always stay, the pinned tiles take
// the slots that are left in rail order (the rest is reached through the "..." menu), and while there are limit rings one
// ring slot is kept before the tiles take the rest; the rings get the height that is left over.

/** One tile of the rail: its height plus the gap after it (`.rail-tile` 36 px, `.rail-tiles` gap 2 px). */
export const RAIL_TILE_PX = 38;
/** The padding of the tile column, top and bottom together. */
export const RAIL_PAD_PX = 12;
/** One limit ring with its spacing. */
export const RING_SLOT_PX = 40;

/** The line between the tools and the pages (`.rail-divider`: 1 px and its margins) with one more gap of `.rail-tiles`. */
export const RAIL_DIVIDER_PX = 11;

/** The home tile and the "..." tile. */
const FIXED_TILES = 2;

/**
 * `height`: the rail's height in px; `pinned`: the pinned tiles other than the home; `tools`: how many of them, the first
 * ones, are tools (the pages follow under a divider, which takes room only while a page has a tile); `rings`: the limit rings to show.
 * Returns how many pinned tiles are shown (`tiles`, the first ones in rail order) and how many ring slots fit
 * (`ringSlots`, at most `rings`; fewer rings than providers collapse into one overflow ring).
 */
export function railLayout(i: { height: number; pinned: number; tools: number; rings: number }): { tiles: number; ringSlots: number } {
  const height = Number.isFinite(i.height) ? Math.max(0, i.height) : 0;
  const pinned = Math.max(0, Math.floor(i.pinned));
  const rings = Math.max(0, Math.floor(i.rings));
  const reserve = rings > 0 ? RING_SLOT_PX : 0;
  const tools = Math.min(Math.max(0, Math.floor(i.tools)), pinned);
  const fitting = (room: number) => Math.min(Math.max(Math.floor(room / RAIL_TILE_PX) - FIXED_TILES, 0), pinned);
  const room = height - RAIL_PAD_PX - reserve;
  const plain = fitting(room);
  const tiles = plain > tools ? Math.max(fitting(room - RAIL_DIVIDER_PX), tools) : plain;
  const left = height - RAIL_PAD_PX - (tiles + FIXED_TILES) * RAIL_TILE_PX - (tiles > tools ? RAIL_DIVIDER_PX : 0);
  const ringSlots = left > 0 ? Math.min(Math.floor(left / RING_SLOT_PX), rings) : 0;
  return { tiles, ringSlots };
}
