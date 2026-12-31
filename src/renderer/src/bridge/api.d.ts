import type { HookEvent, HookInfo } from '../../../shared/status';
import type { CellAsk, CellSignals, CellStatus, StatusReason } from '../../../shared/status';
import type { CliStatus, CliStatusMap, InstallMethod } from '../../../shared/cliStatus';
import type { InstallOptions, InstallOptionsRefused, InstallRequest, InstallStartResult, InstallState } from '../../../shared/cliInstall';
import type { AgentRuntimeStatus, AutomationInput, AutomationOperation, McpInfo } from '../../../shared/automation';
import type { StateEdit, StateSnapshot } from '../../../shared/stateEdits';
import type { StateAck, StateChange } from '../../../shared/statePatch';
import type { AppPlatform } from '../../../shared/platform';
import type { ChangelogResult } from '../../../shared/changelog';
import type { AlertEventId } from '../../../shared/alerts';
import type { UsageState } from '../../../shared/usage';
import type { MonitorSample } from '../../../shared/monitor';
import type { ConvPrompts, ConvQuery, ConvSearchResult, ConvTranscript } from '../../../shared/convSearch';
import type { ConvExportData, ConvExportSource } from '../../../shared/convExport';
import type { ContextUsage } from '../../../shared/contextUsage';
import type { AdoptCopyResult, LoginRequest, LoginState, SwapResult } from '../../../shared/accounts';
import type { ReplaceRequest, ReplaceResult, SearchOptions, SearchResult } from '../../../shared/search';
import type { CreateResult, DeleteResult, FileOpProgress, FileOpRequest, FileOpResult, RenameResult } from '../../../shared/fileOps';
import type { GitApi } from '../../../shared/git';
import type { GithubApi } from '../../../shared/github';
import type { SshApi, SshPrompt, SshSessionState, SshVaultInfo } from '../../../shared/ssh';
import type { LocalFilesApi, SftpApi, SftpSessionState } from '../../../shared/sftp';
import type { DbApi, DbPrompt, DbSessionState, DbVaultInfo } from '../../../shared/db';
import type { SshHistoryApi } from '../../../shared/commandHistory';
import type { DetachedTarget, DetachedWork, OpenInMain } from '../../../shared/detached';
import type { WaitMark } from '../../../shared/waiting';
import type { CaptionArea, CaptionLabels, CaptionPointer } from '../../../shared/caption';
import type { AgentPromptOutcome, AgentPromptRequest } from '../../../shared/agentPrompt';
import type { McpAppApi, McpAppRequest, McpConfirmRequest, McpSecretRequest } from '../../../shared/mcpApp';
import type { FeatureFlags } from '../../../shared/features';
import type { ConsentRequest, DashboardApi } from '../../../shared/dashboard';
import type { CatalogApi } from '../../../shared/catalog';
import type { AutomationMade, RoutinesApi, WaitsApi } from '../../../shared/routines';
import type { WorkflowRunState, WorkflowsApi } from '../../../shared/workflows';
import type { SkillsApi } from '../../../shared/skills';
import type { McpServersApi } from '../../../shared/mcpServers';
import type { LedgerApi, LedgerChange } from '../../../shared/usageLedger';
import type { ChatApi, ThreadsChange } from '../../../shared/chat';
import type { BrowserApi, BrowserKeys, BrowserView } from '../../../shared/browser';
import type { MarksChange } from '../../../shared/chatMarks';
import type { AgentFilesApi } from '../../../shared/agentFiles';
import type { ControlApi } from '../../../shared/control';
import type { Behaviour, BehaviourApi, DeskApi, DeskChatHost, DeskChatState, DeskChatTarget } from '../../../shared/desk';
import type { ComputerApi } from '../../../shared/computer';
import type { ChatWork, CloseQuestion } from '../../../shared/agentWork';
import type { LimitWindow } from '../../../shared/usage';
import type { NoticeTarget } from '../../../shared/noticeTarget';
import type { VoiceApi, VoiceStatus } from '../../../shared/voice';
import type { ScreenApi, ScreenTaken } from '../../../shared/screenPicture';
import type { BlockEntry, LatestVersion, ProviderId, ProviderSignInStart, ProviderSignInState, ProviderUpdateSkip, ProviderView } from '../../../shared/providers';

export type DetachResult = { ok: true; id: string } | { ok: false; error: string };
import type { AppState, CellSession, Profile, ProjectDirectory, ProjectFilePreview, SessionInfo, UpdateState, Worktree, WorktreeInspection, WorktreeInspectResult, WorktreeRemoveResult } from '../../../shared/types';

export type { SessionInfo };
/** A notice of the app; `savedData`: some of it was damaged, so the notice stays until the user closes it. */
export type AppNotice = { text: string; savedData?: boolean };

// ---- providers (1.3.0) ----
/**
 * The answer of `spawnCell`. `cliMissing` = the profile's CLI (Claude, Codex or another provider) is not installed: nothing
 * was spawned. `promptViaQueue` = the CLI started without the startup prompt, which goes to the cell's prompt queue;
 * `queuedPrompt` = the text to queue instead: the instructions of the cell's agent (`queuedInstructions` characters), then
 * the startup prompt.
 * `providerUnavailable` = the profile's provider is unknown, turned off or behind the feature switch: a plain shell started.
 * `versionBlocked` = the installed version is on the blocklist: the CLI started, the cell warns.
 * `stopped` = the user stopped all agents before this one started: nothing was spawned.
 */
export type SpawnResult =
  | { ok: true; startedWithPrompt?: boolean; promptViaQueue?: boolean; queuedPrompt?: string; queuedInstructions?: number; providerUnavailable?: ProviderId; versionBlocked?: { version: string; reason: string }; stopped?: boolean }
  | { ok: false; error: string; cliMissing?: ProviderId; cliStatus?: CliStatus };

export interface SpawnCellRequest {
  /** Start although the CLI is known to be missing ("Uruchom mimo to"). */
  force?: boolean;
  cellId: string;
  cwd: string;
  cols: number;
  rows: number;
  profile: Profile;
  mode: 'new' | 'resume';
  sessionId?: string;
  sessionConfirmed?: boolean;
  /** First prompt for a new conversation. */
  startupPrompt?: string;
  /** 1.1.4: the user restarted an agent with an MCP role: a resumed conversation gets a note about its open tasks (restartAgentWithTasks). */
  resumeWithTasks?: boolean;
  /** 1.3.0: the catalog agent whose instructions the CLI starts with. */
  agentRef?: string;
  /** 1.3.0: unimux starts the cell, not the user: refused for a cell that "Stop all agents" stopped before it started. */
  byItself?: boolean;
}

export interface McApi {
  platform: AppPlatform;
  loadState(): Promise<AppState>;
  loadSnapshot(): Promise<StateSnapshot>;
  applyStateEdit(edit: StateEdit): Promise<StateAck>;
  /** Writes the state to the disk now; false when it could not be written. */
  flushState(): Promise<boolean>;
  getMcpInfo(): Promise<McpInfo>;
  /** Starts the MCP server again when it is not running (it failed to start); answers with the new info. */
  retryMcp(): Promise<McpInfo>;
  automation<K extends AutomationOperation>(operation: K, input: AutomationInput<K>): Promise<unknown>;
  /** 1.2.8: the main window's side of the unimux tools for agents (window actions, confirmations, password questions). */
  mcpApp: McpAppApi;
  /** Starts a cell's terminal and its agent (see SpawnResult). */
  spawnCell(req: SpawnCellRequest): Promise<SpawnResult>;
  /** Detected Claude Code / Codex binaries (may still be empty while the first scan runs; `cli:changed` follows). */
  cliStatus(): Promise<CliStatusMap>;
  /** Forgets cached results and detects again (one built-in provider, or Claude and Codex); other ids are refused. */
  cliRecheck(id?: ProviderId): Promise<CliStatusMap>;
  /** Opens the official documentation of the CLI (address comes from an allow-list in main). */
  cliOpenDocs(id: ProviderId): void;
  /** Install methods that can work on this machine, each with the exact command (nothing runs). Null for an unknown id, `{ error }` for a provider that is turned off. */
  installOptions(cli: ProviderId): Promise<InstallOptions | InstallOptionsRefused | null>;
  /** Starts the guided install in a visible terminal; main validates {cli, method} against its allow-list. */
  startInstall(request: InstallRequest): Promise<InstallStartResult>;
  cancelInstall(sessionId: string): void;
  /** The install that is running now (a window opened while it runs attaches to it), or null. */
  installCurrent(): Promise<{ sessionId: string; ptyId: string; cli: ProviderId; method: InstallMethod; command: string } | null>;
  killCell(cellId: string): void;
  killCellAndWait(cellId: string): Promise<void>;
  /** Binds the freshest unclaimed Codex session in `cwd` to the cell (emits cell:session). */
  bindCodexSession(cellId: string, cwd: string): Promise<string | null>;
  /** How full the context window of the cell's conversation is (read now); null when unknown. Later changes come as cell:context. */
  contextUsage(cellId: string): Promise<ContextUsage | null>;
  aliveCells(): Promise<string[]>;
  /** 1.3.0: what is known of the CLI that runs in a cell, for a window that takes its terminal over; null when none runs.
   * `look`: only to know it, the window does not take the terminal over now. */
  cellSignals(cellId: string, look?: boolean): Promise<CellSignals | null>;
  /** The Monitor panel: one process sample (null for a refused sender). */
  monitorSample(): Promise<MonitorSample | null>;
  /** Kills one process of a cell's tree; false when it is not one (or is gone). */
  monitorKill(pid: number): Promise<boolean>;
  /** True only for the first renderer load of this app run (later loads and reloads get false). */
  claimAppStart(): Promise<boolean>;
  /** Files the OS asked to open (Explorer's "Open with", Finder), each returned once; only the main window gets them. */
  takeOpenFiles(): Promise<string[]>;
  /** The oldest `max` notices of the app that no page has shown yet, already translated, each returned once: those about the cells of this window, and in the main window all others too. */
  takeNotices(max: number): Promise<AppNotice[]>;
  /** `cliEnded`: the agent CLI ended and its shell is back at the prompt (the terminal process still runs). `ask`: for the island on the desktop. */
  reportCellStatus(cellId: string, status: CellStatus, reason?: StatusReason, hooked?: boolean, cliEnded?: boolean, exitCode?: number, error?: string, ask?: CellAsk): void;
  /** 1.3.0: the queue typed this prompt into the cell; that it left the queue alone may also mean that the user removed it. */
  reportPromptSent(cellId: string, itemId: string): void;
  /** 1.3.0: whether the user typed something into the cell without pressing Enter (`CellSignals.draft`). */
  reportDraft(cellId: string, draft: boolean): void;
  /** 1.3.0: a text was sent to the agent of the cell: the user wrote it and pressed Enter, or (`byUser: false`) unimux did. */
  reportEntered(cellId: string, byUser: boolean): void;
  /** 1.3.0: the user pressed Esc or Ctrl+C in the terminal of an agent, or stopped the agents of its grid. */
  reportInterrupted(cellId: string): void;
  /** True while quitting must ask first (an agent is working and the confirmation is on): main then sends 'app:confirm-quit'. */
  setQuitGuard(ask: boolean): void;
  /** The answer to 'app:confirm-quit': 'asking' at once (the dialog is open), then 'quit', 'cancel' or, to a close, 'background'. */
  answerQuit(answer: 'asking' | 'quit' | 'background' | 'cancel'): void;
  /** 1.3.0: ends unimux, whatever the close button of the window does. */
  quitApp(): void;
  pickFolder(): Promise<string | null>;
  /** Native open dialog for any file (File > Open file); null when cancelled. */
  openFileDialog(): Promise<string | null>;
  /** The same for several files at once; [] when cancelled. */
  openFilesDialog(): Promise<string[]>;
  /** Native dialog for an own alert sound; null when cancelled. */
  pickSoundFile(): Promise<string | null>;
  /** Bytes of the saved own sound of an alert event (main reads the path from settings); `data` is null when `knownKey` is still current. */
  loadAlertSound(event: AlertEventId, knownKey?: string): Promise<{ ok: true; key: string; data: Uint8Array | null } | { ok: false }>;
  systemBeep(): void;
  pathExists(path: string): Promise<boolean>;
  /** Folder, file or gone, for absolute paths (files dropped from the system file manager). */
  pathKinds(paths: string[]): Promise<Array<'dir' | 'file' | null>>;
  /**
   * The absolute paths of Files from a drop, in their order ('' for one without a path). Asynchronous since 1.2.0: the Tauri
   * webviews give a File no path, the host answers on the side (src-tauri file_drop.rs). Read the Files out of the
   * DataTransfer before awaiting: it is emptied once the drop event returns. `isPaste`: they come from the clipboard.
   */
  pathsForFiles(files: File[], isPaste?: boolean): Promise<string[]>;
  listProjectDirectory(projectId: string, relativePath?: string): Promise<ProjectDirectory>;
  /** Listings of many folders at once (empty when the project is gone). */
  listProjectDirectoryBatch(projectId: string, relativePaths: string[]): Promise<Record<string, ProjectDirectory>>;
  /** `large`: the editor's read (images, Parquet tables and up to 8 MB of text); without it the small preview. */
  readProjectFile(projectId: string, relativePath: string, large?: boolean): Promise<ProjectFilePreview>;
  /** Size and modification time (null when unreadable): open tabs read a file again only when these changed. */
  /** 1.3.1: the files that texts of a terminal name (`src/a.ts:42`), null for what is no file of the cell or its project. `from`: the folder its shell is in. */
  cellFiles(cellId: string, texts: string[], from?: string): Promise<Array<{ path: string; line: number | null } | null>>;
  statProjectFile(projectId: string, relativePath: string): Promise<{ size: number; mtimeMs: number } | 'gone' | null>;
  listProjectDirectories(projectId: string): Promise<{ ok: true; paths: string[]; truncated: boolean } | { ok: false; error: string }>;
  searchProject(projectId: string, options: SearchOptions): Promise<SearchResult>;
  replaceInProject(projectId: string, request: ReplaceRequest): Promise<ReplaceResult>;
  renameProjectEntry(projectId: string, relativePath: string, newName: string): Promise<RenameResult>;
  createProjectEntry(projectId: string, directory: string, name: string, kind: 'file' | 'directory'): Promise<CreateResult>;
  deleteProjectEntries(projectId: string, relativePaths: string[], isConfirmed: boolean): Promise<DeleteResult>;
  transferProjectEntries(projectId: string, request: FileOpRequest): Promise<FileOpResult>;
  cancelFileOp(opId: string): void;
  /** code 'conflict': the file on disk is not `expectedText` any more (nothing written). */
  writeProjectFile(projectId: string, relativePath: string, text: string, expectedText: string): Promise<{ ok: true } | { ok: false; error: string; code?: 'conflict' }>;
  listSessions(projectPath: string): Promise<SessionInfo[]>;
  /** Search across every Claude Code and Codex conversation (1.0.9) and the read-only transcript of a result. */
  conversations: {
    search(query: ConvQuery): Promise<ConvSearchResult>;
    transcript(file: string): Promise<ConvTranscript>;
    exportData(source: ConvExportSource): Promise<ConvExportData>;
    /** 1.3.1: what the user wrote last, the newest first, each text once. */
    prompts(): Promise<ConvPrompts>;
  };
  isGitRepo(path: string): Promise<boolean>;
  createWorktree(projectPath: string, name: string): Promise<Worktree>;
  /** What removing the worktree would lose (uncommitted files, commits the project's HEAD cannot reach). */
  inspectWorktree(projectPath: string, wt: Worktree): Promise<WorktreeInspectResult>;
  /** Main refuses (code 'unsafe', with the new inspection) when work would be lost beyond `confirmed` (what the user accepted). */
  removeWorktree(projectPath: string, wt: Worktree, deleteBranch: boolean, confirmed?: WorktreeInspection): Promise<WorktreeRemoveResult>;
  /** The Git panel (see shared/git.ts): every call names a project; main resolves the folder and validates the request. */
  git: GitApi;
  /** "Publish to GitHub" of the Git panel (see shared/github.ts): the sign-in and the publishing; tokens never leave main. */
  github: GithubApi;
  ssh: SshApi;
  /** SFTP sessions and transfers (0.9.8); progress arrives on the 'mc:sftp-port' MessagePort (SftpPortMessage). */
  sftp: SftpApi;
  /** Database connections and sessions (1.0.0); result rows arrive on the 'mc:db-port' MessagePort (DbPortMessage). */
  db: DbApi;
  /** The CA certificate file of a connection (native dialog); null when cancelled. */
  dbPickCaFile(): Promise<string | null>;
  /** Saves an exported result where the user picks in the save dialog. */
  dbExport(name: string, text: string): Promise<{ ok: boolean; path?: string; cancelled?: boolean }>;
  /** Notes (1.0.7): pasted images kept in the data folder (resolves to the image name, null when refused) and a note saved as a file. */
  notes: {
    saveImage(bytes: Uint8Array, mime: string): Promise<string | null>;
    /** The image as a data URL, null when it is gone or the name is not one the app gave. */
    readImage(name: string): Promise<string | null>;
    exportFile(name: string, text: string, kind?: 'conversation'): Promise<{ ok: boolean; path?: string; cancelled?: boolean }>;
  };
  /** The local pane of the SFTP view: any folder, drives, home, new folder, rename, trash, show in Explorer/Finder. */
  localFs: LocalFilesApi;
  /** The command history of SSH hosts for the terminal autocomplete (kept by main on this computer only). */
  sshHistory: SshHistoryApi;
  /**
   * An OS notification; a click shows the window and `cellId`, or opens the chat thread `threadId`. 1.0.9: `actions` 'answer' (with the cell's permission `token`)
   * offers Zezwól / Odmów / Pokaż, 'show' only Pokaż (when the setting is on). 1.3.0: `event`, `cells` and `threads` say what it is about, for the island on
   * the desktop, which may tell it instead.
   */
  notify(n: { title: string; body: string; cellId: string; threadId?: string; actions?: 'answer' | 'show'; token?: string; event?: AlertEventId; cells?: string[]; threads?: string[] }): void;
  /** 1.0.9: an answer from a notification could not be typed (the cell changed): show the window and the cell instead. */
  showCell(cellId: string): void;
  /** 1.1.1: shows a sample limit warning (the "Test" button of the limit warnings). */
  testLimitAlert(): void;
  /** 1.0.9: an agent needs the user: flash this window's taskbar button / bounce the Dock icon if the window is not focused. */
  flashAttention(): void;
  /** 1.1.1: one prompt to several agent cells: probe or send; each cell's window decides and answers (main/agentPrompt.ts). */
  agentPrompt(req: AgentPromptRequest): Promise<Record<string, AgentPromptOutcome>>;
  /** The answer of this window to an `agents:prompt:run` request for its own cells. */
  agentPromptDone(requestId: string, answer: Record<string, AgentPromptOutcome>): void;
  openExternal(url: string): void;
  openPath(path: string): void;
  revealPath(path: string): void;
  openInEditor(path: string): void;
  /** The folder with everything unimux saves, in Explorer / Finder. */
  openDataFolder(): void;
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): void;
  /** A copied private key: main clears the clipboard after a minute (or on quit) if it still holds this text. False when refused. */
  clipboardWriteSecret(text: string): Promise<boolean>;
  /** Startup timing (startup.log): the logo of the start screen is drawn, or the app without one (the window comes up), the
   * renderer finished booting or showed the first terminal output. */
  startupMark(name: 'logo' | 'app-drawn' | 'renderer-boot' | 'keyboard-ready' | 'first-output'): void;
  /** An error of the renderer for main's crash.log (rate-limited and cut there). `kind`: lowercase letters and dashes. */
  reportError(kind: string, message: string, stack?: string): void;
  windowsBuild: number;
  getUpdate(): Promise<UpdateState & { currentVersion: string }>;
  checkUpdates(): Promise<void>;
  installUpdate(): void;
  /** 1.1.2: an account swap or login in progress (the update question waits for it). */
  updateBusy(): Promise<{ swap: boolean; login: boolean; chat: ChatWork }>;
  openReleases(): void;
  getChangelog(force?: boolean): Promise<ChangelogResult>;
  /** What is known without asking GitHub: at once, maybe nothing. */
  savedChangelog(): Promise<ChangelogResult>;
  getUsage(): Promise<UsageState>;
  refreshUsage(): Promise<UsageState>;
  /** `error: 'backup'` names the outgoing main account in `email`; `readOnly`: accounts.json cannot be read safely (no Claude login starts). */
  startLogin(request: LoginRequest): Promise<{ ok: true; sessionId: string; ptyId: string } | { ok: false; error: string; email?: string }>;
  cancelLogin(sessionId: string): void;
  /** `readOnly`: accounts.json cannot be read safely, nothing was removed. */
  removeAccount(id: string): Promise<{ ok: boolean; error?: 'busy' | 'pending' | 'readOnly' | 'live' }>;
  makeMainAccount(id: string): Promise<SwapResult>;
  /** "Renew this copy in unimux": a saved copy cswap also lists becomes the app's own login (validated in the main process). */
  adoptAccountCopy(id: string): Promise<AdoptCopyResult>;
  /** True while an interrupted swap is unresolved (swaps are blocked). Also pushed on the 'accounts:swapPending' channel. */
  swapPending(): Promise<boolean>;
  /** `locked`: the recovery of an interrupted activation waits for Claude Code's locks and is retried automatically. */
  clearSwapPending(): Promise<{ ok: boolean; error?: 'locked' }>;
  /** Hides a notice about the saved accounts (the state is pushed again on 'usage:state'). */
  dismissAccountNotice(id: string): Promise<void>;
  /**
   * 1.1.2: make the saved account with the most room the main one, or the account `to` (an e-mail); never one over a
   * threshold of the automatic switch (`noTarget`: none can take over).
   */
  switchToBest(provider: 'claude' | 'codex', to?: string): Promise<SwapResult>;
  /** 1.3.1: an account of this group (the default one just chosen) takes over now, when the one in use is not of it. */
  useAccountGroup(provider: 'claude' | 'codex', group: string): Promise<SwapResult>;
  /** 1.1.2: "Switch to X" of the offer in the limits panel, and hiding it. */
  acceptSwitchOffer(): Promise<SwapResult>;
  dismissSwitchOffer(): Promise<void>;
  /** 1.1.2: saved Codex accounts (id without the `codex:` prefix). */
  makeMainCodexAccount(id: string): Promise<SwapResult>;
  removeCodexAccount(id: string): Promise<{ ok: boolean; error?: 'busy' | 'readOnly' }>;
  /**
   * 1.2.0 (Tauri on Windows, W1): the caption buttons the page draws in a window without a system title bar (1.1.4 had
   * Electron's native overlay, which the Electron build keeps; it never calls these).
   */
  windowControls: {
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
    isMaximized(): Promise<boolean>;
    /** 1.3.0: what 'window:shown' said last, for a page that starts and heard nothing yet. */
    isShown(): Promise<boolean>;
    /** Full screen on or off (View menu). */
    toggleFullscreen(): void;
    /** The zoom of the whole page (View menu), 1 = 100 percent; main keeps it within 50-300 percent. */
    setZoom(factor: number): void;
    /**
     * Where the page draws the buttons, in client pixels (null: none), and their accessible names (through tr()). The native
     * side lays its hit-test windows out itself; the rects are its cross-check, the names its window text.
     */
    setCaptionArea(area: CaptionArea | null, labels?: CaptionLabels): void;
  };
  /** 1.0.6: tabs in their own window (main/detachedWindows.ts). Documents are FileDocument objects of the renderer. */
  detach: {
    /** From the main window: the tab goes to a new window (on another display when there is one). */
    open(target: DetachedTarget, docs?: unknown[]): Promise<DetachResult>;
    /** From the main window, at the end of a tab drag: a new window under the cursor, unless it is over the main window. */
    dropOutside(target: DetachedTarget, docs?: unknown[]): Promise<DetachResult>;
    /** In a detached window: the documents handed over for it (once). */
    take(): Promise<unknown[]>;
    /** In a detached window: back into the main window (`overMain`: only when the cursor is over it). */
    attach(docs?: unknown[], overMain?: boolean): Promise<boolean>;
    /** In a detached window: its tab was closed there; the window goes and nothing returns. */
    dismiss(): Promise<boolean>;
    /** From the main window: asks a detached window to give its tab back. */
    requestAttach(id: string): void;
    focus(id: string): void;
    /** 1.0.8, in a detached window: its unsaved database work (null: none), counted by the main window's quit question. */
    work(work: DetachedWork | null): void;
    /** 1.0.8, in the main window: what the detached windows reported (after a reload). */
    works(): Promise<Array<{ id: string; work: DetachedWork }>>;
    /** 1.0.8, in a detached window: a new database or Redis tab opens in the main window. */
    openInMain(request: OpenInMain): void;
    /** 1.0.8, in a closing detached window: it needs longer to give its tab back (a question is open); main waits. */
    stay(): void;
    /** 1.0.9, from any window: what one of its cells waits for (null: nothing any more); main passes a detached window's on. */
    wait(cellId: string, mark: WaitMark | null): void;
    /** 1.0.9: the waits main kept (the main window: every cell's; a detached window: its own cells'). */
    waits(): Promise<Array<{ cellId: string; mark: WaitMark }>>;
    /** 1.0.9, in a detached window: "next / previous waiting cell" (the main window picks the cell). */
    waitStep(dir: 1 | -1): void;
    /** 1.0.9, from the main window: shows a cell in whichever window has it (that window comes up and focuses it). */
    revealCell(cellId: string): void;
  };
  /** In a detached window: it is being closed, its tab goes back (detach.attach). */
  on(channel: 'detach:closing', cb: () => void): () => void;
  /** In the main window: a detached tab came back (its running cells, or its documents). */
  on(channel: 'detach:returned', cb: (back: { id: string; target: DetachedTarget; docs: unknown[]; alive: string[] }) => void): () => void;
  /** In the main window: the status of a cell shown in a detached window. */
  on(channel: 'detach:status', cb: (cellId: string, status: CellStatus) => void): () => void;
  /** 1.0.8, in the main window: a detached window's unsaved database work changed (null: none or gone). */
  on(channel: 'detach:work', cb: (id: string, work: DetachedWork | null) => void): () => void;
  /** 1.0.8, in the main window: a detached window opens a tab here. */
  on(channel: 'detach:openInMain', cb: (request: OpenInMain) => void): () => void;
  /** 1.0.9, in the main window: what a cell of a detached window waits for (null: nothing any more). */
  on(channel: 'detach:wait', cb: (cellId: string, mark: WaitMark | null) => void): () => void;
  /** 1.0.9, in the main window: "next / previous waiting cell" was pressed in a detached window. */
  on(channel: 'waiting:step', cb: (dir: 1 | -1) => void): () => void;
  on(channel: 'auth:state', cb: (state: LoginState) => void): () => void;
  on(channel: 'install:state', cb: (state: InstallState) => void): () => void;
  on(channel: 'cli:changed', cb: (status: CliStatusMap) => void): () => void;
  /** False while the main window is minimized or hidden (the page itself always counts as visible: no background throttling). */
  on(channel: 'window:shown', cb: (shown: boolean) => void): () => void;
  /** 1.2.0 (W1): this window was maximized or restored. */
  on(channel: 'window:maximized', cb: (maximized: boolean) => void): () => void;
  /** 1.2.0 (W1, Windows): the pointer over the caption buttons (hovered / held button), from the native hit-test window. */
  on(channel: 'window:caption', cb: (state: CaptionPointer) => void): () => void;
  /** `withPrompt`: the CLI was started with its prompt on the command line. */
  on(channel: 'cell:restarted', cb: (cellId: string, withPrompt?: boolean) => void): () => void;
  /** 1.3.0: unimux stopped the terminal of a cell that stays in its grid (a killed terminal sends no exit of its own). */
  on(channel: 'cell:stopped', cb: (cellId: string) => void): () => void;
  on(channel: 'cell:hook', cb: (cellId: string, event: HookEvent, info?: HookInfo) => void): () => void;
  on(channel: 'cell:session', cb: (cellId: string, session: CellSession) => void): () => void;
  on(channel: 'cell:context', cb: (cellId: string, usage: ContextUsage | null) => void): () => void;
  on(channel: 'cell:spawnError', cb: (cellId: string, message: string) => void): () => void;
  /** Notices of the app wait (e.g. Claude http hooks found blocked): take them with takeNotices. */
  on(channel: 'app:notice', cb: () => void): () => void;
  /** New files from the OS wait to be opened: take them with takeOpenFiles (main window only). */
  on(channel: 'app:open-files', cb: () => void): () => void;
  on(channel: 'focus-cell', cb: (cellId: string) => void): () => void;
  /** 1.1.1: probe or send a prompt to cells this window holds; answer with agentPromptDone. */
  on(channel: 'agents:prompt:run', cb: (requestId: string, req: AgentPromptRequest) => void): () => void;
  on(channel: 'notify:answer', cb: (cellId: string, token: string, answer: 'allow' | 'deny', command?: string) => void): () => void;
  /** A notification about a thread, a routine or a workflow was clicked: open it. */
  on(channel: 'notify:open', cb: (target: NoticeTarget) => void): () => void;
  on(channel: 'ptyhost:crashed', cb: (resumesConversation: boolean) => void): () => void;
  /** The Pty Host crashed too often and is not restarted until the user asks for it (cells show why they do not start). */
  on(channel: 'ptyhost:fatal', cb: () => void): () => void;
  on(channel: 'ssh:session', cb: (state: SshSessionState) => void): () => void;
  on(channel: 'ssh:prompt', cb: (cellId: string, prompt: SshPrompt | null) => void): () => void;
  on(channel: 'ssh:vault:changed', cb: (info: SshVaultInfo) => void): () => void;
  on(channel: 'sftp:session', cb: (state: SftpSessionState) => void): () => void;
  on(channel: 'sftp:prompt', cb: (sessionId: string, prompt: SshPrompt | null) => void): () => void;
  /** The SFTP Host restarted: every SFTP session ended and unfinished transfers are lost (failUnfinished). */
  on(channel: 'sftp:hostCrashed', cb: () => void): () => void;
  on(channel: 'db:session', cb: (state: DbSessionState) => void): () => void;
  on(channel: 'db:prompt', cb: (sessionId: string, prompt: DbPrompt | null) => void): () => void;
  /** The DB Host restarted: every DB session ended (each one also got a 'db:session' with error 'dbHostCrashed'). */
  on(channel: 'db:hostCrashed', cb: () => void): () => void;
  on(channel: 'db:vault:changed', cb: (info: DbVaultInfo) => void): () => void;
  on(channel: 'app:before-quit', cb: () => void): () => void;
  /** The user closes the window or quits while something goes on: the renderer asks and answers with answerQuit. null: it is
   *  decided already, and an open question goes. */
  on(channel: 'app:confirm-quit', cb: (chat: ChatWork | null, about: CloseQuestion | null) => void): () => void;
  on(channel: 'update:state', cb: (s: UpdateState) => void): () => void;
  on(channel: 'usage:state', cb: (state: UsageState) => void): () => void;
  /** A limit warning or a switch notice was clicked (1.1.1): show the AI account limits of the provider it is about. */
  on(channel: 'usage:open', cb: (provider?: ProviderId) => void): () => void;
  on(channel: 'accounts:swapPending', cb: (pending: boolean) => void): () => void;
  on(channel: 'state:changed', cb: (change: StateChange) => void): () => void;
  /** The state could not be written to the disk (after every try), or it is saved again. */
  on(channel: 'state:unsaved', cb: (isUnsaved: boolean) => void): () => void;
  on(channel: 'fs:progress', cb: (progress: FileOpProgress) => void): () => void;
  on(channel: 'automation:start-cells', cb: (cellIds: string[]) => void): () => void;
  /** Pushed when the MCP server info changes (tokens issued or revoked, an agent connected, the server started). */
  on(channel: 'mcp:info', cb: (info: McpInfo) => void): () => void;
  /** Pushed when an agent's runtime status changes: every known cell's status. */
  on(channel: 'automation:statuses', cb: (statuses: Record<string, AgentRuntimeStatus>) => void): () => void;
  /** 1.2.8 (main window): an agent's app action to run with the UI's own functions; answer with mcpApp.done. */
  on(channel: 'mcp:app-action', cb: (request: McpAppRequest) => void): () => void;
  /** 1.2.8 (main window): an agent asks to be allowed an action; answer with mcpApp.answerConfirm. */
  on(channel: 'mcp:confirm', cb: (request: McpConfirmRequest) => void): () => void;
  /** 1.2.8 (main window): an agent's action needs a password or a host key decision; answer with mcpApp.answerSecret. */
  on(channel: 'mcp:secret', cb: (request: McpSecretRequest) => void): () => void;

  // ---- app (1.3.0) ----
  /** The development feature switches of this run (the defaults, plus MC_FEATURES in builds with the overrides). */
  features(): Promise<FeatureFlags>;

  // ---- providers (1.3.0) ----
  /**
   * The `providers:` domain (`ProvidersApi` in src/shared/providers.ts). The methods arrive task by task; each one is listed
   * here once its channel is registered, until the whole `ProvidersApi` is wired.
   */
  providers: {
    /** Every provider the page shows, with its cached status: built-ins in registry order, custom providers, endpoints. */
    list(): Promise<ProviderView[]>;
    /**
     * The newest published versions known now (of `id`, else of every enabled provider). Versions older than 6 hours, or all
     * asked for with `force`, are looked up in the background; `providers:versions` follows when one changed.
     */
    latest(id?: ProviderId, force?: boolean): Promise<Record<ProviderId, LatestVersion>>;
    /** Updates the CLI in the install terminal; `running`: its sessions must be stopped first. */
    update(id: ProviderId): Promise<InstallStartResult>;
    /**
     * Updates every enabled provider that has an update, one at a time; providers of the same program (OpenCode and its
     * endpoints) count once. `skipped`: left out because sessions hold their program.
     */
    updateAll(): Promise<{ queued: ProviderId[]; skipped: ProviderId[] }>;
    /**
     * Starts sign-in method `methodIndex` (the order of `providerSignInMethods`): a terminal (`ptyId`) or without one
     * (`headless`); `providers:signin` tells how it goes on. Errors: `accounts` (the account windows of Claude and Codex),
     * `apiKey` (save the key with `setSecret`), `notInstalled`, `unavailable`, `unsupported`, `spawn`, `invalid`.
     */
    signIn(id: ProviderId, methodIndex: number): Promise<ProviderSignInStart>;
    /** Ends a sign-in that still runs (its terminal too). */
    cancelSignIn(sessionId: string): void;
    /** Signs the provider's CLI out; one without a sign-out command forgets its stored API key. */
    signOut(id: ProviderId): Promise<{ ok: boolean; error?: string }>;
    /** The text of "Copy diagnostics": no secret values, the home folder as `~`. */
    diagnostics(id: ProviderId): Promise<string>;
    /** The CLI versions known to be broken. */
    blocklist(): Promise<BlockEntry[]>;
    /** 1.3.0: the built-in providers whose program lies on this disk, on or off; nothing is started to find out. */
    onDisk(): Promise<ProviderId[]>;
    /** Saves (`value` a string) or removes (`null`) a secret env variable of the provider in the encrypted vault. */
    setSecret(id: ProviderId, name: string, value: string | null): Promise<{ ok: boolean; error?: 'reserved' | 'vault' }>;
    /** The names of the provider's secrets (never the values). */
    secretNames(id: ProviderId): Promise<string[]>;
  };
  /** The newest published versions changed (the full map). */
  on(channel: 'providers:versions', cb: (latest: Record<ProviderId, LatestVersion>) => void): () => void;
  /** A provider queued by `updateAll` could not start its update when its turn came. */
  on(channel: 'providers:updateSkipped', cb: (skip: ProviderUpdateSkip) => void): () => void;
  /** A provider sign-in moved on (browser opened, done, failed, timed out). */
  on(channel: 'providers:signin', cb: (state: ProviderSignInState) => void): () => void;

  // ---- ledger (1.3.0) ----
  /** The usage ledger (Usage page, cell cost): tokens and costs from the transcripts, prices and plans. */
  ledger: LedgerApi;
  /** The ledger got records (at most once per 15 s): the sessions and threads whose cost changed. */
  on(channel: 'ledger:changed', cb: (change: LedgerChange) => void): () => void;

  // ---- chat (1.3.0) ----
  /** Agent mode: threads with provider CLIs; their events arrive on the 'mc:chat-port' MessagePort (ChatWireBatch). */
  chat: ChatApi;
  /** Threads changed or are gone (at most once per 100 ms). */
  on(channel: 'chat:threads', cb: (change: ThreadsChange) => void): () => void;
  /** The models of a provider changed (`chat.models`). */
  on(channel: 'chat:models', cb: (change: { provider: ProviderId }) => void): () => void;
  /** A provider reported its limits. */
  on(channel: 'chat:limits', cb: (provider: ProviderId, windows: LimitWindow[]) => void): () => void;
  /** The requests of a conductor channel changed; read them again with `chat.channels.requests`. */
  on(channel: 'chat:conductor', cb: (channelId: string) => void): () => void;
  /** Pictures or files of a chat were removed, or one of them came back; read them again with `chat.media.removed`. */
  on(channel: 'chat:mediaRemoved', cb: (threadId: string) => void): () => void;
  /** The pins or reactions of a thread changed: all of them. */
  on(channel: 'chat:marksChanged', cb: (change: MarksChange) => void): () => void;
  /** A message was deleted for good; a window that shows it takes it out. */
  on(channel: 'chat:messageDeleted', cb: (gone: { threadId: string; itemId: string }) => void): () => void;

  // ---- agent files (1.3.1) ----
  /** The page Files: the pictures and files of all chats, and the folders the user sorts them into. */
  agentFiles: AgentFilesApi;
  /** The list or its folders changed; read them again with `agentFiles.list` and `agentFiles.folders`. */
  on(channel: 'agentFiles:changed', cb: () => void): () => void;

  // ---- dashboard (1.3.0) ----
  /** The Dashboard page: cards and pages that agents build. */
  dashboard: DashboardApi;
  /** The dashboard changed (to this revision); read it again with `dashboard.get`. */
  on(channel: 'dashboard:changed', cb: (revision: number) => void): () => void;
  /** A script needs the user's consent, or a question about one is over (`done`). */
  on(channel: 'dashboard:consent', cb: (request: ConsentRequest) => void): () => void;

  // ---- routines (1.3.0) ----
  /** The schedule: routines, their next runs and their history. */
  routines: RoutinesApi;
  /** A routine, one of its runs or a workflow changed; read them again with `routines.list` or `workflows.list`. `made`: a chat
   *  made a new one. */
  on(channel: 'routines:changed', cb: (made?: AutomationMade) => void): () => void;
  /** Workflows: lists of steps, and their runs. */
  workflows: WorkflowsApi;
  /** A run began or changed. */
  on(channel: 'workflows:run', cb: (run: WorkflowRunState) => void): () => void;
  /** Waits: agents that a command from outside wakes. */
  waits: WaitsApi;
  /** A wait was made or ended; read them again with `waits.list`. */
  on(channel: 'waits:changed', cb: () => void): () => void;

  // ---- catalog (1.3.0) ----
  /** The agent definitions: files of the unimux folder, the user's Claude folder and the projects, and the built-in agents. */
  catalog: CatalogApi;
  /** Agent definitions may have changed (also outside unimux); read them again with `catalog.list`. */
  on(channel: 'catalog:changed', cb: () => void): () => void;
  /** The skills of the user's Claude folder and of the projects, and their copies for the other CLIs. */
  skills: SkillsApi;
  /** Skills may have changed (also outside unimux); read them again with `skills.list`. */
  on(channel: 'skills:changed', cb: () => void): () => void;

  // ---- mcpServers (1.3.0) ----
  /** The user's own MCP servers: test, import and secrets. */
  mcpServers: McpServersApi;

  // ---- control of programs (1.3.0) ----
  /** An agent uses a program of this computer (unimux-app src/control). */
  control: ControlApi;

  // ---- browser (1.3.1) ----
  /** The browser beside a chat (unimux-app src/browser). Only the main window has it, and only it hears of it. */
  browser: BrowserApi;
  /** Everything as it is now, at most 10 times a second. A browser that was closed has no tabs. */
  on(channel: 'browser:changed', cb: (view: BrowserView) => void): () => void;
  /** Tab left the page at its end; `back`: at its beginning. */
  on(channel: 'browser:focusOut', cb: (threadId: string, back: boolean) => void): () => void;
  /** The user pressed a shortcut of the app in the page. This window has the keyboard again. */
  on(channel: 'browser:shortcut', cb: (threadId: string, keys: BrowserKeys) => void): () => void;

  // ---- desk (1.3.0) ----
  /** What the small chat on the desktop reads and opens. */
  desk: DeskApi;
  /** Only to the small chat, in place of `state:changed`. */
  on(channel: 'desk:chatState', cb: (state: DeskChatState) => void): () => void;
  /** The small chat is to show this now. */
  on(channel: 'desk:chatOpen', cb: (target: DeskChatTarget, at: DeskChatHost, pinned: boolean, asked: number, quick: boolean) => void): () => void;
  /** The chat the user has in front of them in the small window, or null; only the main window hears it. */
  on(channel: 'desk:watching', cb: (threadId: string | null) => void): () => void;
  /** Another program has the key of the quick question now, or has it no more (`desk.isQuickKeyTaken`). */
  on(channel: 'desk:quickKey', cb: (isTaken: boolean) => void): () => void;
  /** Something waits for the main window (`desk.takeHandover`). */
  on(channel: 'desk:handover', cb: () => void): () => void;
  /** What the user chose for this computer (`<data>/desk.json`). */
  behaviour: BehaviourApi;
  /** Something of it changed: everything as it is now. */
  on(channel: 'behaviour:changed', cb: (behaviour: Behaviour) => void): () => void;
  /** What the system keeps: the start with the system, the battery, the restart. Answered with the part that brings them. */
  computer: ComputerApi;

  // ---- voice (1.3.0) ----
  /** Dictation and the spoken conversation (unimux-app src/voice). */
  voice: VoiceApi;
  /** At most 5 times a second. */
  on(channel: 'voice:status', cb: (status: VoiceStatus) => void): () => void;
  /** The global key of the conversation; only to the window of the session. */
  on(channel: 'voice:key', cb: (down: boolean) => void): () => void;
  /** `hidden`: the window of the session is not on the screen any more. */
  on(channel: 'voice:ended', cb: (session: number, why: 'engine' | 'hidden') => void): () => void;

  // ---- screen (1.3.0) ----
  /** The user marks a part of the screen; only after a click of theirs. */
  takeScreen(): Promise<ScreenTaken>;
  /** Only for the page over a display. */
  screen: ScreenApi;
}

declare global {
  interface Window {
    mc: McApi;
  }
}
