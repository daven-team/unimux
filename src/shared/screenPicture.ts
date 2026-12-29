// A picture of the screen for a message: what the page that covers a display (`/desk/screen.html`) asks for and says, and what the
// chat gets. The picture stays in memory, and Rust forgets it with the page. Pure.

/** A window on the display, in pixels of the picture; the front one first. */
export interface ScreenWindow { x: number; y: number; width: number; height: number }

export interface ScreenImage {
  width: number;
  height: number;
  rgba: Uint8Array;
  windows: ScreenWindow[];
}

/** `window.mc.takeScreen`. `busy`: the page lies over the screen already. */
export type ScreenTaken = { png: Uint8Array } | { fault: 'cancelled' | 'busy' | 'failed' };

/** `window.mc.screen`: only the page over a display may call it (labels `screen-0..n`, `unimux-ipc/src/guard.rs`). */
export interface ScreenApi {
  image(): Promise<ScreenImage>;
  /** The picture is drawn, so the window can come up. */
  ready(): Promise<void>;
  done(png: Uint8Array): Promise<void>;
  cancel(): Promise<void>;
}

export const MARK_COLORS = ['red', 'yellow', 'black'] as const;
export type MarkColor = (typeof MARK_COLORS)[number];

/** The colours of the marks. They become a part of the picture that the agent gets, so no theme changes them. `edge`: a thin line
 *  around a mark, or it would be lost on a ground of its own colour. */
export const MARK_INK: Record<MarkColor, { ink: string; edge: string }> = {
  red: { ink: '#e5322d', edge: '#ffffff' },
  yellow: { ink: '#ffd21f', edge: '#1a1a1a' },
  black: { ink: '#1a1a1a', edge: '#ffffff' },
};
