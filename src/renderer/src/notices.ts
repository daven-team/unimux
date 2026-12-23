// The one-line notices of the backend (src-tauri/crates/unimux-app/src/context.rs `app_notice`) as toasts of the window they are
// for: about a cell in the window that shows it, all others in the main window. They wait in the backend until a page takes them
// and 'app:notice' says that some wait, so one from a cell that starts before this page listens (or while it reloads) is shown
// too, and each only once. The page takes no more than it can show, and none while nobody sees the window.
import { reportError } from './errorReport';
import { MAX_TOASTS, subscribeToasts, toast, toastRows } from './ui/Toast';
import { isWindowShown, onWindowShown } from './windowShown';

/** A notice is a sentence or two to read. */
const NOTICE_MS = 8000;
/** One place stays free: any other toast would push a notice out. */
const NOTICES_SHOWN = MAX_TOASTS - 1;

let listening = false;
let waiting = false;
let asking = false;

async function takeNext(): Promise<void> {
  const room = NOTICES_SHOWN - toastRows().length;
  if (!waiting || asking || room <= 0 || !isWindowShown()) return;
  waiting = false;
  asking = true;
  try {
    const texts = await window.mc.takeNotices(room);
    if (texts.length === room) waiting = true;
    for (const text of texts) toast({ tone: 'neutral', text, durationMs: NOTICE_MS });
  } catch (error) {
    reportError('notice', error);
  } finally {
    asking = false;
  }
  await takeNext();
}

/** Shows the notices that wait, the next ones as soon as there is room. */
export function showNotices(): void {
  waiting = true;
  void takeNext();
}

/** Before a cell of this window can start; once per page. */
export function initNotices(): void {
  if (listening) return;
  listening = true;
  subscribeToasts(() => void takeNext());
  onWindowShown((shown) => { if (shown) showNotices(); });
  window.mc.on('app:notice', showNotices);
  showNotices();
}
