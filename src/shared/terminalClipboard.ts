// What a program in a terminal puts on the clipboard (OSC 52). A full-screen program that takes the mouse makes selections of its
// own, and this is how their text gets out. The clipboard is never read for a program.

/** Longer texts are not taken (characters of base64: about 3 MB of text). */
const MAX_ENCODED = 4 * 1024 * 1024;

/** The user has to have used the terminal this recently: output nobody asked for never changes the clipboard. */
export const CLIPBOARD_AFTER_USE_MS = 10_000;

/** The text of an OSC 52 payload (`targets;base64`); null for a question (`?`), an empty or a broken one. */
export function clipboardText(payload: string): string | null {
  const at = payload.indexOf(';');
  if (at < 0) return null;
  const encoded = payload.slice(at + 1).replace(/\s+/g, '');
  if (!encoded || encoded === '?' || encoded.length > MAX_ENCODED) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes) || null;
  } catch {
    return null;
  }
}

/**
 * A replay that had to leave out the start of the output begins with the modes that start had switched on (unimux-pty modes.rs),
 * the alternate screen first. The program draws only what changes, so what it drew before is missing until it draws all again.
 */
export function startsInAlternateScreen(replay: string): boolean {
  return /^\x1b\[\?(?:47|1047|1049)h/.test(replay);
}
