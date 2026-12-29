/**
 * The frame loop of the living face, in the place of the engine's own (vite.faces.ts), which asks for every frame of the
 * screen: at 240 Hz that is a fifth of a core for fur that breathes. Thirty in a second look the same.
 */
type Frame = (ms: number) => void;

const WAIT_MS = 28;
const listeners = new Set<Frame>();
let timer: ReturnType<typeof setTimeout> | undefined;
let request = 0;

function tick(ms: number): void {
  timer = setTimeout(() => { request = requestAnimationFrame(tick); }, WAIT_MS);
  for (const listener of [...listeners]) {
    // One may leave while another draws.
    if (!listeners.has(listener)) continue;
    try { listener(ms); } catch (error) { reportError(error); }
  }
}

export function subscribeFrames(listener: Frame): () => void {
  if (listeners.size === 0) request = requestAnimationFrame(tick);
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    clearTimeout(timer);
    cancelAnimationFrame(request);
  };
}
