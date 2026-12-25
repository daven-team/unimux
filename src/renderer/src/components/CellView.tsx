import { changeAgentRole } from '../agentRoles';
import { StatusMark, statusKind, type StatusKind } from './StatusMark';
import { cellLabel } from '../../../shared/agentWork';
import { shortcutText, titleWithShortcut, useShortcutText } from '../shortcuts';
import { useI18n } from '../i18n';
import { detachedId } from '../windowRole';
import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { propsEqualWithStyle } from '../../../shared/renderEquality';
import { errorPhrase, failureLabel } from '../../../shared/alerts';
import { failedExit, statusText } from '../../../shared/statusDetail';
import { turnDuration, turnTook } from '../../../shared/turnTimer';
import { useTurns } from '../turnTimer';
import { TurnTime } from './TurnTime';
import { cellDrawColor, findCell, getProfile, PROJECT_COLORS, updateCell } from '../../../shared/state';
import { isCliId, missingCardCli } from '../../../shared/cliStatus';
import { cellShell, genericProfileName, shownProfileName } from '../../../shared/profiles';
import { sshHeaderName, sshPhaseLabel, userAtEndpoint } from '../../../shared/ssh';
import { sshCellTheme } from '../terminals/sshCellTheme';
import { useSshStore } from '../sshStore';
import { useSshConnectStore } from '../sshConnectStore';
import { disconnectCell, openSshView, reconnectCell, sshContext, sshHostMenuItems } from '../ssh';
import { SshCellCard } from './ssh/SshCellCard';
import { SshAutocomplete } from './ssh/SshAutocomplete';
import { openSftp } from '../sftp';
import { profileOptionLabel } from '../cliUi';
import { CliMissingCard } from './CliMissingCard';
import { CellStartCard, useStartScreen } from './CellStartCard';
import type { Cell } from '../../../shared/types';
import {
  changeCellProfile, ensureStarted, ensureTerminal, removeCell, renameCell, restartAgentWithTasks, restartCell, sendSnippet, setCellColor, toggleMaximize,
} from '../actions';
import { PATH_MIME, type DropTarget } from '../../../shared/pathDrop';
import type { PathMode } from '../../../shared/types';
import { addDroppedFilesToCell, addPathsToCell, cellDropFormat, cellRefusesPaths, readDroppedPaths } from '../pathDrop';
import { getS, getUi, setUi, toast, update, useStore } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { TerminalFind } from '../terminals/terminalFind';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { ProviderIcon } from './ProviderIcons';
import { providerVar } from '../theme/tokens';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Input';
import type { MenuItem, Tone } from '../ui/types';
import { agentCellItems, cellAgents } from '../catalog/agentCells';
import { featureOn } from '../features';
import { hostInitials } from './ssh/SshConnectCard';
import { CellFoot } from './CellFoot';
import { openQueue } from '../promptQueue';
import { exportCellConversation } from '../convExport';
import { CellCost } from '../usage/CellCost';
import { ContextMeter } from './ContextMeter';
import './terminalCell.css';

export const SNIPPET_MIME = 'application/x-mc-snippet';

/**
 * The status badge's tone for a status mark: done ok, an error danger; a question or a permission ("needs you") is neutral
 * here and takes --status-waiting through `data-status-tone` (terminalCell.css).
 */
const MARK_TONE: Record<StatusKind, Tone> = { working: 'neutral', pulse: 'neutral', done: 'ok', ask: 'neutral', error: 'danger', limit: 'neutral', exited: 'neutral', idle: 'neutral' };

/** Memoized: the grid re-renders a cell only when its cell object, slot, style values or drag props changed. */
export const CellView = memo(function CellView({ cell, index, style, maximized, dragSource, onHeadPointerDown }: {
  cell: Cell; index: number; style: CSSProperties; maximized: boolean;
  /** This cell is being dragged to another slot. */
  dragSource?: boolean;
  /** Present when the header may start a drag (more than one cell, not maximized). */
  onHeadPointerDown?: (e: React.PointerEvent<HTMLElement>, cell: Cell) => void;
}) {
  const { tr, errorText } = useI18n();
  useShortcutText(); // the shortcut in the tooltips follows the settings
  const bodyRef = useRef<HTMLDivElement>(null);
  const profiles = useStore((st) => st.s.profiles);
  const profile = useStore((st) => getProfile(st.s, cell.profileId));
  // The shell the terminal runs (recorded at its start), not the one Settings would start now.
  const shell = useStore((st) => cellShell(cell, st.s.settings.shell));
  const profileName = shownProfileName(profile, shell, tr);
  const status = useStore((st) => st.ui.statuses[cell.id] ?? 'idle');
  const failure = useStore((st) => st.ui.failures[cell.id]);
  // The short reason of the status ("czeka na zgodę: Bash", "praca: Edit", "kod wyjścia 1"), see shared/statusDetail.ts.
  const statusDetail = useStore((st) => st.ui.statusDetails[cell.id]);
  const statusLabel = statusText(status, failure !== undefined ? 'error' : undefined, statusDetail, failure);
  // The turn timer (agent cells only): the running time beside "pracuje", the length of the last turn in the status tooltip.
  const timed = profile.cli !== 'shell' && !cell.ssh;
  const took = useTurns((st) => (timed ? turnTook(st.marks[cell.id]) : undefined));
  const tookLine = took === undefined ? '' : `\n${tr('skończył po {time}', { time: tr(turnDuration(took).key, turnDuration(took).params) })}`;
  const focused = useStore((st) => st.ui.focusedCellId === cell.id);
  const mcpInfo = useStore((st) => st.ui.mcpInfo);
  const error = useStore((st) => st.ui.cellErrors[cell.id]);
  const notice = useStore((st) => st.ui.cellNotices[cell.id]);
  const epoch = useStore((st) => st.ui.epoch);
  const cliStatus = useStore((st) => st.ui.cliStatus);
  const held = useStore((st) => st.ui.heldCells[cell.id] === true);
  // An SSH cell stays SSH whatever its profile says (R5): no CLI card, no profile, role or path mode choices.
  const ssh = cell.ssh;
  const host = useStore((st) => (ssh ? st.s.sshHosts.find((h) => h.id === ssh.hostId) : undefined));
  const sshSession = useSshStore((st) => st.sessions[cell.id]);
  const sshPrompt = useSshStore((st) => st.prompts[cell.id]);
  // A cancelled attempt ends like a closed session; the header says what the card says ("Anulowano").
  const sshCancelled = useSshConnectStore((st) => !!ssh && st.attempts[cell.id]?.cancelled === true && sshSession?.phase !== 'connected');
  const phaseLabel = ssh ? (sshCancelled && !sshPrompt ? { key: 'Anulowano' as const } : sshPhaseLabel(sshSession, sshPrompt, sshContext(ssh.hostId))) : null;
  // SSH cells draw in their colour theme: the host's own, else the one of Settings > SSH (local terminals keep the app look).
  const sshThemeSetting = useStore((st) => (ssh ? st.s.settings.sshTheme : undefined));
  const sshTheme = ssh ? sshCellTheme(host?.theme, sshThemeSetting) : undefined;
  // 1.0.4: an SSH cell takes its host's colour (Hosty) unless the user gave the cell its own.
  const color = cellDrawColor(cell, host);
  // The card replaces the terminal only while the cell is held; a running terminal is never hidden by a late "missing".
  const lackingCli = ssh ? null : missingCardCli(profile, cliStatus, held);
  const sessionTitle = useStore((st) => (cell.session ? st.ui.sessionTitles[cell.session.id] : undefined));
  const [drop, setDrop] = useState(false);
  /** A file or folder from the Files tree is over the cell (blocked: the cell is not running and would refuse it). */
  const [pathDrop, setPathDrop] = useState<{ blocked: boolean; target: DropTarget } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [floodHint, setFloodHint] = useState(false);
  // 1.1.5: the start card of an agent cell (CellStartCard.tsx); never over an SSH session, a missing CLI or a failed spawn.
  const startScreen = useStartScreen(cell.id);
  const startCli = !ssh && !lackingCli && !error && isCliId(profile.cli) ? profile.cli : null;
  // Providers other than Claude and Codex report no turn end: the status tooltip says it is a guess.
  const approximateLine = !ssh && profile.cli !== 'shell' && !isCliId(profile.cli) ? `\n${tr('Stan przybliżony: ten dostawca nie zgłasza końca pracy.')}` : '';

  // The terminal stopped feeding a shell with the mouse reports it was echoing (see termReset.ts).
  useEffect(() => terminals.onMouseFlood((id) => { if (id === cell.id) setFloodHint(true); }), [cell.id]);

  // The theme the terminal gets when it is created later (a staged start below).
  const themeRef = useRef(sshTheme);
  themeRef.current = sshTheme;

  useEffect(() => {
    const el = bodyRef.current!;
    // Attach (and fit) before starting so the pty is spawned with the cell's real size.
    const show = () => {
      ensureTerminal(cell.id);
      terminals.setTheme(cell.id, themeRef.current?.colors, themeRef.current?.minimumContrastRatio);
      terminals.attach(cell.id, el);
      ensureStarted(cell.id, true);
    };
    // A terminal that exists (a grid shown again) is shown in this commit; a new one waits for its own task, the focused cell
    // first, so a grid of new terminals is not one long task (TerminalManager.stage).
    if (terminals.has(cell.id)) { show(); return () => terminals.detach(cell.id, el); }
    const cancel = terminals.stage(cell.id, show, getUi().focusedCellId === cell.id);
    return () => { cancel(); terminals.detach(cell.id, el); };
  }, [cell.id, epoch]);

  // After the attach above (or before it: the staged start applies the theme itself); a theme changed in the settings or on the host repaints at once.
  useEffect(() => { terminals.setTheme(cell.id, sshTheme?.colors, sshTheme?.minimumContrastRatio); }, [cell.id, epoch, sshTheme]);

  const markFocused = () => {
    setUi({ focusedCellId: cell.id });
  };

  // The card's title: the user's name, else the conversation title, else the profile (an SSH cell: else the host's name).
  const shownName = ssh
    ? sshHeaderName(cell.name) || host?.label || tr('Host usunięty')
    : cellLabel(cell, sessionTitle && cell.session ? { [cell.session.id]: sessionTitle } : {}, profileName);
  /**
   * The profile shows among the details only when the title is not already it and its name says more than the icon does
   * (1.0.9: "Claude" next to the Claude mark was noise; the icon's tooltip still names the profile).
   */
  const metaProfile = !ssh && shownName !== profileName && !genericProfileName(profile);
  // A non-zero exit code (the last command, the CLI, the process) is an error in the dot and the pill alike (1.0.7).
  const exitFailed = failedExit(statusDetail);
  // 1.1.2: one mark for the icon's corner and the header (StatusMark.tsx); an SSH cell's header has its own phase text.
  const markKind = statusKind(status, (status === 'waiting' && failure !== undefined) || exitFailed, statusDetail?.kind, failure);

  const sshItems = (): MenuItem[] => [
    { id: 'ssh-reconnect', label: tr('Połącz ponownie'), onSelect: () => void reconnectCell(cell.id) },
    { id: 'ssh-disconnect', label: tr('Rozłącz'), onSelect: () => disconnectCell(cell.id) },
    // 0.9.8: the SFTP view on this host, in the folder the shell last reported (OSC 7 / 9;9), else the login folder.
    ...(host && sshSession?.phase === 'connected' ? [{ id: 'ssh-sftp', label: tr('Otwórz SFTP tutaj'), onSelect: () => openSftp({ hostId: host.id, path: terminals.remoteCwd(cell.id) }) }] : []),
    ...(host ? [{ id: 'ssh-edit-host', label: tr('Edytuj host'), onSelect: () => openSshView({ kind: 'host', hostId: host.id }) }] : []),
    ...(host ? [{ id: 'ssh-copy-address', label: tr('Kopiuj adres'), onSelect: () => window.mc.clipboardWrite(userAtEndpoint(host)) }] : []),
  ];

  const profileItems = (): MenuItem[] => [
    { header: tr("Zmień profil (nowa rozmowa)") },
    // The current profile is marked and named as the header names it (the shell it really runs, 1.0.7).
    ...profiles.map((p) => ({ id: `profile-${p.id}`, label: p.id === profile.id && profile.cli === 'shell' ? profileName : profileOptionLabel(p, cliStatus, tr), shortcut: p.id === profile.id ? '✓' : undefined, onSelect: () => changeCellProfile(cell.id, p.id) })),
  ];

  const restartItems = (): MenuItem[] => ssh ? sshItems() : [
    ...(cell.session ? [{ id: 'restart-resume', label: tr("Uruchom ponownie i wznów rozmowę"), onSelect: () => restartCell(cell.id, 'resume') }] : []),
    { id: 'restart-new', label: profile.cli === 'shell' ? tr("Uruchom ponownie") : tr("Nowa rozmowa"), onSelect: () => restartCell(cell.id, 'new') },
  ];

  /** What a shell cell inserts for dropped files: detected from the agent running in it, or forced by the user. */
  const pathModeItems = (): MenuItem[] => {
    const choose = (mode: PathMode | undefined) => () => update((s) => updateCell(s, cell.id, { pathMode: mode }));
    const mark = (mode: PathMode | undefined) => (cell.pathMode === mode ? '✓' : undefined);
    return [
      { header: tr("Wstawianie ścieżek") },
      { id: 'paths-auto', label: tr("Automatycznie (wykryj Claude lub Codex)"), shortcut: mark(undefined), onSelect: choose(undefined) },
      { id: 'paths-claude', label: tr("Claude: @ścieżka"), shortcut: mark('claude'), onSelect: choose('claude') },
      { id: 'paths-codex', label: tr("Codex: zwykła ścieżka"), shortcut: mark('codex'), onSelect: choose('codex') },
      { id: 'paths-shell', label: tr("Powłoka: ścieżka w cudzysłowie"), shortcut: mark('shell'), onSelect: choose('shell') },
    ];
  };

  const dropLabel = (target: DropTarget) => tr(target === 'claude' ? 'Upuść: @ścieżka (Claude)' : target === 'codex' ? 'Upuść: ścieżka (Codex)' : 'Upuść: ścieżka w cudzysłowie (powłoka)');

  /** Every action of the cell: the header's context menu and its "more" button. */
  const menuItems = (agentItems: MenuItem[]): MenuItem[] => [
    { id: 'rename', label: tr("Zmień nazwę"), onSelect: startEditing },
    ...(cell.name ? [{ id: 'rename-auto', label: tr("Przywróć nazwę automatyczną"), onSelect: () => renameCell(cell.id, '') }] : []),
    { header: tr("Kolor") },
    { colors: PROJECT_COLORS, onPick: (c: string) => setCellColor(cell.id, c) },
    // Only a colour the cell shows: an automatic accent behind the host's colour has nothing to remove.
    ...(cell.color && color === cell.color ? [{ id: 'color-clear', label: tr("Usuń kolor"), onSelect: () => setCellColor(cell.id, undefined) }] : []),
    { separator: true },
    ...restartItems(),
    // 1.3.0: the same conversation in Agent mode, which only the main window has. Loaded on use: it belongs to the chat.
    ...(!ssh && isCliId(profile.cli) && cell.session?.cli === profile.cli && detachedId === null && featureOn('agentMode') ? [{
      id: 'open-as-chat', label: tr('Otwórz jako czat'), testId: `cell-open-as-chat-${cell.id}`,
      onSelect: () => { void import('../agent/handover').then((m) => m.openCellAsChat(cell.id)); },
    }] : []),
    ...(!ssh && profile.cli === 'shell' ? [{ separator: true as const }, ...pathModeItems()] : []),
    ...(!ssh && profile.cli !== 'shell' ? [
      { id: 'queue', label: tr('Kolejka promptów…'), shortcut: shortcutText('cell.queue') || undefined, onSelect: () => openQueue(cell.id) },
      // 1.1.1: the conversation as Markdown (a file, the clipboard or a note); nothing to export before the first turn.
      { id: 'export', label: tr('Eksportuj rozmowę do Markdown…'), disabled: !cell.session, onSelect: () => exportCellConversation(cell.id) },
      { id: 'mute', label: cell.muted ? tr("Włącz alerty tej komórki") : tr("Wycisz alerty tej komórki"), onSelect: () => update((s) => updateCell(s, cell.id, { muted: cell.muted ? undefined : true })) },
    ] : []),
    { id: 'maximize', label: maximized ? tr("Przywróć siatkę") : tr("Maksymalizuj"), onSelect: () => toggleMaximize(cell.id), shortcut: shortcutText('cell.maximize') || undefined },
    { id: 'reset-terminal', label: tr("Zresetuj terminal"), onSelect: () => { terminals.resetInput(cell.id); setFloodHint(false); toast(tr("Terminal zresetowany - historia została zachowana.")); } },
    ...(!ssh ? [{ separator: true as const }, ...profileItems(), ...agentItems] : []),
    ...(!ssh && profile.cli !== 'shell' ? [
      { separator: true as const },
      { id: 'role-none', label: tr('Bez roli'), onSelect: () => { void changeAgentRole(cell.id, null); } },
      { id: 'role-coordinator', label: tr('Koordynator'), onSelect: () => { void changeAgentRole(cell.id, 'coordinator'); } },
      { id: 'role-worker', label: tr('Wykonawca'), onSelect: () => { void changeAgentRole(cell.id, 'worker'); } },
    ] : []),
    { separator: true },
    ...sshHostMenuItems('Dodaj komórkę SSH'),
    { separator: true },
    { id: 'close', label: tr("Zamknij komórkę"), danger: true, onSelect: () => void removeCell(cell.id) },
  ];

  /** Opens the cell's menu, with the agents the user has now (1.3.0; read only where Agent mode, which makes them, is on). */
  const openCellMenu = async (open: (items: MenuItem[]) => void) => {
    const projectId = ssh ? undefined : findCell(getS(), cell.id)?.project.id;
    if (projectId === undefined || !(featureOn('agentMode') || cell.agentRef)) return open(menuItems([]));
    open(menuItems(agentCellItems(cell, projectId, await cellAgents(projectId))));
  };

  const headerMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const { clientX, clientY } = e;
    void openCellMenu((items) => openMenu(clientX, clientY, items));
  };

  /** Rename in place: the field starts with the name the card shows (the user's, else the conversation title). */
  function startEditing() {
    setDraftName(cell.name ?? sessionTitle ?? '');
    setEditing(true);
  }

  const roleName = tr(cell.role === 'coordinator' ? 'Koordynator' : cell.role === 'worker' ? 'Wykonawca' : 'Bez roli');
  const mcpConnected = mcpInfo.connectedCellIds?.includes(cell.id) === true;
  const mcpConfigured = mcpInfo.configuredCellIds?.includes(cell.id) === true;
  const mcpState = tr(cell.role ? mcpConnected ? 'MCP działa' : mcpConfigured ? 'MCP skonfigurowane · oczekiwanie na agenta' : 'Wymaga restartu' : 'Rola / MCP');
  const maximizeLabel = maximized ? tr("Przywróć siatkę") : tr("Maksymalizuj");

  return (
    <div
      data-cell-id={cell.id}
      data-testid={`cell-${cell.id}`}
      data-state={focused ? 'focused' : undefined}
      data-status={status === 'waiting' && failure !== undefined ? 'error' : status}
      className={`cell terminal-cell ${focused ? 'focused' : ''} ${drop ? 'drop' : ''} ${color ? 'colored' : ''} ${dragSource ? 'drag-source' : ''}`}
      style={color ? { ...style, ['--cc' as string]: color } : style}
      onMouseDownCapture={markFocused}
      onFocusCapture={markFocused}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(PATH_MIME) || e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          const blocked = cellRefusesPaths(cell.id);
          const target = cellDropFormat(cell.id)?.target ?? 'shell';
          if (pathDrop?.blocked !== blocked || pathDrop.target !== target) setPathDrop({ blocked, target });
          return;
        }
        if (!e.dataTransfer.types.includes(SNIPPET_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDrop(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDrop(false);
        setPathDrop(null);
      }}
      onDrop={(e) => {
        setDrop(false);
        setPathDrop(null);
        if (!e.dataTransfer.types.includes(PATH_MIME) && e.dataTransfer.files.length) {
          e.preventDefault();
          void addDroppedFilesToCell(cell.id, [...e.dataTransfer.files]);
          return;
        }
        const paths = e.dataTransfer.types.includes(PATH_MIME) ? e.dataTransfer.getData(PATH_MIME) : '';
        if (paths) {
          e.preventDefault();
          const parsed = readDroppedPaths(paths);
          if (parsed) void addPathsToCell(cell.id, parsed.items, parsed.rejected, parsed.cut);
          else toast(tr('Nie udało się dodać ścieżki.'), 'error');
          return;
        }
        const raw = e.dataTransfer.getData(SNIPPET_MIME);
        if (!raw) return;
        e.preventDefault();
        sendSnippet(JSON.parse(raw), { cellId: cell.id });
      }}
    >
      <div
        data-testid={`cell-head-${cell.id}`}
        className={`cell-head ${onHeadPointerDown ? 'draggable' : ''}`}
        title={onHeadPointerDown ? tr('Przeciągnij za pasek, aby zamienić komórki miejscami') : undefined}
        onPointerDown={onHeadPointerDown && ((e) => onHeadPointerDown(e, cell))}
        onContextMenu={headerMenu}
        onDoubleClick={(e) => (e.target as HTMLElement).closest('button,.cell-name,input') || toggleMaximize(cell.id)}
      >
        <div className="cell-heading">
          {/* The cell's avatar (its agent, a shell, or the SSH host's initials) opens the profile or host menu; the status mark sits on it. */}
          {ssh ? (
            <Button variant="ghost" size="sm" testId="ssh-host" className="cell-avatar-button" onClick={(e) => openMenuAt(e.currentTarget, sshItems())} title={host ? userAtEndpoint(host) : tr('Host usunięty')} aria-label={host?.label ?? tr('Host usunięty')}>
              <span className={`cell-avatar is-host${host?.color ? '' : ' is-uncolored'}`} data-user-color={host?.color ? '' : undefined} style={host?.color ? { background: host.color } : undefined}>{hostInitials(host?.label ?? '?')}</span>
              {markKind !== 'idle' && <StatusMark kind={markKind} className="cell-dot" />}
            </Button>
          ) : (
            <Button variant="ghost" size="sm" className="cell-avatar-button" onClick={(e) => openMenuAt(e.currentTarget, profileItems())} title={`${profileName}\n${tr("Zmień profil")}`} aria-label={`${tr("Zmień profil")}: ${profileName}`}>
              <span className="cell-avatar" style={{ ['--cell-provider' as string]: isCliId(profile.cli) ? providerVar(profile.cli) : 'var(--text-secondary)' }}>
                {isCliId(profile.cli) ? <ProviderIcon provider={profile.cli} size={12} /> : <Icon name="terminal" size={12} />}
              </span>
              {markKind !== 'idle' && <StatusMark kind={markKind} className="cell-dot" />}
            </Button>
          )}
          <span className="cell-index">{index + 1}</span>
          {color && <span className="cell-swatch" data-user-color="" aria-hidden="true" />}
          {editing ? (
            <Input
              size="sm"
              className="cell-name-input"
              autoFocus
              value={draftName}
              onChange={setDraftName}
              placeholder={tr("Nazwa komórki")}
              onFocus={(e) => e.target.select()}
              onBlur={() => {
                renameCell(cell.id, draftName);
                setEditing(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setEditing(false);
                e.stopPropagation();
              }}
            />
          ) : (
            <span data-testid="cell-name" className="cell-name" title={`${shownName}\n${tr(cell.name ? 'Dwuklik: zmień nazwę' : 'Dwuklik: nadaj nazwę')}`} onDoubleClick={startEditing}>
              {shownName}
            </span>
          )}
          {/* Muted details: the context use of an agent's conversation, a custom profile when the name is not it, the model, the
              worktree branch, user@host of an SSH cell. */}
          {!editing && (metaProfile || cell.model || cell.worktree || (ssh && host) || (!ssh && cell.session)) && <div data-testid="cell-meta" className="cell-meta">
            {!ssh && cell.session && <ContextMeter cell={cell} />}
            {!ssh && cell.session && <CellCost cell={cell} />}
            {metaProfile && <span data-testid="cell-meta-item" className="cell-meta-item">{profileName}</span>}
            {cell.model && <span data-testid="cell-meta-item" className="cell-meta-item is-model" title={cell.model}>{cell.model}</span>}
            {cell.worktree && (
              <span data-testid="cell-meta-item" className="cell-meta-item is-branch" title={cell.worktree.path}><Icon name="branch" size={12} /><span>{cell.worktree.branch || cell.worktree.path}</span></span>
            )}
            {ssh && host && <span data-testid="cell-meta-item" className="cell-meta-item is-endpoint" title={userAtEndpoint(host)}>{userAtEndpoint(host)}</span>}
          </div>}
          {cell.muted && <span className="cell-muted" title={tr("Alerty tej komórki są wyciszone")}>
            <Icon name="bell-off" size={12} title={tr("Alerty tej komórki są wyciszone")} />
          </span>}
        </div>
        {/* The status as a badge beside the actions: it never pushes the name away, the details give way first. */}
        {phaseLabel
          ? <Badge tone="neutral" testId="status-ssh" className="cell-status">{tr(phaseLabel.key, phaseLabel.params)}</Badge>
          : status === 'waiting' && failure !== undefined
          ? <Badge tone={MARK_TONE[markKind]} testId="status-error" className="cell-status" title={`${tr(errorPhrase(failure))}${tookLine}`}>{tr(failureLabel(failure))}</Badge>
          : statusLabel && <Badge tone={MARK_TONE[markKind]} data-status-tone={markKind === 'ask' ? 'waiting' : undefined} testId={`status-${status}`} className="cell-status"
            title={`${tr(statusLabel.key, statusLabel.params)}${tookLine}${approximateLine}`}>{tr(statusLabel.key, statusLabel.params)}{timed && <TurnTime cellId={cell.id} />}</Badge>}
        <span className="cell-actions">
          {profile.cli !== 'shell' && !ssh && <span className="cell-mcp" data-role={cell.role ?? 'none'} data-mcp={mcpConnected ? 'connected' : mcpConfigured ? 'configured' : 'off'}>
            <IconButton icon={cell.role === 'coordinator' ? 'people' : 'plug'} size="sm"
              label={cell.role ? `${tr('Rola / MCP')}: ${roleName} · ${mcpState}` : `${tr('Rola / MCP')}: ${roleName}`}
              onClick={(e) => openMenuAt(e.currentTarget, [
                { header: tr('Rola / MCP') },
                { id: 'role-coordinator', label: tr('Koordynator'), shortcut: cell.role === 'coordinator' ? '✓' : undefined, onSelect: () => void changeAgentRole(cell.id, 'coordinator') },
                { id: 'role-worker', label: tr('Wykonawca'), shortcut: cell.role === 'worker' ? '✓' : undefined, onSelect: () => void changeAgentRole(cell.id, 'worker') },
                { id: 'role-none', label: tr('Bez roli'), shortcut: !cell.role ? '✓' : undefined, onSelect: () => void changeAgentRole(cell.id, null) },
              ])} />
            <span className="cell-mcp-indicator" aria-hidden="true" />
          </span>}
          <IconButton icon="refresh" size="sm" testId={`cell-restart-${cell.id}`} className="cell-restart" label={tr("Uruchom ponownie")} onClick={(e) => {
            // One choice needs no menu (a shell, an agent without a conversation): the button restarts at once.
            const items = restartItems();
            if (items.length === 1 && 'onSelect' in items[0]) items[0].onSelect?.();
            else openMenuAt(e.currentTarget, items);
          }} />
          <IconButton icon="more-horizontal" size="sm" testId={`cell-menu-${cell.id}`} label={tr('Więcej akcji')} onClick={(e) => { const button = e.currentTarget; void openCellMenu((items) => openMenuAt(button, items)); }} />
          <IconButton icon={maximized ? 'restore' : 'maximize'} size="sm" testId={`cell-maximize-${cell.id}`} className="cell-maximize" label={titleWithShortcut(maximizeLabel, 'cell.maximize')} onClick={() => toggleMaximize(cell.id)} />
          <IconButton icon="close" size="sm" testId={`cell-close-${cell.id}`} className="cell-close" label={tr("Zamknij komórkę")} onClick={() => void removeCell(cell.id)} />
        </span>
      </div>
      {/* The card's body: the terminal and everything drawn over it (the overlays are placed from its top, terminalCell.css). */}
      <div className="cell-main">
        <div data-testid={`cell-body-${cell.id}`} className="cell-body" ref={bodyRef} style={lackingCli ? { visibility: 'hidden' } : sshTheme ? { ['--term-bg' as string]: sshTheme.colors.background } : undefined} />
        {!lackingCli && <TerminalFind cellId={cell.id} />}
        {lackingCli && <CliMissingCard cli={lackingCli} cellId={cell.id} onChangeProfile={(anchor) => openMenuAt(anchor, profileItems())} />}
        {startScreen && startCli && <CellStartCard cellId={cell.id} cli={startCli} name={profileName} screen={startScreen}
          onRestart={() => { if (cell.role) void restartAgentWithTasks(cell.id); else restartCell(cell.id, cell.session ? 'resume' : 'new'); }} />}
        {ssh && <SshCellCard cellId={cell.id} host={host} session={sshSession} prompt={sshPrompt} />}
        {ssh && <SshAutocomplete cellId={cell.id} />}
        {(error || floodHint || notice) && <div className="cell-notes">
          {floodHint && !error && (
            <div data-testid="cell-hint" className="cell-hint" role="status">
              <span className="cell-note-text">{tr("Terminal wysyłał zdarzenia myszy do powłoki - zresetowano tryb")}</span>
              <Button size="sm" onClick={() => setFloodHint(false)}>{tr("Zamknij")}</Button>
            </div>
          )}
          {notice && !error && !floodHint && (
            <div data-testid="cell-notice" className="cell-hint" role="status">
              <span className="cell-note-text">{notice}</span>
              <Button size="sm" onClick={() => setUi((ui) => { const { [cell.id]: _, ...rest } = ui.cellNotices; return { cellNotices: rest }; })}>{tr("Zamknij")}</Button>
            </div>
          )}
          {error && (
            <div data-testid="cell-error" className="cell-error">
              <span className="cell-note-text">{errorText(error)}</span>
              <Button size="sm" onClick={() => restartCell(cell.id, cell.session ? 'resume' : 'new')}>{tr("Spróbuj ponownie")}</Button>
            </div>
          )}
        </div>}
        {pathDrop && <div data-testid="cell-path-drop" className={`cell-path-drop ${pathDrop.blocked ? 'is-blocked' : ''}`} role="status">{pathDrop.blocked ? tr(ssh ? 'Ścieżki lokalne nie działają w sesji SSH' : 'Komórka nie jest uruchomiona') : dropLabel(pathDrop.target)}</div>}
        {drop && !pathDrop && <div data-testid="cell-snippet-drop" className="cell-snippet-drop" role="status">{tr('Upuść, aby wkleić')}</div>}
      </div>
      {/* The footer slot (1.0.7): a bar under the terminal inside the card, e.g. the SSH status bar; see CellFoot.tsx. */}
      <div className="cell-foot"><CellFoot cell={cell} /></div>
      <span data-testid="cell-frame" className="cell-frame" aria-hidden="true" />
    </div>
  );
}, propsEqualWithStyle);
