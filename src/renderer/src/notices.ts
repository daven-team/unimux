// The one-line notices of the backend (src-tauri/crates/unimux-app/src/context.rs `app_notice`) as toasts of the window they are
// for: about a cell in the window that shows it, all others in the main window. They wait in the backend until a page takes them
// and 'app:notice' says that some wait, so one from a cell that starts before this page listens (or while it reloads) is shown
// too, and each only once. The page takes no more than it can show, and none while nobody sees the window. A notice about
// damaged saved data stays until the user closes it, one at a time, so the others still have a place.
import { reportError } from './errorReport';
import { tr } from './i18n';
import { MAX_TOASTS, subscribeToasts, toast, toastRows } from './ui/Toast';
import { isWindowShown, onWindowShown } from './windowShown';

/** A notice is a sentence or two to read. */
const NOTICE_MS = 8000;
/** One place stays free: any other toast would push a notice out. */
const NOTICES_SHOWN = MAX_TOASTS - 1;

let listening = false;
let waiting = false;
let asking = false;
/** The texts about saved data that no place was free for yet. */
let savedData: string[] = [];

function showSavedData(): void {
  if (savedData.length === 0 || !isWindowShown() || toastRows().some((row) => row.sticky)) return;
  const [text, ...rest] = savedData;
  savedData = rest;
  toast({ tone: 'warning', text, sticky: true, action: { label: tr('Otwórz folder danych'), onClick: () => window.mc.openDataFolder() } });
}

async function takeNext(): Promise<void> {
  const room = NOTICES_SHOWN - toastRows().length;
  if (!waiting || asking || room <= 0 || !isWindowShown()) return;
  waiting = false;
  asking = true;
  try {
    const notices = await window.mc.takeNotices(room);
    if (notices.length === room) waiting = true;
    savedData.push(...notices.filter((notice) => notice.savedData).map((notice) => notice.text));
    showSavedData();
    for (const { text } of notices.filter((notice) => !notice.savedData)) toast({ tone: 'neutral', text, durationMs: NOTICE_MS });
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
  showSavedData();
  void takeNext();
}

/** Before a cell of this window can start; once per page. */
export function initNotices(): void {
  if (listening) return;
  listening = true;
  subscribeToasts(() => { showSavedData(); void takeNext(); });
  onWindowShown((shown) => { if (shown) showNotices(); });
  window.mc.on('app:notice', showNotices);
  showNotices();
}
