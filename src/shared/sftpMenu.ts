// The menus of an SFTP pane: a right click on entries offers what can be done with them, a right click on the empty list what
// can be done in the folder, and the "..." of the head the folder, the view and the host (change host, disconnect: never in a
// right-click menu). Actions that cannot run are left out, not greyed out.
// Pure: the view turns the action ids into labels and handlers. No DOM or Electron imports: tested in Node.
import { isFileLike } from './editorSource';
import { isFolderLike, type PaneEntry } from './sftpView';

export type PaneAction =
  /** Selected entries: open (a folder goes there, a file opens in an editor tab), download or upload them... */
  | 'open' | 'transfer' | 'rename' | 'copyPath' | 'reveal' | 'cut'
  /** ...paste the cut entries into the one right-clicked folder, change permissions, delete them (last, red). */
  | 'pasteInto' | 'permissions' | 'delete'
  /** The shown folder: a new folder in it, the cut entries pasted into it, list it again, copy its path, show it in Explorer. */
  | 'newFolder' | 'paste' | 'refresh' | 'copyFolderPath' | 'revealFolder'
  /** The view ("..." only): the filter field, the home folder, the drives, the columns that are off by default. */
  | 'filter' | 'home' | 'drives' | 'columns'
  /** The remote host ("..." only). */
  | 'changeHost' | 'disconnect';
export type PaneMenuEntry = PaneAction | 'sep';

export interface PaneMenuInput {
  side: 'local' | 'remote';
  /** A right click on (selected) entries or on the empty list, or the "..." of the head. */
  place: 'entries' | 'empty' | 'toolbar';
  /** The entries the menu acts on (the selection; a right click selects the clicked entry first). */
  selection: ReadonlyArray<Pick<PaneEntry, 'kind' | 'target' | 'unsafeName'>>;
  /** The listing is live: always for the local pane, a connected session for the remote one. */
  live: boolean;
  /** Entries can be created, renamed, moved and deleted here: live, and (local) not the drive list (no path of its own). */
  writable: boolean;
  /** The pane shows a folder (null path before the first listing). */
  hasFolder: boolean;
  /** Upload (local) or download (remote) has a target folder on the other side. */
  canTransfer: boolean;
  /** Entries cut from this pane wait for a paste. */
  canPaste: boolean;
  /** Remote: a session exists (Disconnect). */
  hasSession: boolean;
  /** Local: a computer with drives (Windows). */
  hasDrives?: boolean;
}

/** Groups in order, empty groups and the separators around them dropped. */
const joinGroups = (groups: ReadonlyArray<ReadonlyArray<PaneAction | false>>): PaneMenuEntry[] => {
  const out: PaneMenuEntry[] = [];
  for (const group of groups) {
    const items = group.filter((a): a is PaneAction => a !== false);
    if (!items.length) continue;
    if (out.length) out.push('sep');
    out.push(...items);
  }
  return out;
};

/** The actions of the selected entries, in order: open, transfer, rename, path, cut, paste, permissions, delete. */
function entryGroups(m: PaneMenuInput): Array<Array<PaneAction | false>> {
  const sel = m.selection;
  const one = sel.length === 1 ? sel[0] : null;
  const remote = m.side === 'remote';
  const safe = !sel.some((e) => e.unsafeName);
  const openable = !!one && !one.unsafeName && (isFolderLike(one) || isFileLike(one));
  // A right click on one folder pastes into it (like Explorer).
  const into = !!one && !one.unsafeName && isFolderLike(one);
  return [
    [m.live && openable && 'open', m.canTransfer && 'transfer'],
    [m.writable && !!one && 'rename', 'copyPath', !remote && m.writable && 'reveal'],
    [m.writable && 'cut', m.writable && m.canPaste && (into ? 'pasteInto' : 'paste')],
    [remote && m.writable && safe && 'permissions', m.writable && 'delete'],
  ];
}

/**
 * What a menu of the pane lists. A right click on entries never shows folder or host actions, a right click on the empty
 * list never shows entry or host actions; the "..." lists the folder, the view and the host (the host also when the pane has
 * no folder: a session whose start folder could not be listed can still be left).
 */
export function paneMenu(m: PaneMenuInput): PaneMenuEntry[] {
  if (m.place === 'entries' && m.selection.length > 0) return joinGroups(entryGroups(m));
  const create = [m.writable && 'newFolder', m.writable && m.canPaste && 'paste'] as const;
  // Copy path and Show in Explorer need a folder with a path of its own: not the drive list (never writable).
  const reveal = m.side === 'local' && m.writable && 'revealFolder';
  if (m.place !== 'toolbar') return m.hasFolder ? joinGroups([[...create], [m.live && 'refresh', reveal]]) : [];
  return joinGroups([
    m.hasFolder ? [...create] : [],
    m.hasFolder ? [m.live && 'refresh', 'filter', m.writable && 'copyFolderPath', reveal] : [],
    [m.live && 'home', m.side === 'local' && !!m.hasDrives && 'drives'],
    m.hasFolder ? ['columns'] : [],
    m.side === 'remote' ? ['changeHost', m.hasSession && 'disconnect'] : [],
  ]);
}
