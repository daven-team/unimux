/** Clicks in the Markdown of an assistant message: the copy buttons of its code blocks, its links and its pictures. */
import type { MouseEvent } from 'react';
import type { ChatMedia, RefuseReason } from '../../../shared/chatMedia';
import type { MessageKey } from '../../../shared/i18n';
import { showsItsAddress } from '../../../shared/linkTrust';
import { copyMarkdownCode, externalMarkdownUrl } from '../components/markdown';
import { tr } from '../i18n';
import { toast } from '../store';
import { requestConfirm } from '../ui/ConfirmDialog';
import { failureOf, failureText } from './chatErrors';
import { chatHost } from './chatHost';
import { openMedia } from './mediaActions';
import { isPicture } from './mediaLayout';

/** `relative` under `cwd`, with the slashes of the system. */
export function pathIn(cwd: string, relative: string): string {
  const path = `${cwd.replace(/[\\/]+$/, '')}/${relative}`;
  return window.mc.platform === 'win32' ? path.replace(/\//g, '\\') : path;
}

const REFUSED: Partial<Record<RefuseReason, MessageKey>> = {
  notFound: 'Nie znaleziono tego pliku.',
  notAFile: 'To jest folder, nie plik.',
  network: 'Ten link prowadzi do innego komputera. unimux go nie otworzy.',
  private: 'To są dane unimux. Nie da się ich użyć w czacie.',
  unreadable: 'unimux nie może odczytać tego pliku. Może używa go inny program albo nie masz do niego dostępu.',
};

/** Opens the file a link of an answer names. The service finds it; one outside the project is only shown in its folder, after a question. */
export async function followLocalLink(threadId: string, address: string): Promise<void> {
  try {
    const result = await window.mc.chat.resolveLink(threadId, address);
    if (!result.ok) {
      toast(tr(failureText(result)), 'error');
      return;
    }
    const { target } = result;
    if (target.kind === 'inside') await chatHost().openFile(target.path);
    else if (target.kind === 'refused') toast(tr(REFUSED[target.reason] ?? 'Ta ścieżka nie prowadzi do pliku.'), 'error');
    else if (chatHost().openOutside) await chatHost().openOutside!(threadId, address);
    else if (await requestConfirm({ title: tr('Ten plik leży poza projektem'), message: target.path, confirmLabel: tr('Pokaż w menedżerze plików'), cautious: true })) {
      window.mc.revealPath(target.path);
    }
  } catch (e) {
    toast(tr(failureText(failureOf(e))), 'error');
  }
}

/** The message a click is in: its thread, empty outside of one, and its pictures and files. */
export interface ClickedMessage { threadId: string; media: readonly ChatMedia[] }

/** For `onClick` and `onAuxClick` (the middle button follows links too) of the element around the Markdown. */
export function handleMarkdownClick(e: MouseEvent, { threadId, media }: ClickedMessage): void {
  if (e.button !== 0 && e.button !== 1) return;
  const target = e.target as Element;
  const copy = target.closest('.md-code-copy');
  if (copy) {
    if (e.button === 0) copyMarkdownCode(copy);
    return;
  }
  const picture = target.closest<HTMLElement>('button.chat-md-picture');
  if (picture) {
    const pictures = media.filter(isPicture);
    if (e.button === 0) chatHost().openPicture({ thread: threadId }, pictures, pictures.findIndex((m) => m.id === picture.dataset.mediaId));
    return;
  }
  const anchor = target.closest('a');
  if (!anchor) return;
  // The app itself must never navigate.
  e.preventDefault();
  const file = media.find((m) => m.id === anchor.dataset.mediaId);
  if (file) {
    if (!isPicture(file)) void openMedia(threadId, file);
    else if (e.button === 0) chatHost().openPicture({ thread: threadId }, [file], 0);
    return;
  }
  const href = anchor.dataset.chatLink ?? anchor.getAttribute('href') ?? '';
  const external = externalMarkdownUrl(href);
  if (external) {
    // The user saw the whole address; asked is about what the words hide.
    if (showsItsAddress(anchor.textContent ?? '', external)) window.mc.openExternal(external);
    else void chatHost().openLink(external);
    return;
  }
  // Only a link the agent wrote as a path; a place in the message, a mail address and the like lead to no file.
  const isPath = anchor.dataset.chatLink !== undefined || !/^(?:#|\/\/|[a-z][a-z\d+.-]*:)/i.test(href);
  if (threadId && href && isPath) void followLocalLink(threadId, href);
}
