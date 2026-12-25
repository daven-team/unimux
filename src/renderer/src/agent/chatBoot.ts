/**
 * What only the main window does for the chats, once there are any: a CLI-only user never loads it. It sits in the main
 * bundle and must not import anything of the chat but the index of the threads. The stream goes to every window; only the
 * main one alerts.
 */
import { detachedId } from '../windowRole';
import { whenIndexRead } from './threadIndex';

if (detachedId === null) {
  const off = window.mc.on('chat:threads', ({ upserts }) => {
    if (upserts.length === 0) return;
    off();
    void import('./chatAlertHook').then((m) => m.installChatAlerts());
  });
  // Not before the threads are listed: the first word about drafts starts the chat service. When it fails, nothing is cleared
  // up in this run. Another window has drafts of its own, so its word would clear up the pictures of these.
  whenIndexRead(() => { void import('./composerContent').then((m) => m.keepLastDrafts()).catch(() => {}); });
}
