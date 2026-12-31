/** What the plus of the composer offers. */
import { featureOn } from '../../features';
import { tr } from '../../i18n';
import type { MenuItem } from '../../ui/types';
import { chatHost } from '../chatHost';
import { askNewChat, newChatLabel } from '../newChat';
import { getThread } from '../threadIndex';
import { askScreen } from '../screenPicture';

export interface PlusContext {
  /** The key of the composer. */
  id: string;
  /** Null: an empty chat. */
  threadId: string | null;
  /** The chat of a group or of one of its members. */
  isGroup: boolean;
  /** Whether the agent sees pictures; null: nobody knows. */
  sees: boolean | null;
  /** The agent can answer a question at the side (`canAskAside`). */
  canAside: boolean;
  /** The agent has answered something. */
  isAnswered: boolean;
  /** The message can wait until the agent is done. */
  canWait: boolean;
  /** The keys of that. */
  laterKey: string;
  /** A narrow composer has no room for the button of the conversation: it is offered here. `isOn`: one runs in this chat. */
  talk?: { isOn: boolean; run(): void };
  addFiles(): void;
  listSkills(): void;
  sendLater(): void;
}

export function plusItems({ id, threadId, isGroup, sees, canAside, isAnswered, canWait, laterKey, talk, addFiles, listSkills, sendLater }: PlusContext): MenuItem[] {
  const { isSmall, openAside } = chatHost();
  const adds: MenuItem[] = [{ id: 'file', icon: 'clip', label: tr('Załącz pliki'), testId: 'chat-add-file', onSelect: addFiles }];
  if (featureOn('screenPicture')) {
    adds.push({
      id: 'screen', icon: 'capture', label: tr('Zapytaj o zawartość ekranu'), testId: 'chat-add-screen', onSelect: () => void askScreen(id),
      ...(sees === false && { disabled: true, description: tr('Ten agent nie widzi obrazów.') }),
    });
  }
  if (!isSmall) adds.push({ id: 'prompt', icon: 'skills', label: tr('Użyj umiejętności'), testId: 'chat-add-prompt', onSelect: listSkills });
  if (talk) adds.push({ id: 'talk', icon: 'audio-lines', label: tr(talk.isOn ? 'Zakończ rozmowę' : 'Rozpocznij rozmowę głosową'), testId: 'chat-add-talk', onSelect: talk.run });
  const beside: MenuItem[] = [];
  if (threadId !== null && !isGroup) {
    if (openAside && canAside) {
      beside.push({
        id: 'aside', icon: 'question-bubble', label: tr('Pytanie poboczne'), testId: 'chat-add-aside', onSelect: () => openAside(threadId),
        ...(!isAnswered && { disabled: true, description: tr('Najpierw poczekaj na pierwszą odpowiedź agenta.') }),
      });
    }
    beside.push({ id: 'new', icon: 'chat-plus', label: newChatLabel(getThread(threadId)), testId: 'chat-add-new', onSelect: () => void askNewChat(threadId) });
  }
  const later: MenuItem[] = canWait ? [{ id: 'later', icon: 'clock', label: tr('Wyślij, gdy agent skończy'), shortcut: laterKey, testId: 'chat-send-later', onSelect: sendLater }] : [];
  return [adds, beside, later].filter((group) => group.length > 0).flatMap((group, i): MenuItem[] => (i > 0 ? [{ separator: true }, ...group] : group));
}
