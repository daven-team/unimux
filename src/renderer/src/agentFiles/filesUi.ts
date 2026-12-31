/** What the page Files shows now, and reading it. The list is read while the page is open, and again when something changed. */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { AgentFile, FileFrom, FileQuery, FolderList } from '../../../shared/agentFiles';
import { isMessageKey, type MessageKey } from '../../../shared/i18n';
import { openRailView } from '../shell/railView';
import { placeQuery, type FilesPlace } from './fileRows';

/** After a change, before the list is read again: several files often come at once. */
const CHANGED_MS = 250;
/** While somebody types. */
const TYPED_MS = 120;
const LAYOUT_KEY = 'unimux.agentFiles.layout';

export type FilesLayout = 'list' | 'grid';

interface FilesUi {
  place: FilesPlace;
  from: Exclude<FileFrom, 'tool'> | null;
  text: string;
  /** Also code, and what agents only looked at. */
  all: boolean;
  byName: boolean;
  layout: FilesLayout;
  /** `null`: nothing was read yet. */
  files: readonly AgentFile[] | null;
  cursor: string | null;
  total: number;
  hidden: number;
  /** When `files` were read: what "today" is in their headings. */
  readAt: number;
  folders: FolderList | null;
  failure: string | null;
  /** The file in the preview. */
  shownId: string | null;
}

const savedLayout = (): FilesLayout => {
  try { return localStorage.getItem(LAYOUT_KEY) === 'grid' ? 'grid' : 'list'; } catch { return 'list'; }
};

const FRESH = { files: null, cursor: null, total: 0, hidden: 0, readAt: 0, folders: null, failure: null, shownId: null } as const;

export const useFilesUi = create<FilesUi>(() => ({ place: { kind: 'all' }, from: null, text: '', all: false, byName: false, layout: savedLayout(), ...FRESH }));

const queryOf = ({ place, from, text, all, byName }: FilesUi): FileQuery => ({
  ...placeQuery(place, Date.now()),
  ...(from && { from: [from] }),
  ...(text.trim() && { text: text.trim() }),
  ...(all && { all }),
  ...(byName && { byName }),
});

/** The newest question; the answer to an older one says nothing any more. */
let asked = 0;
let isReadingMore = false;

/** Reads the list from its start, `count` files at least, so that a change does not take away what the user scrolled to. */
async function read(count: number): Promise<void> {
  const mine = ++asked;
  isReadingMore = false;
  const state = useFilesUi.getState();
  const query = queryOf(state);
  try {
    const folders = window.mc.agentFiles.folders(state.all);
    let page = await window.mc.agentFiles.list(query);
    const files = [...page.files];
    while (mine === asked && page.cursor !== null && files.length < count) {
      page = await window.mc.agentFiles.list({ ...query, cursor: page.cursor });
      files.push(...page.files);
    }
    const list = await folders;
    if (mine !== asked) return;
    useFilesUi.setState({ files, cursor: page.cursor, total: page.total, hidden: page.hidden, readAt: Date.now(), folders: list, failure: null });
    // A folder somebody deleted shows nothing at all.
    const { place } = useFilesUi.getState();
    if (place.kind === 'folder' && !list.folders.some(({ id }) => id === place.id)) showPlace({ kind: 'all' });
  } catch (e) {
    if (mine === asked) useFilesUi.setState({ failure: e instanceof Error ? e.message : String(e) });
  }
}

export const readFiles = (): Promise<void> => read(useFilesUi.getState().files?.length ?? 0);

const NOT_SAVED: MessageKey = 'Nie udało się tego zapisać. Spróbuj jeszcze raz.';

/** Runs a change of the list and reads it again. Why it was refused, or `null`. */
export async function change(call: () => Promise<{ ok: boolean; error?: string }>): Promise<MessageKey | null> {
  let problem: MessageKey | null = null;
  try {
    const { ok, error } = await call();
    if (!ok) problem = error !== undefined && isMessageKey(error) ? error : NOT_SAVED;
  } catch { problem = NOT_SAVED; }
  await readFiles();
  return problem;
}

/** The next page, as the end of the list comes near. */
export async function readMore(): Promise<void> {
  const { cursor } = useFilesUi.getState();
  if (cursor === null || isReadingMore) return;
  isReadingMore = true;
  const mine = asked;
  try {
    const page = await window.mc.agentFiles.list({ ...queryOf(useFilesUi.getState()), cursor });
    if (mine !== asked) return;
    useFilesUi.setState(({ files }) => {
      const known = new Set(files?.map(({ id }) => id));
      return { files: [...files ?? [], ...page.files.filter(({ id }) => !known.has(id))], cursor: page.cursor };
    });
  } catch {
    // The next scroll asks again.
  } finally {
    if (mine === asked) isReadingMore = false;
  }
}

let typing: ReturnType<typeof setTimeout> | undefined;

/** Changes what is asked for; the files on screen stay until the new ones are there. */
export function ask(change: Partial<Pick<FilesUi, 'place' | 'from' | 'text' | 'all' | 'byName'>>): void {
  useFilesUi.setState(change);
  clearTimeout(typing);
  if (change.text === undefined || change.text === '') void read(0);
  else typing = setTimeout(() => void read(0), TYPED_MS);
}

export const showPlace = (place: FilesPlace): void => ask({ place });

export function setLayout(layout: FilesLayout): void {
  useFilesUi.setState({ layout });
  try { localStorage.setItem(LAYOUT_KEY, layout); } catch { /* it stays for this run */ }
}

/** Opens the page with the files of one agent, or with all of them. */
export function openAgentFiles(agentRef?: string): void {
  useFilesUi.setState({ ...FRESH, place: agentRef === undefined ? { kind: 'all' } : { kind: 'agent', id: agentRef }, from: null, text: '' });
  // On the page already: nothing mounts that would read.
  if (isOpen) void read(0);
  openRailView('agentFiles');
}

let isOpen = false;

/** Keeps the list right while the page is on screen. */
export function useFilesReader(): void {
  useEffect(() => {
    isOpen = true;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    void readFiles();
    const off = window.mc.on('agentFiles:changed', () => {
      clearTimeout(waiting);
      waiting = setTimeout(() => void readFiles(), CHANGED_MS);
    });
    return () => {
      isOpen = false;
      off();
      clearTimeout(waiting);
      clearTimeout(typing);
      // An answer that is still to come is for nobody.
      asked++;
      useFilesUi.setState({ shownId: null });
    };
  }, []);
}
