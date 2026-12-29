// State and commands of the Files panel: expansion, selection, clipboard and every file operation
// (rename, move, copy, paste, duplicate, create, trash). The filesystem work itself happens in the main process.
import { create } from 'zustand';
import {
  baseName, hasGitSegment, isSameOrDescendant, parentPath, retargetByMoves, summarizeNames, topLevelPaths, validateEntryName,
  type ConflictPolicy, type FileMoveRecord, type FileOpRequest, type FileOpResult,
} from '../../shared/fileOps';
import type { MessageKey } from '../../shared/i18n';
import { fullProjectPath } from '../../shared/platform';
import { polishPlural } from '../../shared/teamPanel';
import { forgetDeletedFiles, holdTreeFocus, openFile, refreshReplacedFiles, retargetOpenFiles } from './files';
import { errorText, tr } from './i18n';
import { askChoice, askText, getS, toast } from './store';
import { showTool } from './shell/homes';
import { switchProject } from './actions';

export interface Selection { paths: string[]; anchor: string | null }
interface Clipboard { projectId: string; paths: string[]; mode: 'copy' | 'cut'; text: string }
interface Busy { opId: string; entries: number; bytes: number }

interface ExplorerStore {
  expanded: Record<string, string[]>;
  selection: Record<string, Selection>;
  clipboard: Clipboard | null;
  renaming: { projectId: string; path: string } | null;
  reveal: { projectId: string; path: string; nonce: number } | null;
  /** Bumped after every change on disk: every open folder reloads its listing. */
  refresh: number;
  busy: Busy | null;
  /** What Ctrl+Z takes back, the newest last. A delete stands in it too, or Ctrl+Z after one would undo what was done before it. */
  undo: Array<{ projectId: string; moves: FileMoveRecord[] } | { projectId: string; gone: string[]; isInBin: boolean }>;
}

export const useExplorer = create<ExplorerStore>(() => ({
  expanded: {}, selection: {}, clipboard: null, renaming: null, reveal: null, refresh: 0, busy: null, undo: [],
}));
const set = useExplorer.setState;
const get = useExplorer.getState;
const platform = () => window.mc.platform;

interface ShownTree {
  /** Scrolls the selected row into view and focuses it (the list is virtual: the row may not exist yet). */
  focusSelected(): boolean;
  /** The row the keyboard goes to when these are gone: the next one that stays, or the last one before them. */
  rowAfter(paths: string[]): string | null;
}
let shownTree: ShownTree | null = null;
export function registerTree(tree: ShownTree | null): void { shownTree = tree; }

/**
 * After a dialog closed focus is lost: bring it back to the tree so shortcuts keep working. Only when nothing else took it; a row
 * that is no longer the selected one (a context menu gives the focus back to its row, then the copy is selected) is no such thing.
 */
function refocusTree(): void {
  window.setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.matches('.explorer-tree .tree-rows .file-entry:not(.is-selected)')) return;
    if (shownTree?.focusSelected()) return;
    document.querySelector<HTMLElement>('.explorer-tree .tree-rows .file-entry.is-selected')?.focus({ preventScroll: true });
  }, 120);
}

export const bumpRefresh = (): void => set((s) => ({ refresh: s.refresh + 1 }));

// ---------- expansion and selection ----------

export const expandedSet = (projectId: string): Set<string> => new Set(get().expanded[projectId] ?? []);
export function setExpanded(projectId: string, paths: Iterable<string>): void {
  set((s) => ({ expanded: { ...s.expanded, [projectId]: [...new Set(paths)] } }));
}
export function toggleFolder(projectId: string, path: string, open?: boolean): void {
  const next = expandedSet(projectId);
  if (open ?? !next.has(path)) next.add(path); else next.delete(path);
  setExpanded(projectId, next);
}
export function expandAncestors(projectId: string, path: string): void {
  const next = expandedSet(projectId);
  for (let dir = parentPath(path); dir; dir = parentPath(dir)) next.add(dir);
  setExpanded(projectId, next);
}
export function selectPaths(projectId: string, paths: string[], anchor: string | null = paths[0] ?? null): void {
  set((s) => ({ selection: { ...s.selection, [projectId]: { paths, anchor } } }));
}
export const selectedPaths = (projectId: string): string[] => get().selection[projectId]?.paths ?? [];

/** Shows Files in its place, expands the folders down to `path`, selects it and scrolls it into view. */
export function locateInFiles(projectId: string, path: string): void {
  if (getS().activeProjectId !== projectId) switchProject(projectId);
  showTool('files');
  expandAncestors(projectId, path);
  selectPaths(projectId, [path], path);
  set({ reveal: { projectId, path, nonce: Date.now() } });
}

// ---------- applying results to the UI ----------

function applyMoves(projectId: string, moves: FileMoveRecord[], remember = true, replaced: string[] = []): void {
  if (!moves.length && !replaced.length) return;
  holdTreeFocus();
  retargetOpenFiles(projectId, moves, replaced);
  if (!moves.length) return;
  set((s) => ({
    expanded: { ...s.expanded, [projectId]: [...new Set((s.expanded[projectId] ?? []).map((p) => retargetByMoves(p, moves)))] },
    clipboard: s.clipboard && s.clipboard.projectId === projectId ? { ...s.clipboard, paths: s.clipboard.paths.map((p) => retargetByMoves(p, moves)) } : s.clipboard,
    undo: remember ? [...s.undo, { projectId, moves }].slice(-30) : s.undo,
  }));
}

let gitWarned = false;
async function confirmGit(paths: string[]): Promise<boolean> {
  if (gitWarned || !paths.some(hasGitSegment)) return true;
  const choice = await askChoice(tr('Folder .git'), tr('Ta operacja dotyczy folderu .git. Zmiany w nim mogą uszkodzić repozytorium. Kontynuować?'), [
    { label: tr('Kontynuuj'), value: 'go', danger: true, primary: true },
  ]);
  if (choice !== 'go') { refocusTree(); return false; }
  gitWarned = true;
  return true;
}

function names(paths: string[]): string {
  const { shown, more } = summarizeNames(paths.map(baseName));
  return shown.join(', ') + (more ? ` +${more}` : '');
}

const formatSize = (bytes: number): string => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;

let removeProgress: (() => void) | null = null;
function watchProgress(opId: string): () => void {
  removeProgress?.();
  let timer: number | undefined = window.setTimeout(() => set({ busy: { opId, entries: 0, bytes: 0 } }), 350);
  const off = window.mc.on('fs:progress', (progress) => {
    if (progress.opId === opId && get().busy) set({ busy: { opId, entries: progress.entries, bytes: progress.bytes } });
  });
  const stop = () => { window.clearTimeout(timer); timer = undefined; off(); set({ busy: null }); removeProgress = null; };
  removeProgress = stop;
  return stop;
}
export function cancelBusy(): void {
  const busy = get().busy;
  if (busy) window.mc.cancelFileOp(busy.opId);
}

// ---------- move and copy ----------

export interface TransferInput { projectId: string; kind: 'move' | 'copy'; paths: string[]; destination: string }

/** Moves or copies items into a folder; asks about conflicts and very large copies. Returns the moved/copied pairs. */
export async function transferEntries(input: TransferInput): Promise<FileMoveRecord[]> {
  const { projectId, kind, destination } = input;
  const paths = topLevelPaths(input.paths);
  if (!paths.length) return [];
  if (kind === 'move' && paths.every((p) => parentPath(p) === destination)) return [];
  if (!await confirmGit([...paths, destination])) return [];
  let conflict: ConflictPolicy = 'ask';
  let force = false;
  for (;;) {
    const opId = crypto.randomUUID();
    const stop = kind === 'copy' ? watchProgress(opId) : () => undefined;
    let result: FileOpResult;
    try {
      const request: FileOpRequest = { kind, paths, destination, conflict, force, opId };
      result = await window.mc.transferProjectEntries(projectId, request);
    } catch (error) { stop(); toast(String(error), 'error'); return []; }
    stop();
    if (!result.ok) {
      if (result.code === 'conflict') {
        const choice = await askChoice(tr('Konflikt nazw'),
          tr('W folderze docelowym już istnieje: {names}. Zastąpiony element trafi do kosza.', { names: names(result.conflicts.map((c) => c.path)) }), [
            ...(result.conflicts.every((c) => c.internal) ? [] : [{ label: tr('Zastąp'), value: 'replace', danger: true }]),
            { label: tr('Zachowaj oba'), value: 'keepBoth', primary: true },
            { label: tr('Pomiń'), value: 'skip' },
          ]);
        if (choice !== 'replace' && choice !== 'keepBoth' && choice !== 'skip') { refocusTree(); return []; }
        conflict = choice;
        continue;
      }
      if (result.code === 'large') {
        const choice = await askChoice(tr('Duże kopiowanie'),
          tr('Kopiowanie obejmuje co najmniej {entries} elementów i {size}. Może to potrwać. Kontynuować?', { entries: result.entries, size: formatSize(result.bytes) }), [
            { label: tr('Kopiuj mimo to'), value: 'go', primary: true },
          ]);
        if (choice !== 'go') { refocusTree(); return []; }
        force = true;
        continue;
      }
      toast(errorText(result.error), 'error');
      return [];
    }
    if (kind === 'move') applyMoves(projectId, result.done, true, result.replaced);
    else refreshReplacedFiles(projectId, result.replaced);
    bumpRefresh();
    const targets = result.done.map((m) => m.to);
    if (targets.length) {
      const next = expandedSet(projectId);
      if (destination) next.add(destination);
      setExpanded(projectId, next);
      selectPaths(projectId, targets, targets[0]);
    }
    report(kind === 'copy' ? 'Skopiowano: {count}' : 'Przeniesiono: {count}', result);
    refocusTree();
    return result.done;
  }
}

function report(key: 'Skopiowano: {count}' | 'Przeniesiono: {count}', result: Extract<FileOpResult, { ok: true }>): void {
  if (result.failed.length) {
    const first = result.failed[0];
    toast(tr('Nie udało się: {name} ({error})', { name: baseName(first.path), error: errorText(first.error) }), 'error');
  } else if (result.notes.length) toast(tr('Pominięto linki symboliczne: {names}', { names: result.notes.slice(0, 4).join(', ') }));
  else if (result.cancelled) toast(tr('Operacja została anulowana.'));
  else if (result.skipped.length && !result.done.length) toast(tr('Pominięto: {count}', { count: result.skipped.length }));
  else if (result.done.length > 1) toast(tr(key, { count: result.done.length }));
}

// ---------- rename, create, delete ----------

export async function renameEntry(projectId: string, path: string, newName: string, remember = true): Promise<string | null> {
  const invalid = validateEntryName(newName, platform());
  if (invalid) { toast(tr(invalid as Parameters<typeof tr>[0]), 'error'); return null; }
  if (!await confirmGit([path])) return null;
  const result = await window.mc.renameProjectEntry(projectId, path, newName).catch((error) => ({ ok: false as const, error: String(error) }));
  if (!result.ok) { toast(errorText(result.error), 'error'); return null; }
  if (result.from !== result.to) applyMoves(projectId, [{ from: result.from, to: result.to }], remember);
  bumpRefresh();
  selectPaths(projectId, [result.to], result.to);
  refocusTree();
  return result.to;
}

export async function createEntry(projectId: string, directory: string, kind: 'file' | 'directory'): Promise<void> {
  const name = (await askText(tr(kind === 'file' ? 'Nazwa nowego pliku' : 'Nazwa nowego folderu')))?.trim();
  if (!name) return;
  const result = await window.mc.createProjectEntry(projectId, directory, name, kind).catch((error) => ({ ok: false as const, error: String(error) }));
  if (!result.ok) { toast(errorText(result.error), 'error'); return; }
  if (directory) { const next = expandedSet(projectId); next.add(directory); setExpanded(projectId, next); }
  bumpRefresh();
  selectPaths(projectId, [result.path], result.path);
  set({ reveal: { projectId, path: result.path, nonce: Date.now() } });
  if (kind === 'file') void openFile(projectId, result.path);
}

export async function trashEntries(projectId: string, input: string[]): Promise<void> {
  // A second press while the first one is still at work means the same files, unless another one was chosen meanwhile: that one waits.
  const isOnItsWay = (path: string) => trashing.some((job) => job.projectId === projectId && job.paths.some((gone) => isSameOrDescendant(gone, path)));
  const paths = topLevelPaths(input).filter((path) => !isOnItsWay(path));
  if (!paths.length) return;
  const job = { projectId, paths };
  trashing.push(job);
  const mine = trashTurn.then(() => trash(projectId, paths)).finally(() => { trashing.splice(trashing.indexOf(job), 1); });
  trashTurn = mine.catch(() => undefined);
  await mine;
}

const trashing: { projectId: string; paths: string[] }[] = [];
/** One at a time: each may ask a question. */
let trashTurn: Promise<void> = Promise.resolve();

const MANY: Record<ReturnType<typeof polishPlural>, MessageKey> = { one: 'Przenieść do kosza?', few: 'Przenieść do kosza {n} elementy?', many: 'Przenieść do kosza {n} elementów?' };

/** What is asked before a delete that the bin alone does not make safe: `about` are the items that are the reason. */
function askTrash(reason: 'noBin' | 'repo' | 'many' | 'large', about: string[]): Promise<string | null> {
  if (reason === 'noBin') {
    return askChoice(tr('Usunąć na stałe?'), tr('Kosz tego nie przyjmie: {names}. Tego nie da się cofnąć.', { names: names(about) }), [
      { label: tr('Usuń na stałe'), value: 'go', danger: true, primary: true },
    ]);
  }
  const title = reason === 'many' ? tr(MANY[polishPlural(about.length)], { n: about.length }) : tr('Przenieść do kosza?');
  const text = reason === 'repo' ? tr('W środku jest repozytorium Git: {names}.', { names: names(about) })
    : reason === 'large' ? tr('W środku jest ponad 20 000 plików i folderów: {names}.', { names: names(about) }) : names(about);
  return askChoice(title, text, [{ label: tr('Przenieś do kosza'), value: 'go', danger: true, primary: true }]);
}

async function trash(projectId: string, paths: string[]): Promise<void> {
  if (!await confirmGit(paths)) return;
  const remove = (isConfirmed: boolean) => window.mc.deleteProjectEntries(projectId, paths, isConfirmed)
    .catch((error) => ({ ok: false as const, code: undefined, error: String(error) }));
  /** What the bin does not take: gone for good after the yes. The rest of the same delete is in the bin. */
  let lost: string[] = [];
  let result = await remove(false);
  if (!result.ok && result.code === 'ask') {
    if (await askTrash(result.reason, result.paths) !== 'go') { refocusTree(); return; }
    if (result.reason === 'noBin') lost = result.paths;
    result = await remove(true);
  }
  if (!result.ok) { if (result.code !== 'ask') toast(errorText(result.error), 'error'); return; }
  const isGone = (path: string) => result.trashed.some((gone) => isSameOrDescendant(gone, path));
  // The keyboard goes on from the row after them, unless the user is elsewhere by now: the next Delete asks nothing, so it must
  // never stand on a file that nobody chose.
  const { paths: chosen, anchor } = get().selection[projectId] ?? { paths: [], anchor: null };
  const kept = chosen.filter((path) => !isGone(path));
  const next = chosen.length && !kept.length ? shownTree?.rowAfter(result.trashed) ?? null : null;
  const selection = kept.length || next === null ? { paths: kept, anchor: anchor !== null && isGone(anchor) ? kept[0] ?? null : anchor } : { paths: [next], anchor: next };
  const inBin = result.trashed.filter((path) => !lost.includes(path));
  const forGood = result.trashed.filter((path) => lost.includes(path));
  if (result.trashed.length) forgetDeletedFiles(projectId, result.trashed);
  set((s) => ({
    selection: { ...s.selection, [projectId]: selection },
    undo: [...s.undo, ...[forGood, inBin].filter((gone) => gone.length).map((gone) => ({ projectId, gone, isInBin: gone === inBin }))].slice(-30),
    clipboard: s.clipboard && s.clipboard.projectId === projectId ? { ...s.clipboard, paths: s.clipboard.paths.filter((p) => !isGone(p)) } : s.clipboard,
    expanded: { ...s.expanded, [projectId]: (s.expanded[projectId] ?? []).filter((p) => !isGone(p)) },
  }));
  bumpRefresh();
  if (result.failed.length) toast(tr('Nie udało się: {name} ({error})', { name: baseName(result.failed[0].path), error: errorText(result.failed[0].error) }), 'error');
  else toast([...(forGood.length ? [tr('Usunięto na stałe: {names}', { names: names(forGood) })] : []), ...(inBin.length ? [tr('W koszu: {names}', { names: names(inBin) })] : [])].join('\n'));
  refocusTree();
}

// ---------- clipboard ----------

/** Cut/copy remember the items; their full paths also go to the text clipboard (and tell us when it was replaced). */
export function copyToClipboard(projectId: string, paths: string[], mode: 'copy' | 'cut'): void {
  const project = getS().projects.find((p) => p.id === projectId);
  const top = topLevelPaths(paths);
  if (!project || !top.length) return;
  const text = top.map((p) => fullProjectPath(project.path, p, platform())).join('\n');
  window.mc.clipboardWrite(text);
  set({ clipboard: { projectId, paths: top, mode, text } });
}

export async function pasteInto(projectId: string, directory: string): Promise<void> {
  const clip = get().clipboard;
  if (!clip?.paths.length) return;
  // When something else was copied to the text clipboard since, there is nothing of ours to paste: the tree forgets it, so that no
  // row goes on looking cut and "Wklej" is off.
  if (await window.mc.clipboardRead().catch(() => clip.text) !== clip.text) {
    if (get().clipboard === clip) set({ clipboard: null });
    toast(tr('W schowku jest już coś innego. Skopiuj albo wytnij pliki jeszcze raz.'));
    return;
  }
  if (clip.projectId !== projectId) { toast(tr('Te pliki wkleisz tylko w ich projekcie.')); return; }
  const done = await transferEntries({ projectId, kind: clip.mode === 'cut' ? 'move' : 'copy', paths: clip.paths, destination: directory });
  if (clip.mode === 'cut' && done.length) set({ clipboard: null });
}

export async function duplicateEntries(projectId: string, paths: string[]): Promise<void> {
  const top = topLevelPaths(paths);
  const byParent = new Map<string, string[]>();
  for (const path of top) byParent.set(parentPath(path), [...(byParent.get(parentPath(path)) ?? []), path]);
  for (const [parent, group] of byParent) await transferEntries({ projectId, kind: 'copy', paths: group, destination: parent });
}

/** Undo of the last rename or move of this session (Ctrl+Z in the tree). After a delete it says where the files are: only the system takes them out of the bin. */
export async function undoLast(projectId: string): Promise<void> {
  const stack = get().undo;
  let index = -1;
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].projectId === projectId) { index = i; break; }
  if (index < 0) return;
  const entry = stack[index];
  set({ undo: stack.filter((_, i) => i !== index) });
  if ('gone' in entry) {
    toast(entry.isInBin ? tr('Te pliki są w koszu systemowym, przywrócisz je stamtąd: {names}', { names: names(entry.gone) }) : tr('Tego nie da się cofnąć, usunięto na stałe: {names}', { names: names(entry.gone) }));
    return;
  }
  const restored: FileMoveRecord[] = [];
  for (const move of [...entry.moves].reverse()) {
    const original = parentPath(move.from);
    if (parentPath(move.to) === original) {
      const to = await window.mc.renameProjectEntry(projectId, move.to, baseName(move.from));
      if (!to.ok) { toast(errorText(to.error), 'error'); break; }
      restored.push({ from: move.to, to: move.from });
      continue;
    }
    const result = await window.mc.transferProjectEntries(projectId, { kind: 'move', paths: [move.to], destination: original, conflict: 'ask' });
    if (!result.ok || result.failed.length) { toast(errorText(result.ok ? result.failed[0].error : result.error), 'error'); break; }
    for (const done of result.done) {
      restored.push(done);
      if (baseName(done.to) !== baseName(move.from)) {
        const renamed = await window.mc.renameProjectEntry(projectId, done.to, baseName(move.from));
        if (renamed.ok) restored[restored.length - 1] = { from: done.from, to: renamed.to };
      }
    }
  }
  if (!restored.length) return;
  applyMoves(projectId, restored, false);
  bumpRefresh();
  selectPaths(projectId, restored.map((m) => m.to));
  toast(tr('Cofnięto: {names}', { names: names(restored.map((m) => m.to)) }));
}

const kinds = new Map<string, 'directory' | 'file' | 'symlink'>();
/** The tree remembers what each listed path is, so keyboard commands can pick a target folder. */
export function rememberKinds(projectId: string, entries: Array<{ path: string; kind: 'directory' | 'file' | 'symlink' }>): void {
  for (const entry of entries) kinds.set(projectId + ':' + entry.path, entry.kind);
}
export const kindOf = (projectId: string, path: string) => kinds.get(projectId + ':' + path);

/** Folder that receives a paste or a new item: the selected folder, the parent of a selected file, or the root. */
export function targetDirectory(projectId: string): string {
  const first = selectedPaths(projectId)[0];
  if (!first) return '';
  return kindOf(projectId, first) === 'directory' ? first : parentPath(first);
}
