/** What the user does with a picture or a file of a thread. The service knows the file by its id; the page never names a path. */
import type { ChatResult } from '../../../shared/chat';
import type { ChatMedia } from '../../../shared/chatMedia';
import { tr } from '../i18n';
import { toast } from '../store';
import type { MenuItem } from '../ui/types';
import { chatFailure } from './chatCall';
import { failureText } from './chatErrors';

/** Runs a request; a refusal is told. The answer, or `null`. */
async function done<T extends object>(call: () => Promise<ChatResult<T>>): Promise<T | null> {
  let answer: T | null = null;
  const failure = await chatFailure(async () => {
    const result = await call();
    if (result.ok) answer = result;
    return result;
  });
  if (failure) toast(tr(failureText(failure)), 'error');
  return answer;
}

/** Opens a file with the program of the system; whether that was a copy, as the original changed or is gone. */
export async function openMedia(threadId: string, media: ChatMedia): Promise<boolean> {
  const answer = await done(() => window.mc.chat.media.open(threadId, media.id));
  if (answer?.revealed) toast(tr('Ten plik może coś uruchomić, więc unimux tylko pokazał go w folderze.'));
  else if (answer?.isCopy) toast(tr('Otwarto kopię z czatu, bo oryginał się zmienił albo go nie ma.'));
  return answer?.isCopy ?? false;
}

export async function revealMedia(threadId: string, media: ChatMedia): Promise<boolean> {
  const answer = await done(() => window.mc.chat.media.reveal(threadId, media.id));
  if (answer?.isCopy) toast(tr('To kopia z czatu, bo oryginał się zmienił albo go nie ma.'));
  return answer?.isCopy ?? false;
}

export async function saveMedia(threadId: string, media: ChatMedia): Promise<void> {
  const answer = await done(() => window.mc.chat.media.saveAs(threadId, media.id));
  if (answer?.saved) toast(tr('Zapisano'));
}

export function copyMediaPath({ sourcePath }: ChatMedia): void {
  if (!sourcePath) return;
  window.mc.clipboardWrite(sourcePath);
  toast(tr('Skopiowano ścieżkę.'));
}

export const mediaMenu = (threadId: string, media: ChatMedia): MenuItem[] => [
  { id: 'reveal', label: tr('Pokaż w menedżerze plików'), icon: 'folder', testId: 'chat-media-menu-reveal', onSelect: () => void revealMedia(threadId, media) },
  { id: 'save', label: tr('Zapisz jako…'), icon: 'save', testId: 'chat-media-menu-save', onSelect: () => void saveMedia(threadId, media) },
  ...(media.sourcePath ? [{ id: 'path', label: tr('Kopiuj ścieżkę'), icon: 'copy' as const, testId: 'chat-media-menu-path', onSelect: () => copyMediaPath(media) }] : []),
];
