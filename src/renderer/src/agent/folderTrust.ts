/** Agents start only in folders the user trusts (`unimux-chat/src/trust.rs`): the question about a new one. */
import { createElement } from 'react';
import { create } from 'zustand';
import type { ChatResult, UntrustedFolder } from '../../../shared/chat';
import { tr } from '../i18n';
import { requestConfirm } from '../ui/ConfirmDialog';
import { FolderTrustQuestion } from './FolderTrustQuestion';

const askFolderTrust = (folder: UntrustedFolder): Promise<boolean> => requestConfirm({
  title: tr('Ufasz temu folderowi?'),
  message: createElement(FolderTrustQuestion, { folder }),
  confirmLabel: tr('Ufam temu folderowi'),
  cautious: true,
});

/** Whether the user is being asked: until they answer, the message is only in this window. */
export const useTrustQuestion = create(() => ({ isOpen: false }));

/** Runs a request of the user that may start an agent, again after each folder the user says yes to. */
export async function withFolderTrust<T>(call: () => Promise<ChatResult<T>>): Promise<ChatResult<T>> {
  let asked: string | null = null;
  for (;;) {
    const result = await call();
    // The same folder again: the yes did not help, and one more would not either.
    if (result.ok || !result.folder || result.folder.path === asked) return result;
    asked = result.folder.path;
    useTrustQuestion.setState({ isOpen: true });
    const isTrusted = await askFolderTrust(result.folder).finally(() => useTrustQuestion.setState({ isOpen: false }));
    if (!isTrusted) return { ok: false, code: 'folderUntrusted' };
    const saved = await window.mc.chat.trustFolder(asked);
    if (!saved.ok) return saved;
  }
}
