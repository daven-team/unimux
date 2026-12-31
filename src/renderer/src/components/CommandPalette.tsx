import { useShortcutText } from '../shortcuts';
import { useI18n } from '../i18n';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react';
import { strictFieldMerge } from '../../../shared/fuzzy';
import type { MessageKey } from '../../../shared/i18n';
import { describeLayout } from '../../../shared/layout';
import { activeProject, activeTab, findCell, getProfile } from '../../../shared/state';
import { openQueue, queueCapable } from '../promptQueue';
import { openAgentPrompt } from '../agentPrompt';
import { agentTargets } from '../../../shared/agentPrompt';
import { ProviderIcon } from './ProviderIcons';
import { cellCanExport, exportCellConversation } from '../convExport';
import type { SessionInfo } from '../../../shared/types';
import {
  addAgent, closeTab, createProject, createProjectFolder, focusCell, moveCellBy, quickTab, restartCell, restoreArchived, resumeSession, selectTab,
  switchProject, toggleMaximize, toggleSpotlight, editCellNote, isSpotlit,
} from '../actions';
import { fileName } from '../agent/chatText';
import { openTool } from '../panelActions';
import { openNewConnection } from '../db/connections';
import { gridAgentActions } from '../gridActions';
import { openTemplate, saveGridAsTemplate } from '../templates';
import { templatesFor } from '../../../shared/gridTemplates';
import { leaveSettings, openSettings } from '../settings/openSettings';
import { openNewForm } from '../shell/formStore';
import { openSshPanel, reconnectAllSsh, reconnectAllTargetsOf } from '../ssh';
import { openSftp } from '../sftp';
import { openRedisTab, viewLabel } from '../redis/redisClient';
import { initDb, revealConnection } from '../db/dbClient';
import { dbEndpoint, dbKindLabel, isSqlKind } from '../../../shared/db';
import { getUi, setUi, toast, useStore } from '../store';
import { cellTitle, useAgentFileNames } from '../cellNames';
import { profileOptionLabel } from '../cliUi';
import { openCellFile } from '../cellFiles';
import { statusLog, terminals, type CellFile } from '../terminals/TerminalManager';
import { captureSelectionToNote, createNote, openNoteInPanel, openNoteTab } from '../notesUi';
import { sendPrompt } from '../library/librarySend';
import { createPrompt, showLibrary } from '../library/libraryUi';
import { noteExcerpt } from '../../../shared/noteTools';
import { cellOwners } from '../../../shared/detached';
import { waitAge, waitText } from '../../../shared/waiting';
import { currentWaiting, revealWaiting, stepToWaiting } from '../waiting';
import { waitingRowInfo } from './waitingRow';
import { goToPreviousCell, previousCell } from '../previousCell';
import { copyLastOutput, jumpCommand } from '../terminals/terminalActions';
import { confirmTerminalLink } from '../terminalLinks';
import { featureOn } from '../features';
import { hasIsland, islandLabel, toggleIsland } from '../shell/islandSwitch';
import { hasDock, toggleDock } from '../shell/dockSwitch';
import { effectiveAppMode } from '../../../shared/appMode';
import { toggleAppMode, useAppMode } from '../shell/appModeActions';
import { toggleSidePanel } from '../shell/railView';
import { toggleRightPanel } from '../shell/rightPanelStore';
import { isCliId } from '../../../shared/cliStatus';
import { useUsage } from '../usage';
import { switchToBest } from '../shell/usageActions';
import { claudeLoginActions } from '../../../shared/usage';
import { Dialog, EmptyState, Icon, Item, Kbd, PanelList, SearchField, type IconName } from '../ui';
import type { PaletteSources } from './paletteMore';
import { stopAllAgents } from '../routines/StopAllAgents';
import { requestConfirm } from '../ui/ConfirmDialog';
import { pageEntries } from './palettePages';
import './commandPalette.css';

/** Links of the cell in focus, and as many files. */
const MOST_LINKS = 6;

export interface PaletteEntry {
  /** Tells the row from others of the same text, and stays when its texts change. */
  id?: string;
  kind: string;
  title: string;
  /** A second line under the title: where it is, what it does. */
  desc?: string;
  /** The action's shortcut as text (shortcutText), shown as key caps. */
  combo?: string;
  /** 1.0.7: a 14px icon like the menus' (a name of the registry or a provider mark); without one the row shows its kind's icon. */
  icon?: IconName | ReactElement;
  /** 1.3.0: more words that find the row; it does not show them. */
  find?: string;
  run: (shift: boolean) => void;
  /** It leads to no place under Settings: it opens a dialog or does its work where the user is. While Settings are open they stay for it. */
  staysInSettings?: true;
}

const searchedFields = (i: PaletteEntry): string[] => [i.title, i.kind, i.desc ?? i.combo ?? '', i.find ?? ''];
/** How many of the palette's own rows are shown at once. */
const MAX_ROWS = 80;
/** And how many pages a query shows. */
const MAX_PAGES = 6;

/** A name for each row, the same one while the list around it changes. */
function rowKeys(rows: readonly PaletteEntry[]): string[] {
  const seen = new Map<string, number>();
  return rows.map(({ id, kind, title, desc }) => {
    const key = id ?? JSON.stringify([kind, title, desc]);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n ? `${key}#${n}` : key;
  });
}

type PaletteMore = typeof import('./paletteMore');
const NO_SOURCES: PaletteSources = { threads: [], agents: [] };
/** The file of the other rows, once this window has loaded it. */
let loadedMore: PaletteMore | null = null;

/** 1.3.0: threads, agents and settings (paletteMore.tsx), from the first letter typed; in Agent mode at once, for the threads that wait. */
function useMore(isWanted: boolean, projectId: string | null): { more: PaletteMore | null; sources: PaletteSources } {
  const [more, setMore] = useState(loadedMore);
  // What is known already is there from the start, so fewer rows come late.
  const [sources, setSources] = useState(() => loadedMore?.knownSources() ?? NO_SOURCES);
  useEffect(() => {
    if (!isWanted) return;
    let isCurrent = true;
    // Each as soon as it is read. What cannot be read is left out: the palette goes on without it.
    const add = (read: Partial<PaletteSources>): void => { if (isCurrent) setSources((now) => ({ ...now, ...read })); };
    import('./paletteMore').then((loaded) => {
      loadedMore = loaded;
      if (!isCurrent) return;
      setMore(loaded);
      loaded.readThreads().then((threads) => add({ threads }), () => undefined);
      loaded.readAgents(projectId).then((agents) => add({ agents }), () => undefined);
    }, () => undefined);
    return () => { isCurrent = false; };
  }, [isWanted, projectId]);
  return isWanted ? { more, sources } : { more: null, sources: NO_SOURCES };
}

/** The icon of a row without its own: by its kind (projects, tabs, snippets, notes, sessions…). */
function kindIcon(kind: string, tr: (key: MessageKey) => string): IconName {
  if (kind === tr('Projekt')) return 'folder';
  if (kind === tr('Zakładka') || kind === tr('Szablon')) return 'grid';
  if (kind === tr('Prompt')) return 'snippet';
  if (kind === tr('Notatka')) return 'note-blank';
  if (kind === tr('Baza danych') || kind === 'Redis') return 'database';
  if (kind === tr('Historia')) return 'history';
  if (kind === '+ agent') return 'plus';
  // Terminal profiles and resumable sessions of a CLI.
  return 'terminal';
}

export function CommandPalette() {
  const open = useStore((st) => st.ui.palette);
  if (!open) return null;
  return <PaletteInner />;
}

function PaletteInner() {
  const { tr } = useI18n();
  const keys = useShortcutText();
  const s = useStore((st) => st.s);
  const cliStatus = useStore((st) => st.ui.cliStatus);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const agentFiles = useAgentFileNames();
  const { providers: usageCards } = useUsage();
  const mode = useAppMode();
  const [q, setQ] = useState('');
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const project = activeProject(s);

  useEffect(() => {
    if (project) void window.mc.listSessions(project.path).then(setSessions);
  }, [project?.path]);

  // The files that the cell in focus names (1.3.1): only the backend knows which of them are there.
  const [cellFiles, setCellFiles] = useState<CellFile[]>([]);
  useEffect(() => {
    let isOpen = true;
    const focused = getUi().focusedCellId;
    if (focused) void terminals.recentFiles(focused).then((files) => { if (isOpen && files.length) setCellFiles(files.slice(0, MOST_LINKS)); });
    return () => { isOpen = false; };
  }, []);

  const close = () => setUi({ palette: false });

  const items = useMemo<PaletteEntry[]>(() => {
    const out: PaletteEntry[] = [];
    const tab = activeTab(project);
    const focused = getUi().focusedCellId;
    // 1.0.9: the cells that wait for you come first (there are few, and they are what the user is most likely after).
    const waitingNow = Date.now();
    const owners = cellOwners(s);
    /** Cells already listed as waiting: the "every agent" rows below leave them out. */
    const listedWaiting = new Set<string>();
    for (const entry of currentWaiting()) {
      const info = waitingRowInfo(s, entry, getUi().sessionTitles, tr, owners);
      if (!info) continue;
      listedWaiting.add(entry.cellId);
      const what = waitText(entry);
      const age = waitAge(entry.since, waitingNow);
      out.push({ id: `cell:${entry.cellId}`, kind: tr('Czeka na Ciebie'), title: info.label, icon: 'bell', desc: `${tr(what.key, what.params)} · ${tr(age.key, age.params)} · ${info.tab} · ${info.project}`, run: () => revealWaiting(entry.cellId) });
    }
    // actions first so short queries like "his" / "ust" find them
    out.push({ kind: tr('Akcja'), title: tr('Nowy projekt') + '…', icon: 'plus', find: tr('Otwórz folder'), staysInSettings: true, run: () => void createProject() });
    // SSH editors need no project: after "Nowy terminal (zakładka)" with a project (L16), right here without one.
    const ssh: PaletteEntry[] = [
      { kind: tr('Akcja'), title: tr('SSH: hosty i klucze'), icon: 'server', run: () => openSshPanel() },
      { kind: tr('Akcja'), title: tr('SSH: nowy host'), icon: 'server', run: () => openNewForm('sshHost') },
      { kind: tr('Akcja'), title: tr('SSH: nowy klucz'), icon: 'key', run: () => openNewForm('sshKey') },
      { kind: tr('Akcja'), title: tr('SFTP: połącz z hostem…'), icon: 'upload', run: () => openSftp({ picker: true }) },
    ];
    if (!project) out.push(...ssh);
    if (project) {
      out.push({ kind: tr('Akcja'), title: tr('Nowa siatka / szablon…'), icon: 'grid', combo: keys('grid.new') || undefined, staysInSettings: true, run: () => setUi({ modal: { kind: 'grid', projectId: project.id } }) });
      out.push({ kind: tr('Akcja'), title: tr("Nowy terminal (zakładka)"), icon: 'terminal', combo: keys('terminal.new') || undefined, run: () => quickTab() });
      out.push(...ssh);
      if (tab?.cells.some((c) => c.ssh)) out.push({ kind: tr('Akcja'), title: tr('SSH: wysyłanie masowe'), icon: 'server', staysInSettings: true, run: () => setUi({ modal: { kind: 'broadcast', projectId: project.id, tabId: tab.id } }) });
      if (tab && reconnectAllTargetsOf(project.id, tab.id).length) out.push({ kind: tr('Akcja'), title: tr('SSH: połącz ponownie wszystkie'), icon: 'refresh', run: () => reconnectAllSsh(project.id, tab.id) });
      out.push({ kind: tr('Akcja'), title: tr("Historia projektu"), icon: 'history', combo: keys('history.open') || undefined, staysInSettings: true, run: () => setUi({ modal: { kind: 'history', projectId: project.id } }) });
      out.push({ kind: tr('Akcja'), title: tr("Otwórz folder projektu"), icon: 'folder', staysInSettings: true, run: () => window.mc.openPath(project.path) });
      out.push({ kind: tr('Akcja'), title: tr("Otwórz projekt w Cursorze"), icon: 'code-editor', staysInSettings: true, run: () => window.mc.openInEditor(project.path) });
      if (tab) out.push({ kind: tr('Akcja'), title: tr('Zapisz siatkę „{name}” jako szablon…', { name: tab.name }), icon: 'grid', staysInSettings: true, run: () => void saveGridAsTemplate(project.id, tab.id) });
      if (tab) out.push({ kind: tr('Akcja'), title: tr('Zamknij zakładkę „{name}”', { name: tab.name }), icon: 'close', combo: keys('tab.close') || undefined, run: () => void closeTab(project.id, tab.id) });
      // Every agent of the grid on screen at once (the grid tab's menu offers the same).
      if (tab) for (const a of gridAgentActions(project.id, tab.id)) out.push({ kind: tr('Akcja'), title: a.title, icon: a.id === 'restart' ? 'refresh' : 'grid', desc: tab.name, run: a.run });
    }
    if (focused) {
      out.push({ kind: tr('Akcja'), title: tr("Maksymalizuj / przywróć komórkę"), icon: 'maximize', combo: keys('cell.maximize') || undefined, run: () => toggleMaximize(focused) });
      if ((tab?.cells.length ?? 0) > 1) out.push({ kind: tr('Akcja'), title: isSpotlit(focused) ? tr('Przywróć układ siatki') : tr('Duża komórka, reszta obok'), icon: 'layout', combo: keys('cell.spotlight') || undefined, run: () => toggleSpotlight(focused) });
      out.push({ kind: tr('Akcja'), title: tr("Komórka: wznów rozmowę od nowa (restart)"), icon: 'refresh', run: () => restartCell(focused, 'resume') });
      out.push({ kind: tr('Akcja'), title: tr("Komórka: nowa rozmowa"), icon: 'plus', run: () => restartCell(focused, 'new') });
      // 1.0.9: the prompt queue of the focused agent cell, with its add field ready.
      const focusedCell = findCell(s, focused)?.cell;
      if (focusedCell && queueCapable(s, focusedCell)) out.push({ kind: tr('Akcja'), title: tr('Komórka: dodaj prompt do kolejki'), icon: 'plus', combo: keys('cell.queue') || undefined, run: () => openQueue(focused) });
      if (focusedCell?.session && cellCanExport(focused)) out.push({ kind: tr('Akcja'), title: tr('Komórka: eksportuj rozmowę do Markdown…'), icon: 'download', run: () => exportCellConversation(focused) });
      if (focusedCell && !focusedCell.ssh) {
        const isShell = getProfile(s, focusedCell.profileId).cli === 'shell';
        out.push({ kind: tr('Akcja'), title: isShell ? tr('Komórka: kopiuj wynik ostatniego polecenia') : tr('Komórka: kopiuj ostatnią odpowiedź'), icon: 'copy', combo: keys('terminal.copyLast') || undefined, run: () => void copyLastOutput(focused) });
      }
      if (terminals.commands(focused)?.any) {
        out.push({ kind: tr('Akcja'), title: tr('Komórka: przewiń do poprzedniego polecenia'), icon: 'move-up', combo: keys('terminal.prevCommand') || undefined, run: () => jumpCommand(focused, -1) });
        out.push({ kind: tr('Akcja'), title: tr('Komórka: przewiń do następnego polecenia'), icon: 'move-down', combo: keys('terminal.nextCommand') || undefined, run: () => jumpCommand(focused, 1) });
      }
      if (terminals.linesBelow(focused) !== null) out.push({ kind: tr('Akcja'), title: tr('Komórka: przewiń na koniec'), icon: 'move-down', run: () => { terminals.scrollToEnd(focused); focusCell(focused); } });
      out.push({ kind: tr('Akcja'), title: tr('Komórka: opis…'), desc: focusedCell?.note, icon: 'edit', run: () => void editCellNote(focused) });
      for (const file of cellFiles) out.push({ kind: tr('Plik z komórki'), title: file.line ? `${fileName(file.path)}:${file.line}` : fileName(file.path), desc: file.path, icon: 'file', run: () => void openCellFile(focused, file) });
      for (const url of terminals.links(focused).slice(0, MOST_LINKS)) out.push({ kind: tr('Link z komórki'), title: url, icon: 'external', run: () => void confirmTerminalLink(url) });
      out.push({ kind: tr('Akcja'), title: tr("Komórka: zresetuj terminal (tryby myszy i klawiatury)"), icon: 'refresh', run: () => { terminals.resetInput(focused); toast(tr("Terminal zresetowany - historia została zachowana.")); } });
      const moves: Array<[string, string, number, number]> = [
        [tr('Komórka: przesuń w lewo'), 'left', -1, 0], [tr('Komórka: przesuń w prawo'), 'right', 1, 0],
        [tr('Komórka: przesuń w górę'), 'up', 0, -1], [tr('Komórka: przesuń w dół'), 'down', 0, 1],
      ];
      const arrowIcon: Record<string, IconName> = { left: 'arrow-left', right: 'arrow-right', up: 'move-up', down: 'move-down' };
      for (const [title, arrow, dx, dy] of moves) out.push({ kind: tr('Akcja'), title, icon: arrowIcon[arrow], combo: keys(`cell.move.${arrow}`) || undefined, run: () => moveCellBy(dx, dy) });
    }
    // 1.1.1: one prompt to several Claude and Codex cells (every grid and window).
    if (agentTargets(s).length) out.push({ kind: tr('Akcja'), title: tr('Wyślij prompt do wielu agentów…'), icon: <ProviderIcon provider="claude" size={14} />, combo: keys('agents.prompt') || undefined, staysInSettings: true, run: () => openAgentPrompt() });
    // 1.1.2: switch the main account to the saved one with the most room (Claude needs managed profiles: not on macOS).
    for (const provider of ['claude', 'codex'] as const) {
      const supported = provider === 'codex' || claudeLoginActions(window.mc.platform, true).managedAccounts;
      if (!supported || !usageCards.some((u) => u.provider === provider && u.active) || !usageCards.some((u) => u.provider === provider && u.managed && !u.active)) continue;
      out.push({ kind: tr('Akcja'), title: tr('{provider}: przełącz na konto, na którym zostało najwięcej', { provider: provider === 'claude' ? 'Claude' : 'Codex' }), icon: <ProviderIcon provider={provider} size={14} />, staysInSettings: true, run: () => void switchToBest(provider, tr) });
    }
    // 1.3.0: the other workspace (Agent chat or CLI grid), only while Agent mode is switched on.
    if (featureOn('agentMode')) {
      const toAgent = effectiveAppMode(s.settings.appMode, true) === 'cli';
      out.push({ kind: tr('Akcja'), title: toAgent ? tr('Przełącz na tryb Agent') : tr('Przełącz na tryb CLI'), icon: toAgent ? 'chat' : 'terminal', combo: keys('mode.toggle') || undefined, run: () => toggleAppMode() });
    }
    out.push({ kind: tr('Akcja'), title: tr('Moje ostatnie prompty') + '…', icon: 'history', combo: keys('prompts.recent') || undefined, run: () => setUi({ modal: { kind: 'promptHistory' } }) });
    if (previousCell()) out.push({ kind: tr('Akcja'), title: tr('Wróć do poprzedniej komórki'), icon: 'arrow-left', combo: keys('cell.previous') || undefined, run: () => goToPreviousCell() });
    out.push({ kind: tr('Akcja'), title: tr('Szukaj we wszystkich terminalach') + '…', icon: 'search', combo: keys('terminals.search') || undefined, run: () => setUi({ modal: { kind: 'terminalSearch' } }) });
    out.push({ kind: tr('Akcja'), title: tr('Szukaj w rozmowach Claude i Codex…'), icon: 'history', combo: keys('conversations.search') || undefined, staysInSettings: true, run: () => setUi({ modal: { kind: 'conversations' } }) });
    out.push({ kind: tr('Akcja'), title: tr('Pokaż / ukryj bibliotekę'), icon: 'library', combo: keys('library.toggle') || undefined, run: () => showLibrary(null) });
    out.push({ kind: tr('Akcja'), title: tr("Pokaż / ukryj notatki"), icon: 'note-blank', combo: keys('notes.toggle') || undefined, run: () => showLibrary('notes') });
    out.push({ kind: tr('Akcja'), title: tr('Nowy folder projektów'), icon: 'folder', combo: keys('folder.new') || undefined, staysInSettings: true, run: () => void createProjectFolder() });
    out.push({ kind: tr('Akcja'), title: tr('Notatki: nowa notatka'), icon: 'note-blank', run: () => createNote() });
    out.push({ kind: tr('Akcja'), title: tr('Notatki: notatka dzienna'), icon: 'calendar', run: () => createNote('daily') });
    out.push({ kind: tr('Akcja'), title: tr('Notatki: nowa z zaznaczonego tekstu'), icon: 'capture', combo: keys('notes.capture') || undefined, run: () => captureSelectionToNote() });
    out.push({ kind: tr('Akcja'), title: tr('Pokaż lub ukryj lewy panel'), icon: 'sidebar', combo: keys('sidebar.toggle') || undefined, run: () => toggleSidePanel() });
    out.push({ kind: tr('Akcja'), title: tr('Pokaż lub ukryj prawy panel'), icon: 'panel-right', combo: keys('rightPanel.toggle') || undefined, run: () => toggleRightPanel() });
    if (hasIsland()) out.push({ kind: tr('Akcja'), title: islandLabel(), icon: 'bell', staysInSettings: true, run: () => void toggleIsland() });
    if (hasDock()) out.push({ kind: tr('Akcja'), title: tr('Pokaż lub ukryj dok agentów'), icon: 'agent', staysInSettings: true, run: () => void toggleDock() });
    out.push({ kind: tr('Akcja'), title: tr('Panel: Git'), icon: 'branch', run: () => { openTool('git'); } });
    if (featureOn('agentMode')) out.push({ kind: tr('Akcja'), title: tr('Zatrzymaj agentów uruchomionych przez agentów') + '…', icon: 'stop', staysInSettings: true, run: () => void stopAllAgents(requestConfirm) });
    // Muted cells are no stop on the way (stepToWaiting), so with no other one there is nowhere to go.
    if (currentWaiting().some((entry) => !entry.muted)) {
      out.push({ kind: tr('Akcja'), title: tr('Następna komórka, która czeka na Ciebie'), icon: 'bell', combo: keys('waiting.next') || undefined, run: () => stepToWaiting(1) });
      out.push({ kind: tr('Akcja'), title: tr('Poprzednia komórka, która czeka na Ciebie'), icon: 'bell', combo: keys('waiting.prev') || undefined, run: () => stepToWaiting(-1) });
    }
    out.push({ kind: tr('Akcja'), title: tr('Bazy danych: nowe połączenie'), icon: 'database', run: () => openNewConnection() });
    out.push({ kind: tr('Akcja'), title: tr('Bazy danych: otwórz połączenie…'), icon: 'database', run: () => { openTool('db'); } });
    for (const c of s.dbConnections) {
      out.push({ kind: tr('Baza danych'), title: c.name, desc: `${dbKindLabel(c)} · ${dbEndpoint(c)}`, run: () => {
        openTool('db');
        if (!isSqlKind(c.kind)) return;
        initDb();
        void revealConnection(c.id).then((error) => { if (error) toast(error, 'error'); });
      } });
    }
    out.push({ kind: tr('Akcja'), title: tr('Nowy prompt'), icon: 'snippet', run: () => { createPrompt(); } });
    out.push({ kind: tr('Akcja'), title: tr("Ustawienia"), icon: 'settings', staysInSettings: true, run: () => openSettings() });
    out.push({ kind: tr('Akcja'), title: tr('Skopiuj dziennik statusów'), icon: 'copy', staysInSettings: true, run: () => {
      if (!statusLog.size) { toast(tr('Dziennik statusów jest jeszcze pusty')); return; }
      window.mc.clipboardWrite(statusLog.toText());
      toast(tr('Skopiowano'));
    } });

    // Redis connections (1.0.0): the keys, the console, Pub/Sub and the server views of each saved connection.
    for (const c of s.dbConnections ?? []) {
      if (c.kind !== 'redis') continue;
      for (const view of ['keys', 'console', 'pubsub', 'info'] as const) {
        out.push({ kind: 'Redis', title: `${c.name}: ${viewLabel(view)}`, desc: dbEndpoint(c), run: () => { openRedisTab(c.id, view); } });
      }
    }
    // 1.0.7: notes of the project on screen and the global ones; Enter opens one in the panel, Shift+Enter in a tab.
    for (const n of s.notes.filter((x) => !x.projectId || x.projectId === project?.id).slice(0, 200))
      out.push({ kind: tr('Notatka'), title: n.name.trim() || tr('Notatka bez nazwy'), desc: noteExcerpt(n.text, [], 1).slice(0, 80) || undefined, run: (shift) => (shift ? openNoteTab(n) : openNoteInPanel(n.id)) });
    for (const p of s.projects) out.push({ kind: tr('Projekt'), title: p.name, desc: p.path, run: () => switchProject(p.id) });
    for (const p of s.projects)
      for (const t of p.tabs)
        out.push({ kind: tr('Zakładka'), title: t.name, desc: `${p.name} · ${describeLayout(t.layout)}`, run: () => selectTab(p.id, t) });
    // Every Claude and Codex cell of the open grids: the header's name, the conversation title when the name is another one,
    // then where it is; Enter switches the project and grid and focuses the cell (a detached grid's window comes up).
    for (const p of s.projects)
      for (const t of p.tabs)
        for (const c of t.cells) {
          if (c.ssh || listedWaiting.has(c.id)) continue;
          const profile = getProfile(s, c.profileId);
          const isShell = profile.cli === 'shell';
          if (isShell && !c.note) continue; // a shell the user described is looked for by that
          const title = cellTitle(c, s, sessionTitles, tr);
          const conversation = c.session ? sessionTitles[c.session.id]?.trim() : undefined;
          const where = `${p.name} · ${t.name}`;
          const desc = [c.note, conversation !== title && conversation, where].filter(Boolean).join(' · ');
          out.push({ id: `cell:${c.id}`, kind: isShell ? tr('Terminal') : tr('Agent'), title, icon: isCliId(profile.cli) ? <ProviderIcon provider={profile.cli} size={14} /> : 'terminal', desc, run: () => focusCell(c.id) });
        }
    for (const sn of s.snippets.filter((x) => !x.projectId || x.projectId === project?.id))
      out.push({ kind: tr('Prompt'), title: sn.name, desc: mode === 'agent' ? tr('Enter: do czatu · Shift+Enter: do wszystkich komórek') : tr("Enter: aktywna · Shift+Enter: wszystkie"), run: (shift) => sendPrompt(sn, shift) });
    if (project) {
      // 1.1.1: grid templates; their folders are resolved against this project (a missing one falls back to its root).
      for (const pr of templatesFor(s.presets, project.id))
        out.push({ kind: tr('Szablon'), title: tr('Nowa siatka z szablonu: {name}', { name: pr.name }), desc: `${describeLayout(pr.layout)} · ${pr.projectId ? tr('Szablon projektu') : tr('Szablon globalny')}`, run: () => void openTemplate(project.id, pr.id) });
      for (const pf of s.profiles) {
        const label = profileOptionLabel(pf, cliStatus, tr);
        out.push({ kind: '+ agent', title: label, desc: tr("Dodaj komórkę do siatki"), run: () => void addAgent(pf.id) });
        out.push({ kind: tr('Terminal'), title: label, desc: tr("Nowa zakładka z jednym terminalem"), run: () => quickTab(pf.id) });
      }
      for (const a of project.archive)
        out.push({ kind: tr('Historia'), title: a.name, desc: tr('zamknięta siatka {layout}, przywróć', { layout: describeLayout(a.layout) }), run: () => restoreArchived(project.id, a.id) });
      for (const x of sessions)
        out.push({ kind: x.cli, title: x.title, desc: tr("wznów w nowej zakładce · Shift: w nowej komórce"), run: (shift) => resumeSession(x, shift ? 'newCell' : 'newTab') });
    }
    return out;
  }, [s, sessions, project, tr, cliStatus, keys, usageCards, sessionTitles, mode, agentFiles, cellFiles]);

  // Only a new query or new items filter again; moving the highlight (mouse, arrows) just re-renders the list.
  // 1.0.7: strict matching (word starts and contiguous runs, the title first), no scattered single letters.
  const typed = q.trim() !== '';
  const { more, sources } = useMore(typed || mode === 'agent', project?.id ?? null);
  const pages = useMemo(() => pageEntries(tr), [tr, mode, project?.id]);
  const threads = useMemo(() => more?.threadEntries(sources, s, tr), [more, sources, s, tr]);
  const settings = useMemo(() => more?.settingsEntries(tr) ?? [], [more, tr]);
  const results = useMemo(() => {
    if (!typed) {
      // The threads that wait follow the cells that wait; settings come only once something is typed.
      const waiting = items.filter((i) => i.kind === tr('Czeka na Ciebie')).length;
      return strictFieldMerge([...items.slice(0, waiting), ...(threads?.waiting ?? []), ...items.slice(waiting)], [{ rows: pages, limit: pages.length }], '', searchedFields, MAX_ROWS);
    }
    const added = more && threads ? more.moreRows(threads.all, sources, settings, project?.id ?? null, tr) : [];
    return strictFieldMerge(items, [{ rows: pages, limit: MAX_PAGES }, ...added], q, searchedFields, MAX_ROWS);
  }, [items, q, typed, pages, more, threads, sources, settings, project?.id, tr]);
  // The highlight stays on its row when others arrive around it. Without a picked one it is on the best match, the first row.
  const rowKey = useMemo(() => rowKeys(results), [results]);
  const [picked, setPicked] = useState<string | undefined>(rowKey[0]);
  const sel = Math.max(0, picked === undefined ? 0 : rowKey.indexOf(picked));
  const pick = (index: number): void => setPicked(rowKey[index]);
  /** Where the pointer was: rows that move under a resting one also report a mouse move. */
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const onRowMouseMove = (e: MouseEvent, index: number): void => {
    const last = pointer.current;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (last && (last.x !== e.clientX || last.y !== e.clientY) && index !== sel) pick(index);
  };
  useEffect(() => {
    listRef.current?.querySelector('.ui-item.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const run = (item: PaletteEntry | undefined, shift: boolean) => {
    if (!item) return;
    close();
    if (!item.staysInSettings) leaveSettings();
    item.run(shift);
  };

  // The highlight moves with the arrows while the focus stays in the search field (aria-activedescendant names the row).
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); pick(Math.min(results.length - 1, sel + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pick(Math.max(0, sel - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); run(results[sel], e.shiftKey); }
  };

  return (
    <Dialog open onClose={close} title={tr('Paleta poleceń')} hideTitle size="md" testId="dialog-palette" className="palette-dialog">
      <div data-testid="palette" className="palette">
        <SearchField
          ref={inputRef}
          data-testid="palette-input"
          className="palette-search"
          autoFocus
          aria-label={tr('Paleta poleceń')}
          aria-controls={results.length ? listId : undefined}
          aria-activedescendant={results[sel] ? `${listId}-${sel}` : undefined}
          placeholder={tr('Szukaj projektów, zakładek, promptów, rozmów, akcji…')}
          value={q}
          onChange={(next) => { setQ(next); setPicked(undefined); }}
          // One Esc closes the palette also with a query typed in: taken before the field would only clear its text.
          onKeyDownCapture={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}
          onKeyDown={onKeyDown}
        />
        {results.length ? (
          <PanelList ref={listRef} id={listId} role="listbox" ariaLabel={tr('Wyniki')} className="palette-list" onFocus={() => inputRef.current?.focus()}>
            {results.map((item, i) => {
              const icon = item.icon ?? kindIcon(item.kind, tr);
              return (
                <Item
                  key={i}
                  id={`${listId}-${i}`}
                  testId="palette-item"
                  selected={i === sel}
                  media={typeof icon === 'string' ? <Icon name={icon} size={14} /> : icon}
                  title={<span data-testid="palette-item-title">{item.title}</span>}
                  description={item.desc}
                  meta={(
                    <>
                      {/* 1.0.7: the kind names a run of items once (its first row), not every row. */}
                      <span data-testid="palette-item-kind" className="palette-kind">{results[i - 1]?.kind === item.kind ? '' : item.kind}</span>
                      {item.combo ? <Kbd combo={item.combo} /> : null}
                    </>
                  )}
                  onMouseMove={(e) => onRowMouseMove(e, i)}
                  onClick={(e) => run(item, e.shiftKey)}
                />
              );
            })}
          </PanelList>
        ) : <EmptyState icon="search" title={tr('Nic nie znaleziono.')} />}
      </div>
    </Dialog>
  );
}
