// What the Git panel knew last about each folder, for its next opening: it draws that at once and reads it anew behind it.
// Memory only, and only of repositories that git may read freely: one that is not trusted leaves nothing here.
import type { GitLogPage, GitStatus, GitTrustInfo } from '../../../shared/git';

interface Known { trust?: GitTrustInfo; status?: GitStatus; /** The first page of the history, unfiltered. */ log?: GitLogPage }

/** The folders looked at last; the oldest goes first. */
const LIMIT = 16;
const folders = new Map<string, Known>();
/** Which worktree of the project a folder in view is; undefined in it: the project folder itself. */
const places = new Map<string, { worktree?: string }>();

function keep<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > LIMIT) map.delete(map.keys().next().value!);
}

export const recallRepo = (folder: string): Known | undefined => folders.get(folder);
export const rememberRepo = (folder: string, known: Known): void => keep(folders, folder, { ...folders.get(folder), ...known });
export const forgetRepo = (folder: string): void => { folders.delete(folder); };

export const recallPlace = (inView: string): { worktree?: string } | undefined => places.get(inView);
export const rememberPlace = (inView: string, place: { worktree?: string }): void => keep(places, inView, place);

export function forgetAllRepos(): void {
  folders.clear();
  places.clear();
}
