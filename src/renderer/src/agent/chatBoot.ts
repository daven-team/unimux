/**
 * Loads the alerts of chat threads with the first thread that changes, so a CLI-only user never loads them. It sits in the
 * main bundle and must not import anything of the chat. The stream goes to every window; only the main one alerts.
 */
import { detachedId } from '../windowRole';

if (detachedId === null) {
  const off = window.mc.on('chat:threads', ({ upserts }) => {
    if (upserts.length === 0) return;
    off();
    void import('./chatAlertHook').then((m) => m.installChatAlerts());
  });
}
