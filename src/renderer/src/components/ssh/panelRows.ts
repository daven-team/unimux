// What the list of the SSH panel shows and marks. Apart from the panel, so a form that saved a new thing can point at its row.
import { create } from 'zustand';
import { parseFoldedGroups } from '../../../../shared/ssh';
import { getS } from '../../store';

interface SshPanelStore {
  /** The row the keys act on: "host:<id>", "identity:<id>", "key:<id>" or "group:<name>". */
  picked: string | null;
  /** The keys are in use: that row has the focus line. */
  isByKey: boolean;
  query: string;
  /** Several hosts taken with Ctrl, Shift or Space. */
  chosen: readonly string[];
  /** The names of the folded groups ('': the hosts without one). */
  folded: readonly string[];
}

/** Folded groups are a view preference of this computer (localStorage, like other foldings). */
const FOLD_KEY = 'mc-ssh-groups-v1';
const storedGroups = (): string[] => { try { return parseFoldedGroups(localStorage.getItem(FOLD_KEY)); } catch { return []; } };

export const useSshPanel = create<SshPanelStore>(() => ({ picked: null, isByKey: false, query: '', chosen: [], folded: storedGroups() }));

export function foldGroup(name: string, isFolded: boolean): void {
  const others = useSshPanel.getState().folded.filter((other) => other !== name);
  const folded = isFolded ? [...others, name] : others;
  useSshPanel.setState({ folded });
  try { localStorage.setItem(FOLD_KEY, JSON.stringify(folded)); } catch { /* the folding of this session stays */ }
}

const LIST = '[data-testid="ssh-tree"]';
/** How long the panel, which may still be loading, is waited for. */
const FOCUS_MS = 5000;

/** Picks a row; nothing hides it: no search, no folded group, and no other hosts taken before. */
export function pickInSshPanel(row: string): void {
  const host = getS().sshHosts.find((h) => row === `host:${h.id}`);
  if (host) foldGroup(host.group ?? '', false);
  useSshPanel.setState({ picked: row, query: '', chosen: [] });
}

/** Picks a row and gives the list the focus once it is drawn, unless the user went on to something else by then. */
export function revealInSshPanel(row: string): void {
  pickInSshPanel(row);
  const until = Date.now() + FOCUS_MS;
  const look = (): void => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest('.new-form')) return;
    const list = document.querySelector<HTMLElement>(LIST);
    if (list) {
      list.focus({ preventScroll: true });
      useSshPanel.setState({ isByKey: true });
      list.querySelector(`[data-key="${CSS.escape(row)}"]`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (Date.now() < until) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
