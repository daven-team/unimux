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

/** Deletes the pictures and files of one chat, or of all, when the user says yes. */
export async function deleteMedia(threadId?: string): Promise<void> {
  const usage = await mediaUsage(threadId);
  if (!usage) return toast(say('Nie udało się sprawdzić, ile miejsca zajmują obrazy i pliki.'), 'error');
  if (usage.bytes === 0) return toast(say('Nie ma tu obrazów ani plików do usunięcia.'));
  const isSure = await requestConfirm({
    title: say(threadId === undefined ? 'Usunąć obrazy i pliki wszystkich czatów?' : 'Usunąć obrazy i pliki tego czatu?'),
    message: say('Zwolni to {size}. Rozmowy i pliki w Twoich projektach zostaną, znikną tylko kopie w unimux. Tego nie można cofnąć.', { size: formatBytes(usage.bytes) }),
    confirmLabel: say('Usuń'),
    tone: 'danger',
    cautious: true,
  });
  if (!isSure) return;
  try {
    const result = await window.mc.chat.media.clear(threadId);
    if (!result.ok) throw new ChatRequestError(result);
    toast(say('Usunięto obrazy i pliki. Zwolnione miejsce: {size}.', { size: formatBytes(result.freed) }));
  } catch (e) {
    toast(say(failureText(failureOf(e))), 'error');
  }
}
