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
