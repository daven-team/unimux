// Notes (1.0.7), the renderer's side outside the Library column: new notes (blank, from a template, from a selection, from
// files), a note as a tab, export and pasted images. The Library column and the note tab both use these.
import type { Cell, Note } from '../../shared/types';
import { NOTE_LIMITS } from '../../shared/notes';
import { libraryFields, libraryItems } from '../../shared/library';
import { findCell, getProfile, moveNote, uid, upsertNote } from '../../shared/state';
import { cellLabel } from '../../shared/agentWork';
import { shownProfileName } from '../../shared/profiles';
import { sshHeaderName } from '../../shared/ssh';
import {
  captureSourceLine, exportFileName, IMPORT_MAX_BYTES, isImportableNoteFile, isoDate, noteFromFile, noteFromTemplate, noteImageMarkdown,
  NOTE_IMAGE_MAX_BYTES, NOTE_IMAGE_TYPES, plainLine, type NoteTemplateId,
} from '../../shared/noteTools';
import { chosenLanguage, tr } from './i18n';
import { getS, getUi, toast, update, useStore } from './store';
import { openNoteDocument, syncNoteDocuments } from './files';
import { terminals } from './terminals/TerminalManager';
import { focusedTerminalCell } from './terminals/terminalFind';
import { closeLibraryItem, openLibraryItem, showLibraryList, useLibraryUi } from './library/libraryUi';

/** A #tag clicked in a note's preview: the Library shows the list of the items with that tag. */
export function filterNotesByTag(tag: string): void {
  if (tag) showLibraryList(`#${tag} `);
}

/** Shows a note in the Library column (the column opens when closed). */
export function openNoteInPanel(id: string, opts: { rename?: boolean; fresh?: boolean; cursor?: number } = {}): void {
  openLibraryItem(id, opts);
}
export const closeNoteInPanel = (): void => closeLibraryItem();

/** The item shown in the Library column, null for the list. */
const openInPanel = (): string | null => useLibraryUi.getState().openId;

/** How many characters a note holds, as the messages show it. */
export const noteTextLimit = (): string => NOTE_LIMITS.text.toLocaleString(chosenLanguage());

const noteLimitText = (): string => tr('Limit notatek to {count}. Usuń jakąś notatkę, aby dodać nową.', { count: NOTE_LIMITS.count });

/** Adds a note like addNote; at the note limit it says so and returns null. */
export function addNoteOrTell(fields: Partial<Note> & { name: string }): Note | null {
  const note = addNote(fields);
  if (!note) toast(noteLimitText(), 'error');
  return note;
}

/**
 * Adds a note at the top of the list (or right below `after`) and returns it; null at the note limit, where one more would
 * push the last note out at the next load.
 */
export function addNote(fields: Partial<Note> & { name: string }, after?: string): Note | null {
  if (getS().notes.length >= NOTE_LIMITS.count) return null;
  const note: Note = { id: uid(), text: '', updatedAt: Date.now(), ...fields, name: fields.name.slice(0, NOTE_LIMITS.name), ...(fields.text ? { text: fields.text.slice(0, NOTE_LIMITS.text) } : {}) };
  update((st) => {
    const added = upsertNote(st, note);
    // New notes come first: the list shows the newest work at the top in the user's own order too.
    const target = after ?? st.notes[0]?.id ?? null;
    return target ? moveNote(added, note.id, target, after ? 'after' : 'before') : added;
  });
  return note;
}

const templateWords = () => ({
  daily: tr('Notatka dzienna'), goals: tr('Cele na dziś'), notes: tr('Notatki'),
  meeting: tr('Spotkanie'), date: tr('Data'), attendees: tr('Uczestnicy'), agenda: tr('Agenda'), actions: tr('Do zrobienia'),
  checklist: tr('Lista zadań'),
});

/** A new note, blank or from a template, opened in the panel for writing. A second daily note of the same day opens the first. */
export function createNote(template: NoteTemplateId | null = null, projectId?: string): void {
  const scope = projectId ? { projectId } : {};
  if (!template) {
    const note = addNoteOrTell({ name: tr('Nowa notatka'), ...scope });
    if (note) openNoteInPanel(note.id, { rename: true, fresh: true });
    return;
  }
  const { name, text, cursor } = noteFromTemplate(template, templateWords(), new Date(), chosenLanguage());
  if (template === 'daily') {
    const today = getS().notes.find((n) => n.name === name && (n.projectId ?? '') === (projectId ?? ''));
    if (today) { openNoteInPanel(today.id); return; }
  }
  const note = addNoteOrTell({ name, text, ...scope });
  if (note) openNoteInPanel(note.id, { fresh: true, cursor });
}

/** A fence around captured terminal output, longer than any run of backticks in it. */
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}\n`;
}

/** A cell's label as its header shows it: an SSH cell its name or host, others their name, conversation title or profile. */
function shownCellLabel(cell: Cell): string {
  const s = getS();
  if (cell.ssh) return sshHeaderName(cell.name) || s.sshHosts.find((h) => h.id === cell.ssh!.hostId)?.label || tr('Terminal');
  return cellLabel(cell, getUi().sessionTitles, shownProfileName(getProfile(s, cell.profileId), s.settings.shell, tr));
}

/**
 * Quick capture (Mod+Shift+L, the palette, the panel's menu): the selected text of the terminal in focus, of an editor or of
 * the page becomes a new note. Terminal output goes into a code block (its spacing kept); the first line names the note.
 */
export function captureSelectionToNote(): void {
  const cellId = focusedTerminalCell() ?? getUi().focusedCellId;
  const fromTerminal = cellId ? terminals.xterm(cellId)?.getSelection() ?? '' : '';
  const text = (fromTerminal.trim() ? fromTerminal : window.getSelection()?.toString() ?? '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  if (!text.trim()) { toast(tr('Zaznacz tekst w terminalu albo w edytorze, aby zrobić z niego notatkę.')); return; }
  const first = plainLine(text.split('\n').find((line) => line.trim()) ?? '').replace(/\s+/g, ' ');
  const name = first.length > 60 ? `${first.slice(0, 57).trimEnd()}…` : first || tr('Zaznaczenie {date}', { date: isoDate(new Date()) });
  // Where it came from: the cell as its header names it, its grid and the time, in a quiet line above the captured text.
  const found = fromTerminal.trim() && cellId ? findCell(getS(), cellId) : null;
  const source = `${captureSourceLine(found ? { cell: shownCellLabel(found.cell), grid: found.tab.name } : null, new Date())}\n\n`;
  const body = source + (fromTerminal.trim() ? fenced(text) : `${text}\n`);
  if (body.length > NOTE_LIMITS.text) {
    toast(tr('Zaznaczony tekst jest za długi na notatkę (najwyżej {limit} znaków). Zaznacz mniej.', { limit: noteTextLimit() }), 'error');
    return;
  }
  const note = addNoteOrTell({ name, text: body });
  if (!note) return;
  openNoteInPanel(note.id, { fresh: false });
  toast(tr('Utworzono notatkę „{name}”.', { name }));
}

/** Files dropped on the panel or picked to import: Markdown and text files become notes (others are skipped, and so is one too long for a note). */
export async function importNoteFiles(files: readonly File[]): Promise<void> {
  const importable = files.filter((f) => isImportableNoteFile(f.name));
  const usable = importable.filter((f) => f.size <= IMPORT_MAX_BYTES);
  let tooLong = importable.length - usable.length;
  let namedTooLong = 0;
  let isFull = false;
  let added = 0;
  let last: Note | null = null;
  for (const file of usable.slice(0, 50)) {
    try {
      const { name, text, language } = noteFromFile(file.name, await file.text());
      if (text.length > NOTE_LIMITS.text) { tooLong++; continue; }
      if (name.length > NOTE_LIMITS.name) { namedTooLong++; continue; }
      const note = addNote({ name: name || tr('Notatka bez nazwy'), text, ...(language ? { language } : {}) }, last?.id);
      if (!note) { isFull = true; break; }
      last = note;
      added++;
    } catch { /* unreadable: counted as skipped below */ }
  }
  if (added === 1 && last) openNoteInPanel(last.id);
  const missed = files.length - added;
  const reasons = [
    ...(tooLong ? [tr('Pliki za długie na notatkę (najwyżej {limit} znaków): {count}.', { limit: noteTextLimit(), count: tooLong })] : []),
    ...(namedTooLong ? [tr('Pliki z nazwą za długą dla notatki (najwyżej {limit} znaków): {count}. Skróć nazwy i spróbuj ponownie.', { limit: NOTE_LIMITS.name, count: namedTooLong })] : []),
    ...(isFull ? [noteLimitText()] : []),
  ];
  if (added) toast([missed ? tr('Zaimportowano notatki: {count}. Pominięto pliki: {skipped}.', { count: added, skipped: missed }) : tr('Zaimportowano notatki: {count}.', { count: added }), ...reasons].join(' '));
  else if (reasons.length) toast(reasons.join(' '), 'error');
  else toast(tr('Nie znaleziono plików .md ani .txt do zaimportowania.'), 'error');
}

/** The picker of "Import files…": a file input outside the page (no main process needed to read the chosen files). */
export function pickNoteFiles(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.md,.markdown,.txt,.text';
  input.onchange = () => { void importNoteFiles(Array.from(input.files ?? [])); };
  input.click();
}

/** Saves the note as a file where the user picks (Markdown as .md, a note in another language with its own extension). */
export async function exportNote(note: Note): Promise<void> {
  const r = await window.mc.notes.exportFile(exportFileName(note.name.trim() || tr('Notatka bez nazwy'), note.language), note.text);
  if (r.ok) toast(tr('Zapisano notatkę w {path}', { path: r.path ?? '' }));
  else if (!r.cancelled) toast(tr('Nie udało się zapisać notatki do pliku.'), 'error');
}

/** A pasted image is saved in the data folder; its Markdown link goes into the note (null when refused). */
export async function saveNoteImage(file: File): Promise<string | null> {
  if (!NOTE_IMAGE_TYPES[file.type]) { toast(tr('Ten format obrazu nie jest obsługiwany (PNG, JPEG, GIF, WebP).'), 'error'); return null; }
  if (file.size > NOTE_IMAGE_MAX_BYTES) { toast(tr('Obraz jest za duży (najwyżej 8 MB).'), 'error'); return null; }
  const name = await window.mc.notes.saveImage(new Uint8Array(await file.arrayBuffer()), file.type).catch(() => null);
  if (!name) { toast(tr('Nie udało się zapisać obrazu.'), 'error'); return null; }
  return noteImageMarkdown(name, tr('obraz'));
}

/** The note in a tab of the strip (the panel goes back to its list, the note is not shown twice). */
export function openNoteTab(note: Note): void {
  if (openInPanel() === note.id) closeNoteInPanel();
  openNoteDocument(note.id, note.name.trim() || tr('Notatka bez nazwy'), note.projectId ?? '');
}

// Item tabs follow their notes and prompts (renamed, moved to a project, converted, deleted), whoever changed them (this
// window, MCP, a sync). A prompt's tab uses the same tab id as a note's: ids are unique across both arrays.
useStore.subscribe((st, prev) => {
  if (st.s.notes === prev.s.notes && st.s.snippets === prev.s.snippets) return;
  const items = libraryItems(st.s).map((item) => {
    const f = libraryFields(item);
    return { id: f.id, name: f.name.trim() || (f.kind === 'prompt' ? tr('Prompt bez nazwy') : tr('Notatka bez nazwy')), projectId: f.projectId };
  });
  syncNoteDocuments(items, tr('Notatka bez nazwy'));
});
