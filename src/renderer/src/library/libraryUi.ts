// The Library column's view state (1.3.0): the item open in it, the search, the chip and the order, plus the actions that open,
// toggle and fill it. The items themselves live in the app state (`snippets[]` and `notes[]`, see shared/library.ts).
import { create } from 'zustand';
import type { Snippet } from '../../../shared/types';
import { nextLibraryView, setLibraryOpen, type LibraryFilter } from '../../../shared/library';
import { normalizeNoteSort, NOTE_SORT_KEY, type NoteSort } from '../../../shared/noteTools';
import { uid } from '../../../shared/state';
import { tr } from '../i18n';
import { getS, update } from '../store';

/** localStorage key of the chosen order (a view setting of this computer, not part of the items). */
export const LIBRARY_SORT_KEY = 'mc-library-sort-v1';

/** Until an order is chosen here: the one the notes had in 1.2.8. */
const readSort = (): NoteSort => {
  try { return normalizeNoteSort(localStorage.getItem(LIBRARY_SORT_KEY) ?? localStorage.getItem(NOTE_SORT_KEY)); } catch { return 'manual'; }
};

export interface LibraryUiState {
  /** The item open in the column (null: the list). */
  openId: string | null;
  /** Just created: the name is selected for typing. */
  rename: boolean;
  /** Just created: the editor opens (not the preview). */
  fresh: boolean;
  /** Where the caret goes in the text (a template's place to start typing). */
  cursor: number | null;
  /** Changes with every request, so the same item asked again takes the focus again. */
  seq: number;
  query: string;
  filter: LibraryFilter;
  sort: NoteSort;
}

export const useLibraryUi = create<LibraryUiState>(() => ({
  openId: null, rename: false, fresh: false, cursor: null, seq: 0, query: '', filter: 'all', sort: readSort(),
}));

/** Opens or closes the column (the 1.2.8 flags follow it). */
const setColumnOpen = (open: boolean): void => {
  if (getS().libraryOpen !== open || getS().notesOpen !== open || getS().snippetsOpen !== false) update((s) => setLibraryOpen(s, open));
};

/** Shows an item in the column (the column opens when closed). */
export function openLibraryItem(id: string, opts: { rename?: boolean; fresh?: boolean; cursor?: number } = {}): void {
  setColumnOpen(true);
  useLibraryUi.setState((st) => ({ openId: id, rename: !!opts.rename, fresh: !!opts.fresh, cursor: opts.cursor ?? null, seq: st.seq + 1 }));
}

/** Back to the list. */
export const closeLibraryItem = (): void => useLibraryUi.setState({ openId: null, rename: false, fresh: false, cursor: null });

/** The list in the column (opened when closed) searching for `query`, e.g. a #tag clicked in a preview. */
export function showLibraryList(query: string): void {
  setColumnOpen(true);
  useLibraryUi.setState({ openId: null, rename: false, fresh: false, cursor: null, query });
}

/** The Library key (`null`) toggles the column; the notes key (`'notes'`) opens it on the notes or closes it when it is there. */
export function showLibrary(asked: LibraryFilter | null): void {
  const next = nextLibraryView(getS().libraryOpen, useLibraryUi.getState().filter, asked);
  setColumnOpen(next.open);
  if (next.filter !== useLibraryUi.getState().filter) useLibraryUi.setState({ filter: next.filter });
}

export const setLibraryQuery = (query: string): void => useLibraryUi.setState({ query });
export const setLibraryFilter = (filter: LibraryFilter): void => useLibraryUi.setState({ filter });

export function setLibrarySort(sort: NoteSort): void {
  useLibraryUi.setState({ sort });
  try { localStorage.setItem(LIBRARY_SORT_KEY, sort); } catch { /* kept for this run */ }
}

/** Puts a prompt at the top of the prompts; returns its id. */
export function addPrompt(name: string, text: string, projectId?: string): string {
  const snippet: Snippet = { id: uid(), name, text, autoSend: false, ...(projectId ? { projectId } : {}), updatedAt: Date.now() };
  update((s) => ({ ...s, snippets: [snippet, ...s.snippets] }));
  return snippet.id;
}

/** A new empty prompt, opened in the column for naming; returns its id. */
export function createPrompt(projectId?: string): string {
  const id = addPrompt(tr('Nowy prompt'), '', projectId);
  openLibraryItem(id, { rename: true, fresh: true });
  return id;
}
