import { useI18n } from '../i18n';
import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { propsEqualWithStyle } from '../../../shared/renderEquality';
import { cellLabel } from '../../../shared/agentWork';
import { cellDrawColor, getProfile } from '../../../shared/state';
import { isCliId, missingCardCli } from '../../../shared/cliStatus';
import { cellShell, genericProfileName, shownProfileName } from '../../../shared/profiles';
import { sshHeaderName, userAtEndpoint } from '../../../shared/ssh';
import { sshCellTheme } from '../terminals/sshCellTheme';
import { useSshStore } from '../sshStore';
import { SshCellCard } from './ssh/SshCellCard';
import { SshAutocomplete } from './ssh/SshAutocomplete';
import { CliMissingCard } from './CliMissingCard';
import { CellStartCard, useStartScreen } from './CellStartCard';
import type { Cell } from '../../../shared/types';
import { ensureStarted, ensureTerminal, removeCell, renameCell, restartAgentWithTasks, restartCell, sendSnippet, toggleMaximize } from '../actions';
import { PATH_MIME, type DropTarget } from '../../../shared/pathDrop';
import { addDroppedFilesToCell, addPathsToCell, cellDropFormat, cellRefusesPaths, readDroppedPaths } from '../pathDrop';
import { nameOfAgent, useDirectory } from '../agent/agentDirectory';
import { useCellNumbers } from '../cellNumbers';
import { titleWithShortcut, useShortcutText } from '../shortcuts';
import { getUi, setUi, toast, useStore } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { TerminalFind } from '../terminals/terminalFind';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Input';
import type { MenuItem } from '../ui/types';
import { CellAvatar } from './CellAvatar';
import { CellFoot } from './CellFoot';
import { cellMenu, changeAgentMenu, sshCellItems } from './cellMenus';
import { CellState, useCellSays } from './CellState';
import { CellCost } from '../usage/CellCost';
import { ContextMeter } from './ContextMeter';
import './terminalCell.css';

export const SNIPPET_MIME = 'application/x-mc-snippet';

/** Under this width the header has the avatar, the name and "..."; keep it equal to the query in terminalCell.css. */
const NARROW_PX = 300;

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
  const headRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const profile = useStore((st) => getProfile(st.s, cell.profileId));
  // The shell the terminal runs (recorded at its start), not the one Settings would start now.
  const shell = useStore((st) => cellShell(cell, st.s.settings.shell));
  const profileName = shownProfileName(profile, shell, tr);
  const agentRef = cell.agentRef;
  // An own agent goes by its name; until its file was read by that of the file.
  const agentName = useDirectory((d) => (agentRef ? d.looks[agentRef]?.name ?? nameOfAgent(agentRef) : undefined));
  const who = agentName ?? profileName;
  const status = useStore((st) => st.ui.statuses[cell.id] ?? 'idle');
  const hasFailed = useStore((st) => st.ui.failures[cell.id] !== undefined);
  const says = useCellSays(cell);
  useCellNumbers();
  const focused = useStore((st) => st.ui.focusedCellId === cell.id);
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

  // The card's title: the user's name, else the conversation title, else what runs in it (an SSH cell: the host's name).
  const shownName = ssh
    ? sshHeaderName(cell.name) || host?.label || tr('Host usunięty')
    : cellLabel(cell, sessionTitle && cell.session ? { [cell.session.id]: sessionTitle } : {}, who);
  // Only where the title does not say it and its name says more than the mark of the CLI beside it.
  const hasProfile = !ssh && shownName !== who && (agentName !== undefined || !genericProfileName(profile));
  /** A card over the terminal has the way back of its own. */
  const hasCard = lackingCli !== null || (startScreen !== null && startCli !== null) || error !== undefined;
  // An agent of a team goes on with its tasks.
  const restart = () => { if (cell.role) void restartAgentWithTasks(cell.id); else restartCell(cell.id, cell.session ? 'resume' : 'new'); };

  const dropLabel = (target: DropTarget) => tr(target === 'claude' ? 'Upuść: @ścieżka (Claude)' : target === 'codex' ? 'Upuść: ścieżka (Codex)' : 'Upuść: ścieżka w cudzysłowie (powłoka)');

  const openCellMenu = async (open: (items: MenuItem[]) => void) => open(await cellMenu(cell, {
    onRename: startEditing, onReset: () => setFloodHint(false), isMaximized: maximized, isNarrow: (headRef.current?.offsetWidth ?? 0) < NARROW_PX,
  }));

  const headerMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const { clientX, clientY } = e;
    void openCellMenu((items) => openMenu(clientX, clientY, items));
  };

  /** What the avatar opens: the ways to connect of an SSH cell, else the agents that could take the cell over. */
  const openAgents = (anchor: HTMLElement) => {
    if (ssh) openMenuAt(anchor, sshCellItems(cell));
    else void changeAgentMenu(cell).then((items) => openMenuAt(anchor, items));
  };

  /** Rename in place: the field starts with the name the card shows (the user's, else the conversation title). */
  function startEditing() {
    setDraftName(cell.name ?? sessionTitle ?? '');
    setEditing(true);
  }

  const maximizeLabel = maximized ? tr("Przywróć siatkę") : tr("Maksymalizuj");

  return (
    <div
      data-cell-id={cell.id}
      data-testid={`cell-${cell.id}`}
      data-state={focused ? 'focused' : undefined}
      data-status={status === 'waiting' && hasFailed ? 'error' : status}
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
        ref={headRef}
        data-testid={`cell-head-${cell.id}`}
        data-state={says.state}
        className={`cell-head ${onHeadPointerDown ? 'draggable' : ''}`}
        onPointerDown={onHeadPointerDown && ((e) => onHeadPointerDown(e, cell))}
        onContextMenu={headerMenu}
        onDoubleClick={(e) => (e.target as HTMLElement).closest('button,.cell-name,input') || toggleMaximize(cell.id)}
      >
        <div className="cell-heading">
          <CellAvatar cell={cell} says={says} index={index} cli={profile.cli} name={ssh ? host?.label ?? tr('Host usunięty') : who} host={host} isColored={color !== undefined} onOpen={openAgents} />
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
            <span data-testid="cell-name" className="cell-name" title={shownName} onDoubleClick={startEditing}>
              {shownName}
            </span>
          )}
          {/* Muted details, by the room of the header (terminalCell.css): the tooltip of the avatar has all of them. */}
          {!editing && (hasProfile || cell.model || cell.worktree || (ssh && host) || (!ssh && cell.session)) && <div data-testid="cell-meta" className="cell-meta">
            {!ssh && cell.session && <ContextMeter cell={cell} />}
            {!ssh && cell.session && <CellCost cell={cell} />}
            {hasProfile && <span data-testid="cell-meta-item" className="cell-meta-item">{who}</span>}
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
        <CellState cell={cell} says={says} cli={profile.cli} onRestart={hasCard ? undefined : restart} />
        <span className="cell-actions">
          <IconButton icon="more-horizontal" size="sm" testId={`cell-menu-${cell.id}`} label={tr('Więcej')} aria-haspopup="menu" onClick={(e) => { const button = e.currentTarget; void openCellMenu((items) => openMenuAt(button, items)); }} />
          <IconButton icon={maximized ? 'restore' : 'maximize'} size="sm" testId={`cell-maximize-${cell.id}`} className="cell-maximize" label={titleWithShortcut(maximizeLabel, 'cell.maximize')} onClick={() => toggleMaximize(cell.id)} />
          <IconButton icon="close" size="sm" testId={`cell-close-${cell.id}`} className="cell-close" label={tr("Zamknij komórkę")} onClick={() => void removeCell(cell.id)} />
        </span>
      </div>
      {/* The card's body: the terminal and everything drawn over it (the overlays are placed from its top, terminalCell.css). */}
      <div className="cell-main">
        <div data-testid={`cell-body-${cell.id}`} className="cell-body" ref={bodyRef} style={lackingCli ? { visibility: 'hidden' } : sshTheme ? { ['--term-bg' as string]: sshTheme.colors.background } : undefined} />
        {!lackingCli && <TerminalFind cellId={cell.id} />}
        {lackingCli && <CliMissingCard cli={lackingCli} cellId={cell.id} onChangeAgent={openAgents} />}
        {startScreen && startCli && <CellStartCard cellId={cell.id} cli={startCli} agentRef={agentRef} name={who} screen={startScreen} onRestart={restart} />}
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
              <Button size="sm" onClick={restart}>{tr("Spróbuj ponownie")}</Button>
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
