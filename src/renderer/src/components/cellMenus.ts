/** The menu of a cell: eight rows, the rest behind "Zmień agenta" and "Więcej". A shell and an SSH cell have a middle part of their own. */
import { isCliId } from '../../../shared/cliStatus';
import { cellShell, shownProfileName } from '../../../shared/profiles';
import { userAtEndpoint } from '../../../shared/ssh';
import { cellDrawColor, findCell, getProfile, PROJECT_COLORS, updateCell } from '../../../shared/state';
import type { Cell, PathMode } from '../../../shared/types';
import { changeCellProfile, editCellNote, isSpotlit, removeCell, renameCell, restartCell, setCellColor, toggleMaximize, toggleSpotlight } from '../actions';
import { agentChoices, cellAgents, type CellAgent } from '../catalog/agentCells';
import { profileOptionLabel } from '../cliUi';
import { exportCellConversation } from '../convExport';
import { copyLastOutput } from '../terminals/terminalActions';
import { featureOn } from '../features';
import { tr } from '../i18n';
import { openQueue } from '../promptQueue';
import { openSftp } from '../sftp';
import { shortcutText } from '../shortcuts';
import { disconnectCell, reconnectCell } from '../ssh';
import { openSshDetail } from '../sshDetails';
import { useSshStore } from '../sshStore';
import { getS, getUi, toast, update } from '../store';
import { terminals } from '../terminals/TerminalManager';
import type { MenuItem } from '../ui/types';
import { agentGroup, groupMenu } from '../usage/groupMenu';
import { detachedId } from '../windowRole';

const LINE: MenuItem = { separator: true };

/** The shells a cell can run, or every CLI, the current one checked. */
function profileItems(cell: Cell, isShell: boolean): MenuItem[] {
  const s = getS();
  const { cliStatus } = getUi();
  return s.profiles.filter((p) => (p.cli === 'shell') === isShell).map((p) => {
    const isCurrent = p.id === cell.profileId;
    return {
      id: `profile-${p.id}`,
      // A shell is named after the one it really runs, as in the header.
      label: isCurrent && p.cli === 'shell' ? shownProfileName(p, cellShell(cell, s.settings.shell), tr) : profileOptionLabel(p, cliStatus, tr),
      checked: isCurrent && !cell.agentRef,
      onSelect: () => changeCellProfile(cell.id, p.id),
    };
  });
}

function changeAgentItems(cell: Cell, projectId: string, agents: readonly CellAgent[]): MenuItem[] {
  const own = agentChoices(cell, projectId, agents);
  const clis = profileItems(cell, false);
  const shells = profileItems(cell, true);
  return [
    { header: tr('Nowa rozmowa z') },
    ...own.start, ...(own.start.length > 0 ? [LINE] : []), ...clis,
    ...(own.drop ? [LINE, own.drop] : []),
    ...(shells.length > 0 ? [LINE, { header: tr('Terminal') }, ...shells] : []),
  ];
}

/** The project's agents as the user has them now; read only where Agent mode, which makes them, is on. */
async function agentsFor(cell: Cell): Promise<{ projectId: string; agents: readonly CellAgent[] } | null> {
  const projectId = findCell(getS(), cell.id)?.project.id;
  if (projectId === undefined) return null;
  return { projectId, agents: featureOn('agentMode') || cell.agentRef ? await cellAgents(projectId) : [] };
}

/** What another agent could take the cell over: "Zmień agenta" of its menu, a click on its avatar and "Inny agent" of its card. */
export async function changeAgentMenu(cell: Cell): Promise<MenuItem[]> {
  const found = await agentsFor(cell);
  return found ? changeAgentItems(cell, found.projectId, found.agents) : [];
}

/** What a shell cell inserts for dropped files: detected from the agent running in it, or forced by the user. */
function pathModeItems(cell: Cell): MenuItem[] {
  const row = (id: string, label: string, mode: PathMode | undefined): MenuItem => ({
    id, label, checked: cell.pathMode === mode, onSelect: () => update((s) => updateCell(s, cell.id, { pathMode: mode })),
  });
  return [
    row('paths-auto', tr('Automatycznie (wykryj Claude lub Codex)'), undefined),
    row('paths-claude', tr('Claude: @ścieżka'), 'claude'),
    row('paths-codex', tr('Codex: zwykła ścieżka'), 'codex'),
    row('paths-shell', tr('Powłoka: ścieżka w cudzysłowie'), 'shell'),
  ];
}

/** An SSH cell's own part: also the menu of its avatar. SFTP is a tab of the main window. */
export function sshCellItems(cell: Cell): MenuItem[] {
  const host = getS().sshHosts.find((h) => h.id === cell.ssh?.hostId);
  const phase = useSshStore.getState().sessions[cell.id]?.phase;
  const isLive = phase === 'connecting' || phase === 'verifying' || phase === 'authenticating' || phase === 'connected';
  return [
    { id: 'ssh-reconnect', label: isLive ? tr('Połącz ponownie') : tr('Połącz'), disabled: !host, onSelect: () => void reconnectCell(cell.id) },
    ...(isLive ? [{ id: 'ssh-disconnect', label: tr('Rozłącz'), onSelect: () => disconnectCell(cell.id) }] : []),
    // The folder the shell last reported (OSC 7 / 9;9), else the login folder.
    ...(host && phase === 'connected' && detachedId === null ? [{ id: 'ssh-sftp', label: tr('Otwórz SFTP tutaj'), onSelect: () => openSftp({ hostId: host.id, path: terminals.remoteCwd(cell.id) }) }] : []),
    ...(host ? [
      { id: 'ssh-edit-host', label: tr('Edytuj host'), onSelect: () => void openSshDetail({ kind: 'sshHost', id: host.id }) },
      { id: 'ssh-copy-address', label: tr('Kopiuj adres'), onSelect: () => window.mc.clipboardWrite(userAtEndpoint(host)) },
    ] : []),
  ];
}

/** `session`: its conversation goes on after "Uruchom ponownie"; without one there is only a new start. */
function runItems(cell: Cell, isAgent: boolean): MenuItem[] {
  const restart: MenuItem = { id: 'restart', label: tr('Uruchom ponownie'), onSelect: () => restartCell(cell.id, cell.session ? 'resume' : 'new') };
  return isAgent && cell.session ? [{ id: 'restart-new', label: tr('Nowa rozmowa'), onSelect: () => restartCell(cell.id, 'new') }, restart] : [restart];
}

function moreItems(cell: Cell, isAgent: boolean, isMaximized: boolean, onReset: () => void): MenuItem[] {
  const host = cell.ssh && getS().sshHosts.find((h) => h.id === cell.ssh?.hostId);
  const isShell = !cell.ssh && !isAgent;
  return [
    { id: 'note', label: tr('Opis…'), onSelect: () => void editCellNote(cell.id) },
    ...(!isMaximized && (findCell(getS(), cell.id)?.tab.cells.length ?? 0) > 1 ? [{ id: 'spotlight', label: isSpotlit(cell.id) ? tr('Przywróć układ siatki') : tr('Duża, reszta obok'), shortcut: shortcutText('cell.spotlight') || undefined, onSelect: () => toggleSpotlight(cell.id) }] : []),
    { header: tr('Kolor') },
    { colors: PROJECT_COLORS, onPick: (color) => setCellColor(cell.id, color) },
    // Only a colour the cell shows: one behind the colour of its host has nothing to remove.
    ...(cell.color && cellDrawColor(cell, host || undefined) === cell.color ? [{ id: 'color-clear', label: tr('Usuń kolor'), onSelect: () => setCellColor(cell.id, undefined) }] : []),
    LINE,
    ...(cell.name ? [{ id: 'rename-auto', label: tr('Przywróć nazwę automatyczną'), onSelect: () => renameCell(cell.id, '') }] : []),
    { id: 'mute', label: cell.muted ? tr('Włącz alerty') : tr('Wycisz alerty'), onSelect: () => update((s) => updateCell(s, cell.id, { muted: cell.muted ? undefined : true })) },
    ...(isAgent ? [
      // Nothing to export before the first turn.
      { id: 'export', label: tr('Eksportuj rozmowę…'), disabled: !cell.session, onSelect: () => exportCellConversation(cell.id) },
    ] : []),
    ...(isAgent || isShell ? [{ id: 'copy-last', label: isAgent ? tr('Kopiuj ostatnią odpowiedź') : tr('Kopiuj wynik ostatniego polecenia'), shortcut: shortcutText('terminal.copyLast') || undefined, onSelect: () => void copyLastOutput(cell.id) }] : []),
    { id: 'reset-terminal', label: tr('Zresetuj terminal'), onSelect: () => { terminals.resetInput(cell.id); onReset(); toast(tr('Terminal zresetowany - historia została zachowana.')); } },
    ...(isAgent ? groupMenu(getS().settings, getProfile(getS(), cell.profileId).cli, cell.accountGroup, 'cell-account-group', (accountGroup) => {
      update((s) => updateCell(s, cell.id, { accountGroup }));
      if (terminals.has(cell.id)) toast(tr('Ta komórka użyje grupy przy następnym uruchomieniu.'));
    }, agentGroup(getS().settings, getProfile(getS(), cell.profileId).cli, cell.agentRef)) : []),
    ...(isShell ? [{ id: 'paths', label: tr('Wstawianie ścieżek'), submenu: pathModeItems(cell) }] : []),
  ];
}

export interface CellMenuActions {
  onRename(): void;
  /** After "Zresetuj terminal". */
  onReset(): void;
  /** The header has no room for the buttons of the size: the menu has the row. */
  isNarrow: boolean;
  isMaximized: boolean;
}

/** Every action of the cell: the menu of its header and its "...". */
export async function cellMenu(cell: Cell, { onRename, onReset, isNarrow, isMaximized }: CellMenuActions): Promise<MenuItem[]> {
  const { cli } = getProfile(getS(), cell.profileId);
  const isAgent = !cell.ssh && cli !== 'shell';
  const change = cell.ssh ? [] : await changeAgentMenu(cell);
  return [
    { id: 'rename', label: tr('Zmień nazwę'), onSelect: onRename },
    // The same conversation in Agent mode, which only the main window has. Loaded on use: it belongs to the chat.
    ...(isAgent && isCliId(cli) && cell.session?.cli === cli && detachedId === null && featureOn('agentMode') ? [{
      id: 'open-as-chat', label: tr('Otwórz jako czat'), testId: `cell-open-as-chat-${cell.id}`,
      onSelect: () => { void import('../agent/handover').then((m) => m.openCellAsChat(cell.id)); },
    }] : []),
    ...(isAgent ? [{ id: 'queue', label: tr('Kolejka promptów…'), shortcut: shortcutText('cell.queue') || undefined, onSelect: () => openQueue(cell.id) }] : []),
    ...(cell.ssh ? sshCellItems(cell) : runItems(cell, isAgent)),
    ...(change.length > 0 ? [{ id: 'agent', label: tr(isAgent ? 'Zmień agenta' : 'Uruchom agenta'), testId: 'cell-agent', submenu: change }] : []),
    { id: 'more', label: tr('Więcej'), testId: 'cell-more', submenu: moreItems(cell, isAgent, isMaximized, onReset) },
    ...(isNarrow ? [{ id: 'maximize', label: isMaximized ? tr('Przywróć siatkę') : tr('Maksymalizuj'), shortcut: shortcutText('cell.maximize') || undefined, onSelect: () => toggleMaximize(cell.id) }] : []),
    LINE,
    { id: 'close', label: tr('Zamknij komórkę'), danger: true, onSelect: () => void removeCell(cell.id) },
  ];
}
