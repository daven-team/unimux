// The one-line notices of the backend (src-tauri/crates/unimux-app/src/context.rs `app_notice`) as toasts of the main window.
// They wait in the backend until a page takes them and 'app:notice' says that some wait, so one from a cell that starts before
// this page listens (or while it reloads) is shown too, and each only once.
import { reportError } from './errorReport';
import { toast } from './store';

let listening = false;

/** Shows the notices that wait. */
export function showNotices(): void {
  window.mc.takeNotices().then((texts) => texts.forEach((text) => toast(text)), (error: unknown) => reportError('notice', error));
}

/** The main window only, before a cell can start; once per page. */
export function initNotices(): void {
  if (listening) return;
  listening = true;
  window.mc.on('app:notice', showNotices);
  showNotices();
}
