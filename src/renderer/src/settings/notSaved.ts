// One sentence and one button for a change that could not be saved.
import type { MessageKey } from '../../../shared/i18n';
import { dismissToast, toast, toastRows } from '../ui/Toast';

type Tr = (key: MessageKey) => string;

/** What the button of the toast on the screen repeats, in the order it was refused. */
let refused: { toastId: number; retries: ReadonlyArray<() => void> } = { toastId: 0, retries: [] };

/** For a change that was refused: the old value is on the screen again. Several of them share one toast, whose button repeats all. Returns its id. */
export function sayNotSaved(tr: Tr, onRetry: () => void, { sticky = false } = {}): number {
  const isShown = toastRows().some(({ id }) => id === refused.toastId);
  const retries = isShown ? [...refused.retries, onRetry] : [onRetry];
  const toastId = toast({
    tone: 'danger', text: tr('Nie udało się zapisać.'), sticky,
    action: { label: tr('Ponów'), onClick: () => {
      refused = { toastId: 0, retries: [] };
      for (const retry of retries) retry();
    } },
  });
  refused = { toastId, retries };
  return toastId;
}

/**
 * For a state that cannot be written to the disk. Its values count and stay on the screen, and the app goes on trying by itself;
 * the button tries at once. The toast goes when the state is saved; closed by the user, it stays away until then.
 */
export function followUnsavedState(tr: Tr): void {
  let toastId: number | null = null;
  const say = () => { toastId = sayNotSaved(tr, retry, { sticky: true }); };
  const retry = () => void window.mc.flushState().then((isSaved) => { if (!isSaved) say(); }, say);
  window.mc.on('state:unsaved', (isUnsaved) => {
    if (isUnsaved && toastId === null) say();
    if (isUnsaved || toastId === null) return;
    dismissToast(toastId);
    toastId = null;
  });
}
