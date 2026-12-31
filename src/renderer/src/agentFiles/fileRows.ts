/** What the page Files draws, and where: headings of time and rows of files, each with its place from the top. No DOM here. */
import type { AgentFile, FileFolder, FileQuery } from '../../../shared/agentFiles';

const DAY = 86_400_000;
/** How long "Ostatnie" reaches back. */
export const RECENT_DAYS = 30;

/** What the left side of the page has chosen. */
export type FilesPlace = { kind: 'all' | 'recent' | 'loose' } | { kind: 'folder' | 'agent'; id: string };

/** The same as one word, for a choice in a list. */
export const placeKey = (place: FilesPlace): string => ('id' in place ? `${place.kind}:${place.id}` : place.kind);
export function placeOfKey(key: string): FilesPlace {
  const at = key.indexOf(':');
  if (at < 0) return { kind: key as 'all' };
  return { kind: key.slice(0, at) as 'folder', id: key.slice(at + 1) };
}

export function placeQuery(place: FilesPlace, now: number): Pick<FileQuery, 'agentRef' | 'folderId' | 'since'> {
  if (place.kind === 'agent') return { agentRef: place.id };
  if (place.kind === 'folder') return { folderId: place.id };
  if (place.kind === 'loose') return { folderId: 'none' };
  return place.kind === 'recent' ? { since: now - RECENT_DAYS * DAY } : {};
}

export type FileGroup = 'today' | 'yesterday' | 'week' | `${number}-${number}`;

const dayStart = (time: number, back = 0): number => {
  const day = new Date(time);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - back).getTime();
};

/** Today, yesterday, the six days before today, then month by month. By the calendar of the user, so also over a change of the clock. */
export function groupOf(at: number, now: number): FileGroup {
  if (at >= dayStart(now)) return 'today';
  if (at >= dayStart(now, 1)) return 'yesterday';
  if (at >= dayStart(now, 6)) return 'week';
  const day = new Date(at);
  return `${day.getFullYear()}-${day.getMonth()}`;
}

/** `index`: of its first file. */
export type FileRow = { kind: 'head'; group: FileGroup } | { kind: 'files'; index: number; files: readonly AgentFile[] };

/** The rows for `columns` files side by side; `now` is null for a list that is not sorted by time, which has no headings. */
export function fileRows(files: readonly AgentFile[], columns: number, now: number | null): FileRow[] {
  const rows: FileRow[] = [];
  let group: FileGroup | null = null;
  let from = 0;
  const flush = (to: number) => {
    for (let index = from; index < to; index += columns) rows.push({ kind: 'files', index, files: files.slice(index, Math.min(to, index + columns)) });
    from = to;
  };
  files.forEach((file, index) => {
    const next = now === null ? null : groupOf(file.at, now);
    if (next === group) return;
    flush(index);
    group = next;
    if (next) rows.push({ kind: 'head', group: next });
  });
  flush(files.length);
  return rows;
}

/** Which file the arrow keys lead to from `index`; `null` for a key that is none of theirs. Up and down keep to the column. */
export function nextFile(key: string, index: number, rows: readonly FileRow[], columns: number, count: number): number | null {
  if (count === 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowRight' && columns > 1) return Math.min(count - 1, index + 1);
  if (key === 'ArrowLeft' && columns > 1) return Math.max(0, index - 1);
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  const lines = rows.filter((row) => row.kind === 'files');
  const line = lines.findIndex((row) => index < row.index + row.files.length);
  const to = lines[line + (key === 'ArrowDown' ? 1 : -1)];
  return to ? to.index + Math.min(index - lines[line].index, to.files.length - 1) : index;
}

/** `path` is its name with those of the folders around it, for a choice that has no room for a tree. */
export interface FolderRow { folder: FileFolder; depth: number; path: string }

/** The folders as a tree, by name in each; one whose parent is not there stands at the top. */
export function folderRows(folders: readonly FileFolder[], language: string): FolderRow[] {
  const known = new Set(folders.map(({ id }) => id));
  const sorted = [...folders].sort((a, b) => a.name.localeCompare(b.name, language, { numeric: true }));
  const rows: FolderRow[] = [];
  const add = (parent: string | undefined, depth: number, path: string) => {
    for (const folder of sorted) {
      const above = folder.parentId !== undefined && known.has(folder.parentId) ? folder.parentId : undefined;
      if (above !== parent) continue;
      rows.push({ folder, depth, path: path + folder.name });
      add(folder.id, depth + 1, `${path}${folder.name} / `);
    }
  };
  add(undefined, 0, '');
  return rows;
}

/** Drawn as a picture. The type of a file of a project comes from its name; what its bytes are, the preview finds out. */
export const isPicture = ({ kind, from, mime }: Pick<AgentFile, 'kind' | 'from' | 'mime'>): boolean =>
  kind === 'image' || (from === 'project' && /^image\/(png|jpeg|gif|webp|bmp)$/.test(mime));

/** A page or a drawing in code: shown as its text only. */
export const isMarkup = (name: string): boolean => /\.(html?|xhtml|svg|mht|mhtml)$/i.test(name);

export const mediaIdOf = ({ id, threadId }: Pick<AgentFile, 'id' | 'threadId'>): string => id.slice(threadId.length + 1);
