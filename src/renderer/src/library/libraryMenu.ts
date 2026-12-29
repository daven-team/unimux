// The menu of a Library item (1.3.0): the same actions for a note and a prompt, on its card, in its editor in the column and
// in its tab. The actions read the item again when chosen, so a menu left open while the item changed acts on what is stored.
import type { Note, Snippet } from '../../../shared/types';
import {
  convertLibraryItem, editLibraryItem, findLibraryItem, libraryFields, promptAsNote, removeLibraryItem, toggleLibraryPin, type LibraryFields, type LibraryItem,
} from '../../../shared/library';
import { freeTitle } from '../../../shared/freeTitle';
import { NOTE_LIMITS } from '../../../shared/notes';
import { moveNote, PROJECT_COLORS, uid, upsertNote } from '../../../shared/state';
import type { MenuItem } from '../ui/types';
import { tr } from '../i18n';
import { askChoice, getS, toast, update } from '../store';
import { openNoteDocument, useFileStore } from '../files';
import { closeNoteInPanel, exportNote, noteTextLimit, openNoteInPanel } from '../notesUi';
import { openLibraryItem, useLibraryUi } from './libraryUi';
import { sendLibraryItem, sendLibraryItemToChat } from './librarySend';
import { getLibraryChatTarget } from './chatTarget';

/** The icons a prompt can carry (moved here from the snippet modal). */
export const SNIPPET_EMOJIS = ['🔍', '🧪', '🐛', '✨', '📝', '🚀', '♻️', '🔒', '📦', '🎨', '⚡', '🧹', '💬', '📊', '🛠️', '✅', '🔥', '🧠', '📋'];

/** The name an item shows: its own, or the untitled name of its kind. */
export const libraryTitle = (f: Pick<LibraryFields, 'name' | 'kind'>): string =>
  f.name.trim() || (f.kind === 'prompt' ? tr('Prompt bez nazwy') : tr('Notatka bez nazwy'));

/** The item as stored now (null once it is gone). */
const current = (id: string): LibraryItem | null => findLibraryItem(getS(), id);

/** The item open in the Library column. */
const openInColumn = (): string | null => useLibraryUi.getState().openId;
const hasTab = (id: string): boolean => useFileStore.getState().documents.some((d) => d.note?.noteId === id);

/** The item in a tab of the strip (the column goes back to its list, the item is not shown twice). */
export function openLibraryTab(item: LibraryItem): void {
  const f = libraryFields(item);
  if (openInColumn() === f.id) closeNoteInPanel();
  openNoteDocument(f.id, libraryTitle(f), f.projectId ?? '');
}

/**
 * "Zmień na notatkę / prompt": moves the item to the other kind and returns its id afterwards (a prompt id a note cannot
 * hold gets a new one), or null when nothing changed. At the note limit, or when the name or the
 * text would not fit in a note, it refuses with a message. The column and the tab
 * that showed the item follow it to its new id.
 */
export function convertLibraryItemUi(id: string): string | null {
  const item = current(id);
  if (!item) return null;
  const to = item.kind === 'note' ? 'prompt' : 'note';
  if (to === 'note' && getS().notes.length >= NOTE_LIMITS.count) {
    toast(tr('Limit notatek to {count}. Usuń jakąś notatkę, aby zamienić ten prompt.', { count: NOTE_LIMITS.count }), 'error');
    return null;
  }
  if (item.kind === 'prompt') {
    const { name, text } = promptAsNote(item.snippet);
    if (name.length > NOTE_LIMITS.name) {
      toast(tr('Nazwa tego promptu jest za długa dla notatki (najwyżej {limit} znaków). Skróć ją i spróbuj ponownie.', { limit: NOTE_LIMITS.name }), 'error');
      return null;
    }
    if (text.length > NOTE_LIMITS.text) {
      toast(tr('Ten prompt jest za długi na notatkę (najwyżej {limit} znaków razem z tagami). Skróć go i spróbuj ponownie.', { limit: noteTextLimit() }), 'error');
      return null;
    }
  }
  const wasOpen = openInColumn() === id;
  const hadTab = hasTab(id);
  const result: { id: string | null } = { id: null };
  update((s) => {
    const next = convertLibraryItem(s, id, to);
    if (next === s) return s;
    // The converted item goes first in its new array.
    result.id = to === 'note' ? next.notes[0].id : next.snippets[0].id;
    return next;
  });
  const nextId = result.id;
  if (nextId && nextId !== id) {
    // The tab opens directly (not through openLibraryTab), so an item shown in both places keeps its column too.
    const moved = current(nextId);
    if (hadTab && moved) {
      const f = libraryFields(moved);
      openNoteDocument(f.id, libraryTitle(f), f.projectId ?? '');
    }
    if (wasOpen) openLibraryItem(nextId);
  }
  return nextId;
}

/** A copy of the item right below it (unpinned, named "<name> (2)"; one without a name stays so); returns its id, or null. */
export function duplicateLibraryItem(id: string): string | null {
  const item = current(id);
  if (!item) return null;
  const copyId = uid();
  const { name: own } = libraryFields(item);
  const nameAmong = (all: readonly { name: string }[], max?: number): string => (own.trim() ? freeTitle(own, all.map(({ name }) => name), max) : own);
  if (item.kind === 'note') {
    if (getS().notes.length >= NOTE_LIMITS.count) return null;
    const { pinned: _pinned, ...rest } = item.note;
    const copy: Note = { ...rest, id: copyId, name: nameAmong(getS().notes, NOTE_LIMITS.name), updatedAt: Date.now() };
    update((s) => moveNote(upsertNote(s, copy), copy.id, id, 'after'));
    return copyId;
  }
  const { pinned: _pinned, ...rest } = item.snippet;
  const copy: Snippet = { ...rest, id: copyId, name: nameAmong(getS().snippets), updatedAt: Date.now() };
  update((s) => {
    const at = s.snippets.indexOf(item.snippet);
    if (at < 0) return s;
    const snippets = [...s.snippets];
    snippets.splice(at + 1, 0, copy);
    return { ...s, snippets };
  });
  return copyId;
}

/** Asks first, then deletes the item. */
export async function confirmDeleteLibraryItem(id: string): Promise<void> {
  const item = current(id);
  if (!item) return;
  const f = libraryFields(item);
  const body = f.kind === 'note' ? tr('Notatka i cały jej tekst zostaną usunięte.') : tr('Zapisany prompt zostanie usunięty z biblioteki.');
  const choice = await askChoice(tr('Usunąć „{name}”?', { name: libraryTitle(f) }), body, [{ label: tr('Usuń'), value: 'yes', danger: true }]);
  if (choice === 'yes') update((s) => removeLibraryItem(s, id));
}

export interface LibraryMenuContext {
  /** Where the menu opens: a card of the list, the editor in the column, or the item's tab. */
  place: 'card' | 'panel' | 'tab';
  onOpen?(): void;
  onRename?(): void;
  /** Move up / down in the list (cards in the user's own order). */
  onMoveUp?(): void;
  onMoveDown?(): void;
}

/** The actions of an item, the same for both kinds (export only for notes, icons only for prompts). */
export function libraryMenuItems(item: LibraryItem, ctx: LibraryMenuContext): MenuItem[] {
  const f = libraryFields(item);
  const id = f.id;
  const prompt = f.kind === 'prompt';
  const projectId = getS().activeProjectId;
  const act = (run: (item: LibraryItem) => void) => () => { const now = current(id); if (now) run(now); };
  const edit = (patch: Parameters<typeof editLibraryItem>[2]) => () => update((s) => editLibraryItem(s, id, patch));
  const icon = item.kind === 'prompt' && typeof item.snippet.icon === 'string' ? item.snippet.icon : '';
  const out: MenuItem[] = [{ header: libraryTitle(f) }];
  if (ctx.onOpen) out.push({ id: 'open', label: tr('Otwórz'), icon: 'edit', onSelect: ctx.onOpen });
  out.push(ctx.place === 'tab'
    ? { id: 'show-panel', label: tr('Pokaż w bibliotece'), icon: 'panel-right', onSelect: () => openNoteInPanel(id) }
    : { id: 'open-tab', label: tr('Otwórz w karcie'), icon: 'open-tab', onSelect: act(openLibraryTab) });
  if (ctx.onRename) out.push({ id: 'rename', label: tr('Zmień nazwę'), icon: 'edit', onSelect: ctx.onRename });
  out.push(
    { id: 'pin', label: f.pinned ? tr('Odepnij') : tr('Przypnij na górze'), icon: f.pinned ? 'unpin' : 'pin', onSelect: () => update((s) => toggleLibraryPin(s, id)) },
    {
      id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', onSelect: () => { duplicateLibraryItem(id); },
      disabled: !prompt && getS().notes.length >= NOTE_LIMITS.count,
    },
    { separator: true },
    { id: 'copy', label: tr('Kopiuj treść'), icon: 'copy', disabled: !f.text, onSelect: act((now) => window.mc.clipboardWrite(libraryFields(now).text)) },
    { id: 'send-cell', label: tr('Wyślij do komórki'), icon: 'send', disabled: !f.text, onSelect: act((now) => sendLibraryItem(now, 'focused')) },
    { id: 'send-all', label: tr('Wyślij do wszystkich komórek'), icon: 'grid', disabled: !f.text, onSelect: act((now) => sendLibraryItem(now, 'all')) },
    { id: 'send-chat', label: tr('Wyślij do czatu'), icon: 'chat', disabled: !f.text || !getLibraryChatTarget(), onSelect: act((now) => { void sendLibraryItemToChat(now); }) },
    { separator: true },
    {
      id: 'convert', label: prompt ? tr('Zmień na notatkę') : tr('Zmień na prompt'), icon: prompt ? 'note' : 'snippet', testId: 'library-convert',
      onSelect: () => { convertLibraryItemUi(id); },
    },
  );
  if (!prompt) out.push({ id: 'export', label: tr('Eksportuj do pliku…'), icon: 'download', onSelect: act((now) => { if (now.kind === 'note') void exportNote(now.note); }) });
  if (prompt) {
    out.push({
      id: 'icon', label: tr('Ikona'), icon: 'sparkle',
      submenu: [
        ...SNIPPET_EMOJIS.map((emoji, i): MenuItem => ({ id: `icon-${i}`, label: emoji, checked: icon === emoji, onSelect: edit({ icon: emoji }) })),
        { id: 'icon-none', label: tr('Bez ikony'), checked: !icon, onSelect: edit({ icon: null }) },
      ],
    });
  }
  if (ctx.onMoveUp || ctx.onMoveDown) out.push({ separator: true });
  if (ctx.onMoveUp) out.push({ id: 'move-up', label: tr('Przesuń wyżej'), icon: 'move-up', onSelect: ctx.onMoveUp });
  if (ctx.onMoveDown) out.push({ id: 'move-down', label: tr('Przesuń niżej'), icon: 'move-down', onSelect: ctx.onMoveDown });
  if (projectId || f.projectId) {
    out.push({
      id: 'scope', label: f.projectId ? tr('We wszystkich projektach') : tr('Tylko w tym projekcie'), icon: 'folder',
      onSelect: act((now) => {
        const scoped = libraryFields(now).projectId;
        const active = getS().activeProjectId;
        if (scoped || active) update((s) => editLibraryItem(s, id, { projectId: scoped ? null : active }));
      }),
    });
  }
  out.push(
    { separator: true },
    { header: tr('Kolor') },
    { colors: PROJECT_COLORS, onPick: (color) => update((s) => editLibraryItem(s, id, { color })) },
  );
  if (f.color) out.push({ id: 'color-none', label: tr('Bez koloru'), onSelect: edit({ color: null }) });
  out.push(
    { separator: true },
    { id: 'delete', label: tr('Usuń'), icon: 'trash', danger: true, onSelect: () => { void confirmDeleteLibraryItem(id); } },
  );
  return out;
}
