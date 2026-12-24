// Sending a Library item: into terminal cells (as a snippet is pasted) or into the composer of the agent chat in view.
import type { LibraryItem } from '../../../shared/library';
import type { Snippet } from '../../../shared/types';
import { sendSnippet } from '../actions';
import { fillSnippetForChat } from '../snippetSend';
import { tr } from '../i18n';
import { getAppMode } from '../shell/appModeActions';
import { toast } from '../store';
import { getLibraryChatTarget } from './chatTarget';

/** The item as a snippet to paste: a note as it is (no variables, no Enter), a prompt as itself. */
const asSnippet = (item: LibraryItem): Snippet =>
  item.kind === 'note' ? { id: item.note.id, name: item.note.name, text: item.note.text, autoSend: false } : item.snippet;

/** Pastes the item into the focused cell, one cell or every cell of the grid; `entered`: values typed in the editor. */
export function sendLibraryItem(item: LibraryItem, target: 'focused' | 'all' | { cellId: string }, entered?: Record<string, string>): void {
  sendSnippet(asSnippet(item), target, item.kind === 'prompt' ? entered : undefined);
}

/** Sends a prompt the user picked: in Agent mode to the chat, in CLI mode to the active cell; `isForAll`: to every cell. */
export function sendPrompt(snippet: Snippet, isForAll: boolean): void {
  if (getAppMode() === 'agent' && !isForAll) void sendLibraryItemToChat({ kind: 'prompt', snippet });
  else sendSnippet(snippet, isForAll ? 'all' : 'focused');
}

/**
 * Puts the item into the chat composer in view: a note's text as it is, a prompt filled (built-ins from the active project) and
 * sent right away when it is marked so. False when there is no chat, the values dialog was cancelled, the chat went away or
 * another thread came into view meanwhile, or the composer refused the text.
 */
export async function sendLibraryItemToChat(item: LibraryItem, entered?: Record<string, string>): Promise<boolean> {
  const target = getLibraryChatTarget();
  if (!target) {
    toast(tr('Otwórz czat agenta, aby wysłać do niego tekst.'));
    return false;
  }
  let text: string;
  let send = false;
  if (item.kind === 'note') text = item.note.text;
  else {
    const filled = await fillSnippetForChat(item.snippet, entered);
    if (filled === null) return false;
    text = filled;
    send = item.snippet.autoSend === true;
  }
  // The dialog may have stayed open while the chat closed or another thread came into view: the text goes only where it was
  // meant to go (the same thread's composer, registered again or not).
  const now = getLibraryChatTarget();
  if (!now) {
    toast(tr('Otwórz czat agenta, aby wysłać do niego tekst.'));
    return false;
  }
  if (now.threadId !== target.threadId) return false;
  try {
    now.insert(text, { send });
  } catch {
    return false;
  }
  return true;
}
