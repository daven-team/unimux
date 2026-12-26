// The numbers of the cells for Ctrl+1 to Ctrl+9 (Cmd on macOS): over the avatars while the modifier is held for a moment. An
// attribute of the page shows them (terminalCell.css), so no cell renders again for it.
import { useEffect } from 'react';

/** Long enough that no shortcut, which holds the key too, makes them flash. */
export const HOLD_MS = 400;

let shown = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

const setNumbers = (on: boolean): void => { document.documentElement.toggleAttribute('data-cell-numbers', on); };

function hide(): void {
  clearTimeout(timer);
  timer = undefined;
  setNumbers(false);
}

function onKeyDown(e: KeyboardEvent): void {
  const isAlone = e.key === (window.mc.platform === 'darwin' ? 'Meta' : 'Control') && !e.altKey && !e.shiftKey;
  // A held key repeats itself.
  if (isAlone && e.repeat) return;
  hide();
  if (isAlone) timer = setTimeout(() => setNumbers(true), HOLD_MS);
}

const EVENTS = [['keydown', onKeyDown], ['keyup', hide], ['mousedown', hide], ['wheel', hide], ['blur', hide]] as const;

/** Every cell on screen calls it; the window has one set of listeners for all of them. */
export function useCellNumbers(): void {
  useEffect(() => {
    if (shown++ === 0) for (const [name, listener] of EVENTS) window.addEventListener(name, listener as EventListener, { capture: true, passive: true });
    return () => {
      if (--shown > 0) return;
      for (const [name, listener] of EVENTS) window.removeEventListener(name, listener as EventListener, true);
      hide();
    };
  }, []);
}
