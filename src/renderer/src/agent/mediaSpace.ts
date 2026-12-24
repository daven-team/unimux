/** The space the pictures and files of the chats take, and their removal by the user. */
import type { MediaUsage } from '../../../shared/chatMedia';
import { formatBytes } from '../../../shared/monitor';
import { tr as say } from '../i18n';
import { toast } from '../store';
import { requestConfirm } from '../ui/ConfirmDialog';
import { ChatRequestError, failureOf, failureText } from './chatErrors';

/** What one chat takes, or all of them; `null` when nobody can say. */
export async function mediaUsage(threadId?: string): Promise<MediaUsage | null> {
  try {
    const result = await window.mc.chat.media.usage(threadId);
    return result.ok ? result.usage : null;
  } catch {
    return null;
  }
}

/** What of it stays because a message that waits to be sent needs it; empty without one. */
export function waitingText(usage: MediaUsage): string {
  return usage.waitingBytes ? say('{size} należy do wiadomości, które czekają na wysłanie. Te pliki zostają.', { size: formatBytes(usage.waitingBytes) }) : '';
}

const sentences = (...all: string[]) => all.filter(Boolean).join(' ');

/** Deletes the pictures and files of one chat, or of all, when the user says yes. */
export async function deleteMedia(threadId?: string): Promise<void> {
  const usage = await mediaUsage(threadId);
  if (!usage) return toast(say('Nie udało się sprawdzić, ile miejsca zajmują obrazy i pliki.'), 'error');
  const nothing = (left: MediaUsage | null) => toast(sentences(say('Nie ma tu obrazów ani plików do usunięcia.'), left ? waitingText(left) : ''));
  if (usage.bytes === 0) return nothing(usage);
  const isSure = await requestConfirm({
    title: say(threadId === undefined ? 'Usunąć obrazy i pliki wszystkich czatów?' : 'Usunąć obrazy i pliki tego czatu?'),
    message: sentences(say('Zwolni to {size}. Rozmowy i pliki w Twoich projektach zostaną. Obrazy i pliki, które są tylko w czacie, na przykład wklejone, przepadną. Tego nie można cofnąć.', { size: formatBytes(usage.bytes) }), waitingText(usage)),
    confirmLabel: say('Usuń'),
    tone: 'danger',
    cautious: true,
  });
  if (!isSure) return;
  try {
    const result = await window.mc.chat.media.clear(threadId);
    if (!result.ok) throw new ChatRequestError(result);
    // Meanwhile a message with all of them may have started to wait.
    if (result.freed === 0) return nothing(await mediaUsage(threadId));
    toast(say('Usunięto obrazy i pliki. Zwolnione miejsce: {size}.', { size: formatBytes(result.freed) }));
  } catch (e) {
    toast(say(failureText(failureOf(e))), 'error');
  }
}
