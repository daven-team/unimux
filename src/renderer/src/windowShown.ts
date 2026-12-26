// Whether anybody can see the main window. The window runs without background throttling, so `document.visibilityState`
// stays 'visible' while it is minimized or hidden; main reports those states on 'window:shown'.
// A window that is only covered keeps drawing: with throttling off Chromium never passes its native occlusion result to the
// page (measured 0.9.4 on Windows: an off-screen window stays 'visible' at the full frame rate), and Electron 44 has no
// occlusion event on Windows or macOS. Terminals draw only when output arrives, so a covered window with quiet cells costs nothing.
let shown = true;
let wasSeen = false;
const listeners = new Set<(shown: boolean) => void>();
let wired = false;

function tell(next: boolean): void {
  wasSeen ||= next;
  if (next === shown) return;
  shown = next;
  document.documentElement.dataset.windowShown = String(shown);
  for (const listener of [...listeners]) listener(shown);
}

function wire(): void {
  if (wired) return;
  wired = true;
  // A start with the system has no window until somebody opens it.
  tell((window as { __MC_BOOT__?: { shown?: boolean } }).__MC_BOOT__?.shown !== false);
  let heard = false;
  window.mc?.on?.('window:shown', (next) => { heard = true; tell(next); });
  // What was said before this page listened, and a page that loads again starts with the words of the first.
  void window.mc?.windowControls?.isShown?.().then((now) => { if (!heard) tell(now); }, () => undefined);
}

/** False while the window is minimized or hidden (or the page is hidden, should Chromium still report it). */
export function isWindowShown(): boolean {
  wire();
  return shown && document.visibilityState === 'visible';
}

/** Called on every change reported by main; returns the unsubscribe. */
export function onWindowShown(listener: (shown: boolean) => void): () => void {
  wire();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Runs `run` at once, or when the window comes up for the first time of this page. */
export function whenFirstShown(run: () => void): void {
  wire();
  if (wasSeen) { run(); return; }
  const off = onWindowShown((now) => { if (now) { off(); run(); } });
}
