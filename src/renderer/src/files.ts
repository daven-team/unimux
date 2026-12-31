import { create } from 'zustand';
import { detectLanguage, type Language } from '../../shared/languages';
import { askChoice, getS, getUi, setUi, update } from './store';
import { refreshGitBadges } from './git/gitBadges';
import { tr } from './i18n';
import { useSftpStore } from './sftpStore';
import { leaveMainViews } from './shell/railView';
import { closeDetail, fileKey, hasUnsaved, revealWork } from './shell/rightPanelStore';
import type { GitDiffSource } from '../../shared/git';
import type { ProjectFilePreview } from '../../shared/types';
import { documentId, documentsUnder, removeDocuments, retargetDocuments, type FileMoveRecord } from '../../shared/fileOps';
import { cleanStamp, FILE_GONE, localRelativePath, movedSource, POSIX_PATHS, retargetSourceDocuments, sourceDocumentId, sourceName, sourceUnder, TEXT_ENCODINGS, validSource, type EditorWarning, type FileSource, type PathRules, type RemoteStamp, type SourceScope, type TextEncodingName } from '../../shared/editorSource';
import type { RedisTabRef } from '../../shared/redisView';
import { initRemoteSessions, pinHosts, sftpErrorMessage, withSession } from './remoteSessions';
import { dbTabId, validDbTabRef, type DbTabRef } from '../../shared/dbTabs';
import { keepTab, openTab, swapOrderKey, type OpenMode } from '../../shared/previewTabs';
import { detachedId } from './windowRole';
import { noteTabId } from '../../shared/noteTools';

export interface FileDocument {
  id: string;
  projectId: string;
  relativePath: string;
  name: string;
  text: string;
  savedText: string;
  diskText: string;
  /** 'tooLarge': a remote file over the editor's limit (the tab offers a download). */
  status: 'loading' | 'ready' | 'error' | 'binary' | 'truncated' | 'image' | 'table' | 'tooLarge';
  /**
   * A file outside the projects (0.9.9): a remote file of a saved SSH host or a local file opened from the SFTP view. Such tabs
   * have projectId '' (shown in every project) and relativePath = the full path. Absent: a project file.
   */
  source?: FileSource;
  /**
   * A database tab (1.0.0): table data, a SQL editor or a DDL view; projectId '' (shown in every project). `text` is the SQL
   * of an editor tab, or the staged edits of a table tab (serialized, '' when there are none): unsaved ones are kept as drafts.
   */
  db?: DbTabRef;
  /** A Redis view of the database viewer (1.0.0): never read from or written to disk and never a draft (nothing to save). */
  redis?: RedisTabRef;
  /** A note of the Notes panel opened as a tab (1.0.7): its text lives in the state (the note), never on disk and never a draft. */
  note?: { noteId: string };
  /**
   * An untitled text tab (File > New text file): its number ('Bez tytułu 1'), projectId '', no file behind it until Save As
   * binds it to one. Its unsaved text is a draft like any other.
   */
  untitled?: number;
  /** Remote text files: the encoding the save writes back (BOM and UTF-16 kept). */
  encoding?: TextEncodingName;
  /** A non-blocking note of the last save (permissions or owner not kept); never stored. */
  notice?: string;
  saving: boolean;
  error: string | null;
  wrap: boolean;
  markdownView?: 'preview' | 'source';
  /** CSV / TSV: the table or the text source. */
  dataView?: 'table' | 'source';
  /** Size on disk in bytes (shown for read-only views; a 'truncated' text holds only its beginning). */
  size?: number;
  /** An image or a Parquet table read by main; never persisted (only unsaved drafts are). */
  view?: Extract<ProjectFilePreview, { kind: 'image' | 'table' }>;
  /** A read-only git diff opened as a tab instead of a file. */
  diff?: DiffRef;
  /**
   * The file on disk is no longer the text this tab started from and the tab has unsaved edits: 'changed' = noticed by a
   * check (a notice), 'save' = a save was refused for it. Both offer Reload, Show diff and Overwrite.
   */
  diskConflict?: 'changed' | 'save';
  /** The text on disk when the conflict was last seen (for the diff). */
  externalText?: string;
  /** Size and modification time seen when the text was last read: a check reads the file again only when they changed. */
  diskStamp?: RemoteStamp;
  /**
   * Size and modification time of the disk text behind a 'changed' notice. Kept apart from diskStamp (which always belongs
   * to diskText): a tab with unsaved edits skips re-reading the same conflict, a tab undone back to clean reads it again.
   */
  conflictStamp?: { size: number; mtimeMs: number };
  /**
   * The preview tab (a file opened with a single click; its title in italics): the next file opened that way takes its place.
   * A double click, an edit, a save or a drag keeps the tab (shared/previewTabs.ts). Never on a tab with unsaved changes.
   */
  preview?: boolean;
}
export interface DiffRef { source: GitDiffSource; path: string; oldPath?: string; hash?: string; worktree?: string }
const labels = {
  dirty: ['Unsaved changes', 'Niezapisane zmiany', 'Ungespeicherte Änderungen', 'Cambios sin guardar', 'Modifications non enregistrées', 'Alterações não guardadas'],
  discard: ['Discard', 'Odrzuć', 'Verwerfen', 'Descartar', 'Ignorer', 'Descartar'],
  close: ['Save changes before closing?', 'Zapisać zmiany przed zamknięciem?', 'Änderungen vor dem Schließen speichern?', '¿Guardar antes de cerrar?', 'Enregistrer avant de fermer ?', 'Guardar antes de fechar?'],
  saving: ['Saving…', 'Zapisywanie…', 'Speichern…', 'Guardando…', 'Enregistrement…', 'A guardar…'],
  saved: ['Saved', 'Zapisano', 'Gespeichert', 'Guardado', 'Enregistré', 'Guardado'],
  largeNotice: ['Read-only view: the first {shown} of {total}. Open the file in an external editor to see all of it.', 'Tylko do odczytu: pierwsze {shown} z {total}. Otwórz plik w zewnętrznym edytorze, aby zobaczyć całość.', 'Nur Lesen: die ersten {shown} von {total}. Öffne die Datei in einem externen Editor, um alles zu sehen.', 'Solo lectura: los primeros {shown} de {total}. Abre el archivo en un editor externo para verlo completo.', 'Lecture seule : les premiers {shown} sur {total}. Ouvrez le fichier dans un éditeur externe pour tout voir.', 'Só de leitura: os primeiros {shown} de {total}. Abra o ficheiro num editor externo para ver tudo.'],
  tooLarge: ['This file exceeds 256 KB and cannot be edited safely here.', 'Ten plik przekracza 256 KB i nie może być tu bezpiecznie edytowany.', 'Diese Datei ist größer als 256 KB und kann hier nicht sicher bearbeitet werden.', 'Este archivo supera 256 KB y no se puede editar aquí con seguridad.', 'Ce fichier dépasse 256 Ko et ne peut pas être modifié ici en sécurité.', 'Este ficheiro excede 256 KB e não pode ser editado aqui em segurança.'],
  failed: ['Could not save. Your draft is preserved.', 'Nie udało się zapisać. Szkic został zachowany.', 'Speichern fehlgeschlagen. Der Entwurf bleibt erhalten.', 'No se pudo guardar. El borrador se conserva.', 'Échec de l’enregistrement. Le brouillon est conservé.', 'Não foi possível guardar. O rascunho foi preservado.'],
  invalid: ['Invalid file content.', 'Nieprawidłowa treść pliku.', 'Ungültiger Dateiinhalt.', 'Contenido de archivo no válido.', 'Contenu du fichier non valide.', 'Conteúdo de ficheiro inválido.'],
  binary: ['Binary files or unsupported encodings cannot be edited.', 'Nie można edytować pliku binarnego lub nieobsługiwanego kodowania.', 'Binärdateien oder nicht unterstützte Kodierungen können nicht bearbeitet werden.', 'No se pueden editar archivos binarios o codificaciones no admitidas.', 'Les fichiers binaires ou les encodages non pris en charge ne peuvent pas être modifiés.', 'Não é possível editar ficheiros binários ou codificações não suportadas.'],
} as const;
export function fileLabel(key: keyof typeof labels, language: Language = getS().settings.language ?? detectLanguage(navigator.languages)): string {
  return labels[key][['en', 'pl', 'de', 'es', 'fr', 'pt'].indexOf(language)];
}
export function fileErrorLabel(message: string, language: Language): string {
  // A save conflict comes as a code (ProjectFileWriteResult.code) and is shown as FileDocument.diskConflict, not here.
  const key = message === 'Nieprawidłowa treść pliku.' ? 'invalid'
    : message === 'Plik jest zbyt duży do bezpiecznej edycji.' ? 'tooLarge'
    : message.startsWith('Nie można edytować pliku binarnego') ? 'binary' : null;
  return key ? fileLabel(key, language) : message;
}
const normalize = (text: string) => text.replace(/\r\n|\r/g, '\n');
/** A detached window (1.0.6) keeps its tab's draft under its own key: the windows share one localStorage. */
export const draftStorageKey = (windowId: string | null): string => (windowId === null ? 'mc-file-drafts-v1' : `mc-file-drafts-v1:${windowId}`);
const storageKey = draftStorageKey(detachedId);
function restoreDrafts(): FileDocument[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((d): d is FileDocument => d && typeof d.id === 'string' && typeof d.projectId === 'string' && typeof d.relativePath === 'string' && typeof d.name === 'string' && typeof d.text === 'string' && typeof d.savedText === 'string' && typeof d.diskText === 'string'
      // A remote or local draft must still name its file, and its id must be the one that file gets (one tab per file).
      && (d.source === undefined || (validSource(d.source) && d.id === sourceDocumentId(d.source) && d.projectId === ''))
      && (d.db === undefined || (validDbTabRef(d.db) && d.id === dbTabId(d.db) && d.projectId === '' && d.source === undefined))
      && (d.untitled === undefined || (Number.isSafeInteger(d.untitled) && d.untitled > 0 && d.id === untitledTabId(d.untitled) && d.projectId === '' && d.source === undefined && d.db === undefined)))
      // No stamps: the first check after a start reads the file again and brings back a conflict notice when the disk moved on.
      // A remote draft keeps the stamp it was opened from: its save compares it with the server file.
      .map((d) => ({
        ...d, status: 'ready', saving: false, error: null, wrap: Boolean(d.wrap), diskConflict: undefined, externalText: undefined, conflictStamp: undefined, preview: undefined,
        diskStamp: d.source?.kind === 'remote' ? cleanStamp(d.diskStamp) ?? undefined : undefined, notice: undefined,
        encoding: d.encoding && TEXT_ENCODINGS.includes(d.encoding) ? d.encoding : undefined,
      }));
  } catch { return []; }
}
export const useFileStore = create<{ documents: FileDocument[]; activeFileId: string | null }>(() => ({ documents: restoreDrafts(), activeFileId: null }));
/** Old tab id -> new tab id after a rename: an in-flight save or load still reports under the old id. */
const aliases = new Map<string, string>();
function patch(id: string, changes: Partial<FileDocument>): void {
  useFileStore.setState((s) => {
    let target = id;
    for (let hops = 0; hops < 8 && !s.documents.some((d) => d.id === target) && aliases.has(target); hops++) target = aliases.get(target)!;
    return { documents: s.documents.map((d) => d.id === target ? { ...d, ...changes } : d) };
  });
}
/** Set by the Files panel when a file is opened with the keyboard (Enter): the editor then takes focus. */
export const treeOpen = { keyboard: false, hold: false };
/** The code editors on screen by tab id (registered while mounted): focusFileEditor moves the keyboard into one of them. */
const editorFocus = new Map<string, () => void>();
export function registerEditorFocus(id: string, focus: () => void): () => void {
  editorFocus.set(id, focus);
  return () => { if (editorFocus.get(id) === focus) editorFocus.delete(id); };
}
/**
 * Moves the keyboard into the editor of tab `id` (a double click or Enter on its file in the tree, like VS Code): right away
 * when the editor is on screen, else as soon as it appears (the file is still loading).
 */
export function focusFileEditor(id: string): void {
  const focus = editorFocus.get(id);
  treeOpen.keyboard = !focus;
  focus?.();
  // Under the panel that just gave way to it the editor takes no focus until the next frame.
  if (focus && globalThis.document?.activeElement?.closest('.right-panel')) requestAnimationFrame(focus);
}
/** The line an editor that is not on screen yet shows first. */
let wantedLine: { id: string; line: number } | null = null;
const editorLines = new Map<string, (line: number) => void>();
/** The code editor of tab `id` is on screen; `go` moves it to a line. Returns how to take that back. */
export function registerEditorLine(id: string, go: (line: number) => void): () => void {
  editorLines.set(id, go);
  if (wantedLine?.id === id) { go(wantedLine.line); wantedLine = null; }
  return () => { if (editorLines.get(id) === go) editorLines.delete(id); };
}
/** Shows line `line` (from 1) of the file in tab `id`, now or as soon as its editor is there. A document or a table shows its source. */
export function goToLine(id: string, line: number): void {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (!doc) return;
  setFileMarkdownView(id, 'source');
  setFileDataView(id, 'source');
  const go = editorLines.get(id);
  wantedLine = go ? null : { id, line };
  go?.(line);
}
/** A rename or move from the tree re-creates editors: they must not steal the keyboard from the tree for a moment. */
export function holdTreeFocus(): void { treeOpen.hold = true; setTimeout(() => { treeOpen.hold = false; }, 600); }
export const isFileDirty = (d: FileDocument): boolean => d.text !== d.savedText;
export function activateFile(id: string): void {
  leaveMainViews();
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (!doc) return;
  // 1.0.0: the strip shows the files of every project; a file of another project switches to that project (sidebar, Files, Git).
  if (doc.projectId && doc.projectId !== getS().activeProjectId && getS().projects.some((p) => p.id === doc.projectId)) {
    update((s) => ({ ...s, activeProjectId: doc.projectId }));
    setUi({ maximizedCellId: null });
  }
  useFileStore.setState({ activeFileId: id });
  revealWork();
  void checkFileOnDisk(id);
}
export function showTerminalTabs(): void { setUi({ isServerGridFront: false }); leaveMainViews(); useFileStore.setState({ activeFileId: null }); }
/**
 * Puts the tab `id` in the strip (see shared/previewTabs.ts): an open tab stays (a 'keep' open keeps it); a new one takes the
 * preview tab's place in the strip or opens right after the tab in front (mergeWorkspaceOrder). True when the tab was created
 * (its content still has to be read).
 */
export function placeTab(id: string, create: () => FileDocument, mode: OpenMode): boolean {
  const before = useFileStore.getState().documents;
  const result = openTab(before, id, create, mode, (d) => isFileDirty(d) || d.saving || hasUnsaved(fileKey(d.id)));
  if (!result.created) {
    if (result.documents !== before) useFileStore.setState({ documents: result.documents });
    return false;
  }
  const replaced = result.replaced;
  if (replaced) {
    loads.delete(replaced);
    // In the same tick as the tab change (one render): the strip never shows the new tab without the old one's place.
    update((s) => {
      const order = s.workspaceOrder && swapOrderKey(s.workspaceOrder, `file:${replaced}`, `file:${id}`);
      return order && order !== s.workspaceOrder ? { ...s, workspaceOrder: order } : s;
    });
  }
  useFileStore.setState({ documents: result.documents, activeFileId: id });
  revealWork();
  const gone = before.find((d) => d.id === replaced);
  if (gone?.db) dbHooks?.closed(gone);
  return true;
}
/** Keeps the preview tab `id` open (a double click on it or on its file, a drag); nothing for a kept tab. */
export function keepFile(id: string): void {
  useFileStore.setState((s) => { const documents = keepTab(s.documents, id); return documents === s.documents ? s : { documents }; });
}
/**
 * Opens a project file in a tab. 'preview' (a single click in Files, a search result): the preview tab, which the next file
 * opened that way replaces; 'keep' (a double click, Enter, an explicit Open): a tab that stays. An open file comes to the front.
 */
export async function openFile(projectId: string, relativePath: string, mode: OpenMode = 'keep'): Promise<void> {
  leaveMainViews();
  const path = relativePath.replace(/\\/g, '/');
  const id = documentId(projectId, path);
  const create = (): FileDocument => ({ id, projectId, relativePath: path, name: path.split('/').pop() ?? path, text: '', savedText: '', diskText: '', status: 'loading', saving: false, error: null, wrap: false });
  if (!placeTab(id, create, mode)) { activateFile(id); return; }
  await retryFile(id);
}

// ── where a tab's text comes from ──────────────────────────────────────────

type DiskStamp = RemoteStamp;
/** A read: what the tab shows, and for a remote file the stamp and encoding the next save needs. */
interface ReadOutcome { preview: ProjectFilePreview | { kind: 'tooLarge'; size: number }; stamp?: DiskStamp; encoding?: TextEncodingName }
/** `stamp` null: the file could not be read back, the next save compares the text. `notice`: shown in the tab. */
type WriteOutcome = { ok: true; stamp?: DiskStamp | null; notice?: string } | { ok: false; error: string; code?: 'conflict' };
/** One kind of file behind a tab: a project file, a local file outside the projects or a remote file (0.9.9). */
interface FileIO {
  /** Size and modification time; 'gone' when nothing is there any more; null when unknown (unreadable, no connection). */
  stat(doc: FileDocument): Promise<DiskStamp | 'gone' | null>;
  /** `interactive`: the user asked for it (a remote file may log in for it). */
  read(doc: FileDocument, interactive: boolean): Promise<ReadOutcome>;
  write(doc: FileDocument, text: string, expected: string): Promise<WriteOutcome>;
}

const projectIO: FileIO = {
  stat: (doc) => window.mc.statProjectFile(doc.projectId, doc.relativePath),
  read: async (doc) => ({ preview: await window.mc.readProjectFile(doc.projectId, doc.relativePath, true) }),
  write: (doc, text, expected) => window.mc.writeProjectFile(doc.projectId, doc.relativePath, text, expected),
};

/** Local files read in this page: main lets a local file be written only after this window read it (a restored draft reads first). */
const localRead = new Set<string>();
const localIO: FileIO = {
  stat: (doc) => window.mc.localFs.statFile(doc.relativePath),
  read: async (doc) => {
    const preview = await window.mc.localFs.readFile(doc.relativePath);
    if (preview.kind !== 'error') localRead.add(doc.relativePath);
    return { preview };
  },
  write: async (doc, text, expected) => {
    if (!localRead.has(doc.relativePath)) await localIO.read(doc, true);
    return window.mc.localFs.writeFile(doc.relativePath, text, expected);
  },
};

const ownerText = (o: { uid: number; gid: number }): string => `uid ${o.uid}, gid ${o.gid}`;
const warningText = (w: EditorWarning): string => (w.kind === 'mode'
  ? tr('Zapisano, ale nie udało się przywrócić uprawnień pliku ({mode}).', { mode: w.mode.toString(8).padStart(4, '0') })
  : tr('Zapisano, ale właściciel pliku zmienił się z {from} na {to}.', { from: ownerText(w.from), to: ownerText(w.to) }));

const remoteIO: FileIO = {
  async stat(doc) {
    if (doc.source?.kind !== 'remote') return null;
    const { path } = doc.source;
    // One stat request (following links, like the read), never a folder listing.
    const r = await withSession(doc.source.hostId, false, (id) => window.mc.sftp.statFile(id, path));
    return r.ok ? r.value : r.error === 'notFound' ? 'gone' : null;
  },
  async read(doc, interactive) {
    if (doc.source?.kind !== 'remote') return { preview: { kind: 'error', message: sftpErrorMessage('invalid') } };
    const { path } = doc.source;
    const r = await withSession(doc.source.hostId, interactive, (id) => window.mc.sftp.readFile(id, path));
    if (!r.ok) return { preview: { kind: 'error', message: r.error === 'login' ? r.message : r.error === 'notFound' ? FILE_GONE : sftpErrorMessage(r.error) } };
    const v = r.value;
    if (v.kind === 'text') return { preview: { kind: 'text', text: v.text, size: v.size, truncated: false }, stamp: v.stamp, encoding: v.encoding };
    if (v.kind === 'image') return { preview: { kind: 'image', mime: v.mime, dataUrl: v.dataUrl, size: v.size }, stamp: v.stamp };
    return { preview: v };
  },
  async write(doc, text, expected) {
    if (doc.source?.kind !== 'remote') return { ok: false, error: sftpErrorMessage('invalid') };
    const { path } = doc.source;
    const { hostId } = doc.source;
    const save = { text, baseline: expected, encoding: doc.encoding ?? 'utf-8', expected: doc.diskStamp ?? null };
    let r = await withSession(hostId, true, (id) => window.mc.sftp.writeFile(id, path, save));
    if (r.ok && r.value.kind === 'ownerChange') {
      // The server file belongs to another user: replacing it would make it the SSH user's. Only with the user's consent.
      const { from, to } = r.value;
      const choice = await askChoice(tr('Zmienić właściciela pliku?'), tr('{path} należy do {from}. Zapisany plik będzie należał do {to} (zapis zastępuje plik).', { path, from: ownerText(from), to: ownerText(to) }), [
        { label: tr('Zapisz mimo to'), value: 'save', danger: true },
      ]);
      if (choice !== 'save') return { ok: false, error: tr('Nie zapisano: plik na serwerze należy do innego użytkownika.') };
      r = await withSession(hostId, true, (id) => window.mc.sftp.writeFile(id, path, { ...save, allowOwnerChange: true }));
    }
    if (r.ok) {
      const v = r.value;
      if (v.kind === 'saved') return { ok: true, stamp: v.stamp, ...(v.warnings.length ? { notice: v.warnings.map(warningText).join('\n') } : {}) };
      if (v.kind === 'stranded') return { ok: false, error: tr('Nie udało się podmienić pliku na serwerze. Nowa treść jest w {part}, poprzednia wersja w {aside}. Szkic został zachowany.', { part: v.part, aside: v.aside ?? `${path}.unimux-old` }) };
      return { ok: false, error: tr('Nie zapisano: plik na serwerze należy do innego użytkownika.') };
    }
    if (r.error === 'changed') return { ok: false, code: 'conflict', error: sftpErrorMessage('changed') };
    return { ok: false, error: r.error === 'login' ? r.message : r.error === 'notFound' ? FILE_GONE : sftpErrorMessage(r.error) };
  },
};

const ioOf = (doc: FileDocument): FileIO => (doc.source?.kind === 'remote' ? remoteIO : doc.source?.kind === 'local' ? localIO : projectIO);
export const isRemoteDoc = (doc: Pick<FileDocument, 'source'>): boolean => doc.source?.kind === 'remote';

/** Opens a file outside the projects in a tab (the same file twice focuses its tab). Resolves to the tab id. */
function openSourceTab(source: FileSource): { id: string; created: boolean } {
  leaveMainViews();
  const id = sourceDocumentId(source);
  if (useFileStore.getState().documents.some((d) => d.id === id)) { activateFile(id); return { id, created: false }; }
  const document: FileDocument = { id, projectId: '', relativePath: source.path, name: sourceName(source), source, text: '', savedText: '', diskText: '', status: 'loading', saving: false, error: null, wrap: false };
  useFileStore.setState((s) => ({ documents: [...s.documents, document], activeFileId: id }));
  revealWork();
  return { id, created: true };
}

/** A remote file of a saved host in an editor tab. Resolves to the tab's status after the read (null: the tab was already open). */
export async function openRemoteFile(hostId: string, path: string): Promise<FileDocument['status'] | null> {
  const { id, created } = openSourceTab({ kind: 'remote', hostId, path });
  if (!created) return null;
  await retryFile(id);
  return useFileStore.getState().documents.find((d) => d.id === id)?.status ?? null;
}

/** Removes a tab without asking (a remote file that turned out binary or too large right after it was opened). */
export function dropTab(id: string): void {
  loads.delete(id);
  useFileStore.setState((s) => {
    const removed = removeDocuments(s.documents, s.activeFileId, [id]);
    return { documents: removed.documents, activeFileId: removed.activeId };
  });
}

/** A local file from the SFTP view's local pane: a project file when it lies in a project, else a local tab. `line`: the line it shows (a file named in a terminal). */
export async function openLocalFile(path: string, line?: number): Promise<void> {
  const caseInsensitive = window.mc.platform === 'win32' || window.mc.platform === 'darwin';
  for (const project of getS().projects) {
    const relative = localRelativePath(project.path, path, caseInsensitive);
    if (relative) {
      if (getS().activeProjectId !== project.id) update((s) => ({ ...s, activeProjectId: project.id }));
      await openFile(project.id, relative);
      if (line) goToLine(documentId(project.id, relative.replace(/\\/g, '/')), line);
      return;
    }
  }
  const { id, created } = openSourceTab({ kind: 'local', path });
  if (created) await retryFile(id);
  if (line) goToLine(id, line);
}

/**
 * Any file on this computer in an editor tab, put in front of the window (File > Open file, and the OS: "Open with unimux",
 * a file association, a file handed to a second instance). A file inside a known project opens as that project's file,
 * any other one as a local tab that belongs to no project. The same file twice focuses its tab.
 */
export async function openExternalFile(absPath: string): Promise<void> {
  const path = absPath.trim();
  if (!path) return;
  setUi({ palette: false });
  await openLocalFile(path);
}

// ── untitled tabs and Save As ──────────────────────────────────────────────

/** The tab id of untitled tab `n` (a function declaration: restoreDrafts uses it before this module finished loading). */
export function untitledTabId(n: number): string { return JSON.stringify(['untitled', n]); }

/** File > New text file: an empty untitled tab ('Bez tytułu 1', the lowest free number) in front, with the keyboard in it. */
export function newUntitledFile(): string {
  leaveMainViews();
  const used = new Set(useFileStore.getState().documents.flatMap((d) => (d.untitled ? [d.untitled] : [])));
  let n = 1;
  while (used.has(n)) n++;
  const id = untitledTabId(n);
  const name = tr('Bez tytułu {n}', { n: String(n) });
  const document: FileDocument = { id, projectId: '', relativePath: name, name, untitled: n, text: '', savedText: '', diskText: '', status: 'ready', saving: false, error: null, wrap: false };
  useFileStore.setState((s) => ({ documents: [...s.documents, document], activeFileId: id }));
  revealWork();
  focusFileEditor(id);
  return id;
}

/** True for a tab whose text can be saved under another name (any text tab: a project, local, remote or untitled file). */
export const canSaveAs = (doc: FileDocument): boolean => doc.status === 'ready' && !doc.diff && !doc.db && !doc.redis && !doc.note;

/**
 * Save As: the native save dialog picks a file, the tab's text is written there, and the tab then belongs to that file (a
 * project file when it lies in a project, else a local file); the original file stays as it was on disk. Resolves to the id
 * of the tab that now holds the text, or null when nothing was saved (cancelled, failed: the error shows in the tab).
 */
export async function saveFileAs(id: string): Promise<string | null> {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (!doc || !canSaveAs(doc) || doc.saving) return null;
  if (doc.preview) keepFile(id);
  // The file's own line endings (like a save); a new text gets the platform's.
  const eol = window.mc.platform === 'win32' ? '\r\n' : '\n';
  const endings = doc.untitled ? [] : doc.diskText.match(/\r\n|\r|\n/g) ?? [];
  let index = 0;
  const text = doc.text.replace(/\n/g, () => endings[index++] ?? endings[0] ?? eol);
  const name = doc.untitled ? `${doc.name}.txt` : doc.name;
  patch(id, { saving: true, error: null });
  let result: Awaited<ReturnType<typeof window.mc.localFs.saveAs>>;
  try { result = await window.mc.localFs.saveAs(name, text); }
  catch { patch(id, { saving: false, error: fileLabel('failed') }); return null; }
  patch(id, { saving: false });
  if (!result.ok) {
    if (!('canceled' in result)) patch(id, { error: result.error });
    return null;
  }
  return bindSavedTab(id, result.path, doc.text, text);
}

/** After a Save As: the tab `oldId` becomes the tab of the file at `path` (in its place in the strip). */
async function bindSavedTab(oldId: string, path: string, saved: string, written: string): Promise<string> {
  localRead.add(path); // main counts the written file as opened: the tab may save it in place from now on
  const { caseInsensitive } = localPathRules();
  const owner = getS().projects.map((p) => ({ p, relative: localRelativePath(p.path, path, caseInsensitive) })).find((x) => x.relative);
  const newId = owner?.relative ? documentId(owner.p.id, owner.relative.replace(/\\/g, '/')) : sourceDocumentId({ kind: 'local', path });
  const documents = useFileStore.getState().documents;
  if (newId === oldId) {
    // Saved over its own file: the tab is clean against what was written.
    patch(oldId, { savedText: saved, diskText: written, diskConflict: undefined, externalText: undefined, conflictStamp: undefined, diskStamp: undefined, error: null });
    return oldId;
  }
  const open = documents.some((d) => d.id === newId);
  if (!open) {
    update((s) => {
      const order = s.workspaceOrder && swapOrderKey(s.workspaceOrder, `file:${oldId}`, `file:${newId}`);
      return order && order !== s.workspaceOrder ? { ...s, workspaceOrder: order } : s;
    });
  }
  loads.delete(oldId);
  aliases.set(oldId, newId);
  useFileStore.setState((s) => ({ documents: s.documents.filter((d) => d.id !== oldId), activeFileId: s.activeFileId === oldId ? null : s.activeFileId }));
  await openLocalFile(path);
  // A tab of that file that was open already reads the new text (or reports the conflict with its own edits).
  if (open) void checkFileOnDisk(newId, true);
  if (owner) refreshGitBadges(owner.p.id, 600);
  return newId;
}

const loads = new Map<string, symbol>();
export async function retryFile(id: string): Promise<void> {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (!doc || doc.diff || doc.db || doc.redis || doc.note || doc.untitled || isFileDirty(doc) || doc.saving) return;
  const token = Symbol(); loads.set(id, token);
  patch(id, { status: 'loading', error: null });
  try {
    const { preview: result, stamp, encoding } = await ioOf(doc).read(doc, true);
    if (loads.get(id) !== token) return;
    const remote = stamp ? { diskStamp: stamp, encoding } : {};
    if (result.kind === 'text') patch(id, { status: result.truncated ? 'truncated' : 'ready', size: result.size, view: undefined, text: normalize(result.text), savedText: normalize(result.text), diskText: result.text, diskConflict: undefined, externalText: undefined, conflictStamp: undefined, ...remote });
    else if (result.kind === 'image' || result.kind === 'table') patch(id, { status: result.kind, size: result.size, view: result, text: '', savedText: '', diskText: '', ...remote });
    else patch(id, { status: result.kind, size: result.kind === 'binary' || result.kind === 'tooLarge' ? result.size : undefined, error: result.kind === 'error' ? result.message : null });
  } catch (error) { if (loads.get(id) === token) patch(id, { status: 'error', error: String(error) }); }
  finally { if (loads.get(id) === token) loads.delete(id); }
}
export function editFile(id: string, text: string): void {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (doc?.status !== 'ready') return;
  const next = normalize(text);
  // The first change keeps a preview tab: another file must never take the place of unsaved edits.
  patch(id, doc.preview && next !== doc.text ? { text: next, preview: undefined } : { text: next });
}
export function toggleFileWrap(id: string): void {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (doc) patch(id, { wrap: !doc.wrap });
}
export function setFileDataView(id: string, dataView: 'table' | 'source'): void {
  patch(id, { dataView });
}
/**
 * A git diff as a tab (read-only, next to the files). The same change opened twice focuses the existing tab. Like a change
 * clicked in VS Code's source control view, it opens in the preview tab unless `mode` is 'keep'.
 */
export function openDiffTab(projectId: string, diff: DiffRef, mode: OpenMode = 'preview'): void {
  const id = JSON.stringify([projectId, 'diff', diff.source, diff.hash ?? '', diff.worktree ?? '', diff.oldPath ?? '', diff.path]);
  placeTab(id, () => ({ id, projectId, relativePath: diff.path, name: diff.path.split('/').pop() ?? diff.path, text: '', savedText: '', diskText: '', status: 'ready', saving: false, error: null, wrap: false, diff }), mode);
  activateFile(id);
}
export function setFileMarkdownView(id: string, markdownView: 'preview' | 'source'): void {
  patch(id, { markdownView });
}
export async function saveFile(id: string): Promise<boolean> {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (doc?.preview) keepFile(id); // a save keeps the tab, like an edit
  if (!doc || doc.status !== 'ready' || doc.saving || doc.db || doc.redis || doc.note) return false;
  // An untitled tab has no file yet: Save asks where (the tab then belongs to the chosen file).
  if (doc.untitled) return (await saveFileAs(id)) !== null;
  if (!isFileDirty(doc)) return true;
  patch(id, { saving: true, error: null });
  try {
    const result = await ioOf(doc).write(doc, doc.text, doc.diskText);
    if (!result.ok) {
      if (result.code === 'conflict') patch(id, { diskConflict: 'save' });
      else patch(id, { error: result.error });
      return false;
    }
    const endings = doc.diskText.match(/\r\n|\r|\n/g) ?? [];
    let index = 0;
    const diskText = doc.text.replace(/\n/g, () => endings[index++] ?? endings[0] ?? '\n');
    // Edits made while saving stay dirty against the snapshot that was written.
    // A stamp of null: the file was not read back, so the next save compares the text (diskStamp cleared).
    patch(id, { savedText: doc.text, diskText, diskConflict: undefined, externalText: undefined, conflictStamp: undefined, notice: result.notice,
      ...(result.stamp !== undefined ? { diskStamp: result.stamp ?? undefined } : {}) });
    if (!doc.source) refreshGitBadges(doc.projectId, 600);
    return true;
  } catch { patch(id, { error: fileLabel('failed') }); return false; }
  finally { patch(id, { saving: false }); }
}
// ── files changed on disk ───────────────────────────────────────────────────

const checks = new Set<string>();
/** When each remote tab was last checked: a check goes over the network, so at most one per REMOTE_CHECK_MS. */
const remoteChecks = new Map<string, number>();
const REMOTE_CHECK_MS = 3000;
const sameStamp = (a: DiskStamp | undefined, b: DiskStamp): boolean => !!a && a.size === b.size && a.mtimeMs === b.mtimeMs;
/**
 * Compares an open text tab with its file on disk. A clean tab takes the new text at once; a tab with unsaved edits keeps
 * them and gets a notice (diskConflict 'changed'). Other results (gone, binary, unreadable for a moment while an agent
 * rewrites it) change nothing: saving reports them.
 */
export async function checkFileOnDisk(id: string, force = false): Promise<void> {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (!doc || doc.diff || doc.db || doc.redis || doc.note || doc.untitled || doc.status !== 'ready' || doc.saving || loads.has(id) || checks.has(id)) return;
  if (isRemoteDoc(doc)) {
    // `force`: the user just reconnected the tab.
    if (!force && Date.now() - (remoteChecks.get(id) ?? 0) < REMOTE_CHECK_MS) return;
    remoteChecks.set(id, Date.now());
  }
  checks.add(id);
  try {
    // Size and modification time first (taken before the read, so a write during the read shows up next time): the text is
    // read only when they changed since the last read. A remote tab without a connection is not checked (no login for it).
    const io = ioOf(doc);
    const stamp = await io.stat(doc);
    if (stamp === 'gone') {
      // Moved, renamed or deleted (here or elsewhere): the tab says so; its text and unsaved changes stay.
      if (useFileStore.getState().documents.some((d) => d.id === id && d.error !== FILE_GONE)) patch(id, { error: FILE_GONE });
      return;
    }
    // The file is back (restored, or moved back): the notice goes.
    if (stamp && doc.error === FILE_GONE) patch(id, { error: null });
    if (!stamp || sameStamp(doc.diskStamp, stamp) || (isFileDirty(doc) && sameStamp(doc.conflictStamp, stamp))) return;
    const { preview: result, stamp: readStamp, encoding } = await io.read(doc, false);
    const now = useFileStore.getState().documents.find((d) => d.id === id);
    // A save, load or rename that happened meanwhile knows better.
    if (!now || now.saving || loads.has(id) || now.diskText !== doc.diskText || now.relativePath !== doc.relativePath) return;
    if (result.kind !== 'text') return;
    if (result.truncated) { if (!isFileDirty(now)) void retryFile(id); return; }
    if (result.text === now.diskText) {
      patch(id, { diskStamp: stamp, conflictStamp: undefined, ...(now.diskConflict === 'changed' ? { diskConflict: undefined, externalText: undefined } : {}) });
      return;
    }
    if (!isFileDirty(now)) patch(id, { text: normalize(result.text), savedText: normalize(result.text), diskText: result.text, size: result.size, diskStamp: readStamp ?? stamp, conflictStamp: undefined, diskConflict: undefined, externalText: undefined, error: null, ...(encoding ? { encoding } : {}) });
    // diskStamp stays with diskText (the text the edits started from); the conflict has its own stamp.
    else patch(id, { diskConflict: now.diskConflict ?? 'changed', externalText: result.text, conflictStamp: stamp });
  } catch { /* the next check tries again */ }
  finally { checks.delete(id); }
}
/** Every open text tab (on focus and when an agent finished a turn); of the remote ones only the tab on screen. */
export function checkOpenFilesOnDisk(): void {
  const { documents, activeFileId } = useFileStore.getState();
  for (const d of documents) if (!d.diff && !d.db && !d.redis && !d.note && !d.untitled && d.status === 'ready' && (!isRemoteDoc(d) || d.id === activeFileId)) void checkFileOnDisk(d.id);
}
/** Conflict choice "Reload": drops the unsaved edits and reads the file again. */
export async function reloadFileFromDisk(id: string): Promise<void> {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (!doc || doc.saving) return;
  patch(id, { text: doc.savedText, diskConflict: undefined, externalText: undefined, conflictStamp: undefined, error: null });
  await retryFile(id);
}
/** The current disk (or server) text of a tab with the stamp it was read at (a remote file's), or null when unreadable. */
async function readDiskText(id: string): Promise<{ text: string; stamp?: DiskStamp; encoding?: TextEncodingName } | null> {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (!doc || doc.untitled) return null;
  try {
    const { preview: result, stamp, encoding } = await ioOf(doc).read(doc, true);
    if (result.kind !== 'text' || result.truncated) return null;
    return { text: result.text, stamp, encoding };
  } catch { return null; }
}
/** Conflict choice "Show diff": reads the current disk text into externalText; resolves to it (null when unreadable). */
export async function loadDiskText(id: string): Promise<string | null> {
  const disk = await readDiskText(id);
  if (disk) patch(id, { externalText: disk.text });
  return disk?.text ?? null;
}
/** Conflict choice "Overwrite": keeps the editor text and writes it over what is on disk now (another change in between is a new conflict). */
export async function overwriteFileOnDisk(id: string): Promise<boolean> {
  const disk = await readDiskText(id);
  if (disk === null) { patch(id, { error: fileLabel('failed') }); return false; }
  // A remote save compares the stamp of this read: a change after it is a new conflict.
  patch(id, { diskText: disk.text, diskConflict: undefined, externalText: undefined, conflictStamp: undefined, diskStamp: disk.stamp, error: null, ...(disk.encoding ? { encoding: disk.encoding } : {}) });
  return saveFile(id);
}
let watching = false;
/**
 * Keeps open tabs in step with the disk without polling every file: all open tabs are checked when the window gets focus
 * or becomes visible and when an agent finishes a turn, and only the tab on screen every few seconds while the window has focus.
 * A check compares size and modification time first and reads the text only when they changed.
 */
export function watchFilesOnDisk(): void {
  if (watching) return;
  watching = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => { clearTimeout(timer); timer = setTimeout(checkOpenFilesOnDisk, 300); };
  window.addEventListener('focus', soon);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) soon(); });
  window.mc.on('cell:hook', (_cellId, event) => { if (event === 'stop') soon(); });
  soon(); // tabs restored with unsaved drafts get their conflict notice back right after a start
  setInterval(() => {
    const { activeFileId: active, documents } = useFileStore.getState();
    // Only while the user looks at the editor: the window has focus and no settings, SFTP or rail view covers the tab. Remote tabs are
    // never polled (a check goes over the network): they are checked when they get focus.
    if (active && !document.hidden && document.hasFocus() && !getUi().settingsActive && !useSftpStore.getState().isFront && getUi().railView === null
      && !documents.some((d) => d.id === active && (isRemoteDoc(d) || d.db || d.redis || d.note || d.untitled))) void checkFileOnDisk(active);
  }, ACTIVE_CHECK_MS);
  initRemoteSessions();
  // Hosts of remote tabs with unsaved changes keep their SFTP session while the SFTP tab is closed.
  const pins = () => pinHosts(useFileStore.getState().documents.flatMap((d) => (d.source?.kind === 'remote' && isFileDirty(d) ? [d.source.hostId] : [])));
  useFileStore.subscribe((st, prev) => { if (st.documents !== prev.documents) pins(); });
  pins();
}
const ACTIVE_CHECK_MS = 2500;

/**
 * Database tabs (1.0.0) ask their own questions before closing (staged edits, an unsaved script, an open transaction; unsaved
 * Redis values) and release their session afterwards; the database module registers this at start (no import cycle).
 */
export interface DbTabHooks { confirmClose(doc: FileDocument): Promise<boolean>; closed(doc: FileDocument): void }
let dbHooks: DbTabHooks | null = null;
export function setDbTabHooks(hooks: DbTabHooks): void { dbHooks = hooks; }

const closing = new Set<string>();
export async function closeFile(id: string): Promise<boolean> {
  const doc = useFileStore.getState().documents.find((d) => d.id === id);
  if (!doc) return true;
  if (doc.saving || closing.has(id) || getUi().dialog) return false;
  closing.add(id);
  try {
    // What was typed into the panel about this tab is asked about before the tab itself.
    if (hasUnsaved(fileKey(id)) && !await closeDetail(fileKey(id))) return false;
    if (doc.db || doc.redis) {
      if (dbHooks && !await dbHooks.confirmClose(doc)) return false;
    } else if (isFileDirty(doc)) {
      const choice = await askChoice(fileLabel('close'), doc.untitled ? doc.name : doc.relativePath, [
        { label: tr('Zapisz'), value: 'save', primary: true },
        { label: fileLabel('discard'), value: 'discard', danger: true },
      ]);
      if (choice !== 'save' && choice !== 'discard') return false;
      if (choice === 'save' && doc.untitled) {
        // Saved under a new file: that file's tab is the one to close (the untitled tab is gone already).
        const saved = await saveFileAs(id);
        if (saved === null) return false;
        if (saved !== id) { closing.delete(id); return await closeFile(saved); }
      } else if (choice === 'save' && (!await saveFile(id) || useFileStore.getState().documents.some((d) => d.id === id && isFileDirty(d)))) return false;
    }
    loads.delete(id);
    useFileStore.setState((s) => {
      const documents = s.documents.filter((d) => d.id !== id);
      // The next tab on screen: one of the project shown now, or a tab outside the projects (shown in every project).
      const shown = doc.projectId || getS().activeProjectId;
      const next = documents.filter((d) => d.projectId === shown || !d.projectId).at(-1);
      return { documents, activeFileId: s.activeFileId === id ? next?.id ?? null : s.activeFileId };
    });
    if (doc.db) dbHooks?.closed(doc);
    return true;
  } finally { closing.delete(id); }
}
export function hasDirtyFiles(): boolean { return useFileStore.getState().documents.some(isFileDirty); }
/**
 * Unsaved drafts reach localStorage at most this long after a change (not on every keystroke: each write serializes every
 * draft). flushDrafts writes at once; it runs before a reload, when the window is hidden and when the app quits.
 */
export const DRAFT_SAVE_MS = 700;
let draftTimer: ReturnType<typeof setTimeout> | null = null;
/** The dirty documents of the last write: the same objects again need no new write. */
let writtenDrafts: FileDocument[] | null = null;
function writeDrafts(): void {
  if (draftTimer !== null) clearTimeout(draftTimer);
  draftTimer = null;
  const dirty = useFileStore.getState().documents.filter(isFileDirty);
  const last = writtenDrafts;
  if (last && dirty.length === last.length && dirty.every((d, i) => d === last[i])) return;
  writtenDrafts = dirty;
  // Only what a restart needs: no copy of the disk text behind a conflict, no stamps (the first check recomputes them).
  // A remote draft keeps its stamp (its save compares it with the server file) and its encoding; never a session or a secret.
  const stored = dirty.map(({ externalText: _e, diskStamp, conflictStamp: _c, diskConflict: _d, view: _v, notice: _n, preview: _p, ...draft }) => (draft.source?.kind === 'remote' ? { ...draft, diskStamp } : draft));
  try { localStorage.setItem(storageKey, JSON.stringify(stored)); } catch { /* In-memory drafts still remain protected by close confirmation. */ }
}
/** Writes pending drafts now (no-op when nothing is waiting). */
export function flushDrafts(): void {
  if (draftTimer !== null) writeDrafts();
}
useFileStore.subscribe((s, prev) => {
  if (s.documents === prev.documents) return;
  // A stored draft whose document is now clean (saved, discarded, closed) is removed at once: after a crash it must not come back.
  const written = writtenDrafts ?? [];
  if (written.some((d) => !s.documents.some((n) => n.id === d.id && isFileDirty(n)))) { writeDrafts(); return; }
  if (draftTimer === null) draftTimer = setTimeout(writeDrafts, DRAFT_SAVE_MS);
});
writtenDrafts = useFileStore.getState().documents.filter(isFileDirty); // the restored drafts are what storage holds

/** Open tabs follow renamed or moved files and folders (their text and unsaved changes stay untouched). */
export function retargetOpenFiles(projectId: string, moves: FileMoveRecord[], replaced: string[] = []): void {
  const before = useFileStore.getState();
  const result = retargetDocuments(before.documents, before.activeFileId, projectId, moves, { isDirty: isFileDirty, replaced });
  if (!result.changed) return;
  const detached = new Set(result.detached);
  // Only the tabs that changed lose their in-flight load; the others keep loading. A tab that is saving keeps its state
  // and its save reports under the old id, which now points to the new one.
  const reload: string[] = [];
  for (const [oldId, newId] of result.idMap) {
    loads.delete(oldId);
    aliases.set(oldId, newId);
    if (!detached.has(newId) && result.documents.some((d) => d.id === newId && d.status === 'loading')) reload.push(newId);
  }
  for (const id of result.closed) loads.delete(id);
  useFileStore.setState({
    documents: result.documents.map((d) => detached.has(d.id) ? { ...d, error: 'Ten plik został usunięty z dysku. Niezapisany szkic został zachowany.' } : d),
    activeFileId: result.activeId,
  });
  for (const id of reload) void retryFile(id);
}

/** After a copy replaced files: clean tabs on them reload the new content (unsaved ones keep their text; saving them reports the conflict). */
export function refreshReplacedFiles(projectId: string, replaced: string[]): void {
  if (!replaced.length) return;
  for (const id of documentsUnder(useFileStore.getState().documents, projectId, replaced)) void retryFile(id);
}

/** Tabs of trashed files: clean ones close, tabs with unsaved changes stay (marked) so the draft is not lost. */
export function forgetDeletedFiles(projectId: string, paths: string[]): void {
  const state = useFileStore.getState();
  const ids = documentsUnder(state.documents, projectId, paths);
  if (!ids.length) return;
  const keep = new Set(ids.filter((id) => state.documents.some((d) => d.id === id && isFileDirty(d))));
  const gone = ids.filter((id) => !keep.has(id));
  for (const id of ids) loads.delete(id);
  const removed = removeDocuments(state.documents, state.activeFileId, gone);
  useFileStore.setState({
    documents: removed.documents.map((d) => keep.has(d.id) ? { ...d, error: 'Ten plik został usunięty z dysku. Niezapisany szkic został zachowany.' } : d),
    activeFileId: removed.activeId,
  });
}

/** Closes several tabs one by one (each unsaved one asks first); stops when the user cancels. */
export async function closeFiles(ids: string[]): Promise<void> {
  for (const id of ids) if (!await closeFile(id)) return;
}

// ── moves and deletes in the SFTP view (0.9.9) ─────────────────────────────

/** How local paths compare on this computer. */
export const localPathRules = (): PathRules => ({ caseInsensitive: window.mc.platform === 'win32' || window.mc.platform === 'darwin', backslash: window.mc.platform === 'win32' });
const rulesOf = (scope: SourceScope): PathRules => (scope.kind === 'remote' ? POSIX_PATHS : localPathRules());

/** Marks tabs as gone (their text and unsaved changes stay; a save or check says what happened). */
function markGone(ids: string[]): void {
  if (!ids.length) return;
  const gone = new Set(ids);
  useFileStore.setState((s) => ({ documents: s.documents.map((d) => (gone.has(d.id) ? { ...d, error: FILE_GONE } : d)) }));
}

/** Project tabs under a local path, as project id + relative path (the local pane can reach files of a project). */
function projectPaths(path: string): Array<{ projectId: string; relative: string }> {
  const { caseInsensitive } = localPathRules();
  return getS().projects.flatMap((p) => { const relative = localRelativePath(p.path, path, caseInsensitive); return relative ? [{ projectId: p.id, relative }] : []; });
}

/**
 * Open tabs follow a move or rename done in the SFTP view (remote: the host's server; local: this computer, project files too).
 * A project file moved out of its project is marked as gone.
 */
export function followMoves(scope: SourceScope, moves: Array<{ from: string; to: string }>): void {
  if (!moves.length) return;
  const rules = rulesOf(scope);
  const before = useFileStore.getState();
  const moveOf = (source: FileSource): FileSource | null => {
    for (const m of moves) { const next = movedSource(source, scope, m.from, m.to, rules); if (next) return next; }
    return null;
  };
  const result = retargetSourceDocuments(before.documents, before.activeFileId, moveOf, isFileDirty);
  if (result.idMap.size) {
    const moved = new Set(result.idMap.values());
    const reload: string[] = [];
    for (const [oldId, newId] of result.idMap) {
      loads.delete(oldId);
      remoteChecks.delete(oldId);
      aliases.set(oldId, newId);
      if (result.documents.some((d) => d.id === newId && d.status === 'loading')) reload.push(newId);
    }
    for (const id of result.closed) { loads.delete(id); remoteChecks.delete(id); }
    // A moved tab whose check saw the old path gone first is fine again under its new path.
    useFileStore.setState({
      documents: result.documents.map((d) => (moved.has(d.id) && d.error === FILE_GONE ? { ...d, error: null } : d)),
      activeFileId: result.activeId,
    });
    for (const id of reload) void retryFile(id);
  }
  markGone(result.gone);
  if (scope.kind !== 'local') return;
  // Project files moved through the local pane.
  for (const m of moves) {
    for (const { projectId, relative } of projectPaths(m.from)) {
      const target = projectPaths(m.to).find((p) => p.projectId === projectId);
      if (target) retargetOpenFiles(projectId, [{ from: relative, to: target.relative }]);
      else markGone(documentsUnder(useFileStore.getState().documents, projectId, [relative]));
    }
  }
}

/** Tabs of files deleted in the SFTP view (remote: deleted on the server; local: moved to the trash) say so at once. */
export function markDeleted(scope: SourceScope, paths: string[]): void {
  if (!paths.length) return;
  const rules = rulesOf(scope);
  const docs = useFileStore.getState().documents;
  const ids = docs.filter((d) => d.source && sourceUnder(d.source, scope, paths, rules)).map((d) => d.id);
  if (scope.kind === 'local') for (const p of paths) for (const { projectId, relative } of projectPaths(p)) ids.push(...documentsUnder(docs, projectId, [relative]));
  markGone(ids);
}

// ── notes as tabs (1.0.7) ───────────────────────────────────────────────────

/**
 * Opens a note of the Notes panel in a tab (the same note twice focuses its tab). The tab shows the note's editor; its text
 * stays in the state, so the tab is never dirty and closes without a question. `projectId`: the note's project ('' = global).
 */
export function openNoteDocument(noteId: string, name: string, projectId: string): string {
  leaveMainViews();
  const id = noteTabId(noteId);
  if (!useFileStore.getState().documents.some((d) => d.id === id)) {
    const document: FileDocument = { id, projectId, relativePath: name, name, note: { noteId }, text: '', savedText: '', diskText: '', status: 'ready', saving: false, error: null, wrap: true };
    useFileStore.setState((s) => ({ documents: [...s.documents, document] }));
  }
  activateFile(id);
  return id;
}

/** Note tabs follow their notes: a renamed note renames its tab, a note moved to another project moves it, a deleted one closes it. */
export function syncNoteDocuments(notes: ReadonlyArray<{ id: string; name: string; projectId?: string }>, untitled: string): void {
  const { documents, activeFileId } = useFileStore.getState();
  if (!documents.some((d) => d.note)) return;
  const byId = new Map(notes.map((n) => [n.id, n]));
  const gone = documents.filter((d) => d.note && !byId.has(d.note.noteId)).map((d) => d.id);
  let changed = gone.length > 0;
  const next = documents.flatMap((d) => {
    if (!d.note) return [d];
    const n = byId.get(d.note.noteId);
    if (!n) return [];
    const name = n.name.trim() || untitled;
    const projectId = n.projectId ?? '';
    if (d.name === name && d.projectId === projectId) return [d];
    changed = true;
    return [{ ...d, name, relativePath: name, projectId }];
  });
  if (!changed) return;
  const removed = removeDocuments(documents, activeFileId, gone);
  useFileStore.setState({ documents: next, activeFileId: gone.length ? removed.activeId : activeFileId });
}