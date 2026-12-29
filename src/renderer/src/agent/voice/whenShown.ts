/** What the user is told waits until they can see the window: they may put it away for a long download, or by accident. */
import { isWindowShown, onWindowShown } from '../../windowShown';

/** Runs `run` at once, or when the window is shown again. */
export function whenShown(run: () => void): void {
  if (isWindowShown()) return run();
  const off = onWindowShown((isShown) => {
    if (!isShown) return;
    off();
    run();
  });
}

/** Runs `run` after the window was shown for `ms` without a break. Gives the way to call it off. */
export function afterShownFor(ms: number, run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const follow = (isShown: boolean): void => {
    clearTimeout(timer);
    if (isShown) timer = setTimeout(() => { off(); run(); }, ms);
  };
  const off = onWindowShown(follow);
  follow(isWindowShown());
  return () => {
    clearTimeout(timer);
    off();
  };
}
