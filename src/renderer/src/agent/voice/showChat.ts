/** Brings the chat the voice belongs to back on the screen. */
import { setAppMode } from '../../shell/appModeActions';
import { setUi } from '../../store';
import { openDraft, openThread } from '../agentUi';
import { chatHost } from '../chatHost';
import { isDraftKey } from '../composerContent';

/** `key`: that of its composer. */
export function showChat(key: string, agentRef: string, projectId?: string): void {
  setUi({ settingsActive: false, isServerGridFront: false });
  setAppMode('agent');
  // The right panel may lie over the chat.
  chatHost().bringForward(() => (isDraftKey(key) ? openDraft(agentRef, projectId) : openThread(key)), () => undefined);
}
