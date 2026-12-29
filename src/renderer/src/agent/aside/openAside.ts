/** Opens the side question of a chat in the right panel, and asks it at once when there is one. */
import { tr } from '../../i18n';
import { chatKey, dropDetailsOf, raiseRight, showDetail } from '../../shell/rightPanelStore';
import { requestConfirm } from '../../ui/ConfirmDialog';
import { getThread, whenThread } from '../threadIndex';
import { askAside, asideOf, beginAside, forgetAside, holdsSomething, isAsideOpen, typeAside } from './asideStore';

/** An answer, or a text that was typed, is gone for good with the panel. */
const askToClose = (threadId: string): Promise<boolean> => requestConfirm({
  title: tr('Zamknąć pytanie poboczne?'),
  message: asideOf(threadId).pairs.some(({ state }) => state === 'answered') ? tr('Odpowiedzi stąd nie zostaną zapisane.') : tr('Wpisany tekst zniknie.'),
  confirmLabel: tr('Zamknij'),
});

/** In the archive the chat has no session that could answer, and the service has forgotten the questions. */
const isPutAway = (threadId: string): boolean => getThread(threadId)?.archived !== false;

/** The panel goes with its chat, whichever way that goes. */
async function closeWithChat(threadId: string): Promise<void> {
  await whenThread(threadId, () => !isAsideOpen(threadId) || isPutAway(threadId));
  if (isPutAway(threadId)) dropDetailsOf((owner) => owner === chatKey(threadId));
}

export function openAside(threadId: string, question?: string): void {
  if (!isAsideOpen(threadId)) {
    beginAside(threadId);
    showDetail({ kind: 'aside', owner: chatKey(threadId), id: threadId, title: tr('Pytanie poboczne') }, {
      isDirty: () => holdsSomething(asideOf(threadId)),
      ask: () => askToClose(threadId),
      onClose: () => forgetAside(threadId),
    });
    void closeWithChat(threadId);
  }
  // One that cannot be asked now waits in the field, behind what is typed there.
  if (question && !askAside(threadId, question)) typeAside(threadId, [asideOf(threadId).text, question].filter(Boolean).join('\n'));
  // The focus goes into the field.
  raiseRight(true);
}
