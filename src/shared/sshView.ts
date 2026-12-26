// Pure helpers of the SSH panel (the list of hosts and keys on the left) and of the menus with hosts. No DOM imports: tested in Node.
import { filterHosts, groupHosts, isLivePhase, toggleSelection, type SshHost, type SshSessionState } from './ssh';

/** The two lists of the SSH panel. */
export type SshSection = 'hosts' | 'keys';

export type HostTileState = 'waiting' | 'connected' | 'connecting' | 'error' | 'idle';

/** The mark of a host: a question of one of its cells (in any project and grid), else the best state among them. */
export function hostTileState(hostId: string, cells: ReadonlyArray<{ id: string; ssh?: { hostId: string } }>, sessions: Readonly<Record<string, SshSessionState | undefined>>, prompts: Readonly<Record<string, unknown>> = {}): HostTileState {
  if (cells.some((cell) => cell.ssh?.hostId === hostId && prompts[cell.id])) return 'waiting';
  let state: HostTileState = 'idle';
  for (const cell of cells) {
    if (cell.ssh?.hostId !== hostId) continue;
    const phase = sessions[cell.id]?.phase;
    if (phase === 'connected') return 'connected';
    if (isLivePhase(phase)) state = 'connecting';
    else if (phase === 'error' && state === 'idle') state = 'error';
  }
  return state;
}

export const MENU_HOSTS = 12;

/** Hosts offered in the "Dodaj" and cell menus (R14): the order of the panel (groups, then hosts by label), at most `max`. */
export function menuHosts(hosts: readonly SshHost[], max = MENU_HOSTS): { shown: SshHost[]; more: boolean } {
  const ordered = groupHosts(hosts).flatMap((g) => g.hosts);
  return { shown: ordered.slice(0, max), more: ordered.length > max };
}

// ── the list of hosts ────────────────────────────────────────────────────────

export type HostRow =
  /** `name` null: the hosts without a group, last. */
  | { type: 'group'; key: string; name: string | null; hosts: SshHost[]; isOpen: boolean }
  | { type: 'host'; key: string; host: SshHost };

/**
 * The rows of the list: groups by name with their hosts under them. Without any group it is one plain list. A search shows what
 * it finds in folded groups too, best match first.
 */
export function hostRows(hosts: readonly SshHost[], query: string, folded: readonly string[]): HostRow[] {
  const isSearching = query.trim() !== '';
  const hasGroups = hosts.some((h) => !!h.group);
  return groupHosts(isSearching ? filterHosts(hosts, query) : hosts, !isSearching).flatMap((group): HostRow[] => {
    const isOpen = !hasGroups || isSearching || !folded.includes(group.name ?? '');
    return [
      ...(hasGroups ? [{ type: 'group' as const, key: `group:${group.name ?? ''}`, name: group.name, hosts: group.hosts, isOpen }] : []),
      ...(isOpen ? group.hosts.map((host) => ({ type: 'host' as const, key: `host:${host.id}`, host })) : []),
    ];
  });
}

/** Only the selected hosts that are on the screen: "Otwórz siatkę" never opens one that a search or a folded group hides. */
export function visibleSelection(selected: readonly string[], shown: ReadonlyArray<Pick<SshHost, 'id'>>): string[] {
  const ids = new Set(shown.map((h) => h.id));
  return selected.filter((id) => ids.has(id));
}

/**
 * Ctrl/Cmd+click on a host takes it into the selection or out of it. A plain click only picks one, and the picked one is where a
 * selection starts, so "click A, Ctrl+click B" selects both; one that is not shown never joins.
 */
export function ctrlPick(selected: readonly string[], picked: string | null, clicked: string, shown: readonly string[]): { selected: string[]; picked: string | null } {
  const start = !selected.length && picked && picked !== clicked && shown.includes(picked) ? [picked] : selected;
  const next = toggleSelection(start, clicked);
  return { selected: next, picked: next.includes(clicked) ? clicked : null };
}
