import type { DelegationSettings } from './delegation';
import type { DetachedWindow } from './detached';
import type { GridLayout } from './layout';
import type { Language } from './languages';
import type { AlertSettings } from './alerts';
import type { AutoSwitchSettings } from './autoSwitch';
import type { UpdateMode } from './updateMode';
import type { AgentRole, AutomationState } from './automation';
import type { BackgroundLoadMode } from './backgroundLoad';
import type { Overrides as ShortcutOverrides } from './shortcuts';
import type { SshCellRef, SshHost } from './ssh';
import type { SshIdentity } from './sshIdentity';
import type { SshThemeId } from './sshThemes';
import type { SshBarItem } from './sshBar';
import type { SftpPlaces } from './sftpView';
import type { DbConnection } from './db';
import type { StripScope } from './workspaceOrder';
import type { PromptQueue } from './promptQueue';
import type { CustomProvider, EndpointProvider, ProviderId, ProviderPrefs } from './providers';
import type { AppMode } from './appMode';
import type { RailPins } from './sidebarPanels';
import type { AgentModeSettings } from './chat';
import type { UsagePlans } from './usageLedger';
import type { Appearance } from './appearance';
import type { VoiceSettings } from './voice';
import type { BrowserSearch } from './browserAddress';
import type { McpServerDef } from './mcpServers';

/** 1.3.0: any provider id (an id this build does not know is kept verbatim and starts a shell) or a plain shell. */
export type CliKind = ProviderId | 'shell';
/** A forced path format of a shell cell: Claude (@path), Codex (plain path) or the quoted shell form. */
export type PathMode = 'claude' | 'codex' | 'shell';

export interface Profile {
  id: string;
  name: string;
  cli: CliKind;
  /** Extra CLI arguments, typed verbatim using the selected shell's syntax. */
  args: string;
  color: string;
}

export interface CellSession {
  cli: ProviderId;
  id: string;
  /** Explicitly chosen by the user; transcript timestamp guesses cannot authorize delivery. */
  confirmed?: boolean;
}

export interface Worktree {
  path: string;
  /** '' when unknown (an adopted worktree on a detached HEAD). */
  branch: string;
  /** A worktree the cell joined (a resumed conversation), not one unimux created for it: its branch is never deleted. */
  adopted?: boolean;
}

/** What removing a worktree would lose (src/main/worktree.ts inspectWorktree). */
export interface WorktreeInspection {
  /** The folder is still on disk. */
  exists: boolean;
  /** Files with uncommitted changes, untracked ones included (ignored ones are in `ignored`). */
  dirty: number;
  /** Commits of the worktree branch that the project's current HEAD cannot reach. */
  unmerged: number;
  /** Commits reachable from the worktree's HEAD but from no branch, remote or tag (a detached HEAD). */
  detached: number;
  /** The project's current branch (the base of `unmerged`), "HEAD" when detached. */
  base: string;
  /** The worktree's HEAD and the branch tip (commit ids, '' when none): a confirmed removal checks they did not move. */
  head: string;
  tip: string;
  /** Files and folders git ignores that no build makes again, or that hold a repository; the names of the first few. */
  ignored: number;
  ignoredNames: string[];
  /** Commits of its submodules that no remote has. */
  submoduleCommits: number;
  /** Other worktrees inside this one: main does not remove it before them. */
  worktrees: string[];
}

export type WorktreeInspectResult = { ok: true; inspection: WorktreeInspection } | { ok: false; error: string };

/** 'unsafe': work would be lost and the removal was not forced (nothing removed); 'branch': the worktree is gone, its branch stayed; 'folder': only its folder stayed. */
export type WorktreeRemoveResult = { ok: true } | { ok: false; code: 'unsafe' | 'failed' | 'branch' | 'folder'; error: string; inspection?: WorktreeInspection };

export interface Cell {
  id: string;
  profileId: string;
  role?: AgentRole;
  model?: string;
  /** User-given label; without it the header shows the conversation title. */
  name?: string;
  /** 1.3.1: what the user wrote about it ("what is this agent for"). Only the user changes it: no tool of an agent has it. */
  note?: string;
  /** Accent color of the cell (header tint + border). */
  color?: string;
  /** Sent to the agent as its first prompt on the next new-conversation start, then cleared. */
  startupPrompt?: string;
  worktree?: Worktree;
  /** 1.1.1: the absolute folder the cell starts in when it has no worktree (from a grid template or the grid dialog); absent = the project folder. */
  dir?: string;
  session?: CellSession;
  fontSize?: number;
  /** The user muted this cell's alerts (notification and sound); its status is still shown. */
  muted?: boolean;
  /** Format of paths inserted into a shell cell (drop from the Files tree, "Add to conversation"); absent = detect the agent running in it. */
  pathMode?: PathMode;
  /** Present = an SSH cell: a session to this saved host instead of a local shell (the profile is a shell profile). */
  ssh?: SshCellRef;
  /** 1.0.7: the SSH status bar is hidden in this cell (its right-click menu); Settings > SSH shows it again. */
  sshBarHidden?: true;
  /**
   * 1.0.7: the shell the cell's terminal was started with (Settings > Terminal at the time). The built-in shell profile is
   * named after it until the cell restarts, so changing the setting does not rename running cells. Dropped on load.
   */
  shell?: ShellKind;
  /** 1.0.9: prompts waiting to be sent when the agent finishes its turn (shared/promptQueue.ts); absent when none waits. */
  promptQueue?: PromptQueue;
  /** 1.3.0: the catalog agent the cell's CLI starts as (`unimux:<name>` and so on, shared/catalog.ts). */
  agentRef?: string;
  /** 1.3.1: the group of accounts the cell works with (shared/accountGroups.ts); absent: the one of its agent, else the default. */
  accountGroup?: string;
  /** 1.3.0: "Stop all agents" came before the cell's terminal started, so only the user starts it. The Rust side sets and removes it. */
  heldBack?: true;
  /**
   * 1.3.0: the ID of the cell whose agent started this one with something to do; the cell that leads them holds its own. Such a
   * lead has only its own agents, and a cell that an agent started never leads. The Rust side sets it; a role the user picks
   * removes it.
   */
  team?: string;
}

export interface Tab {
  id: string;
  color?: string;
  name: string;
  layout: GridLayout;
  cells: Cell[];
}

export interface ArchivedTab extends Tab {
  closedAt: number;
}

export type ProjectIcon = { kind: 'emoji'; value: string } | { kind: 'image'; dataUrl: string };

export interface Project {
  id: string;
  name: string;
  path: string;
  color: string;
  icon?: ProjectIcon;
  tabs: Tab[];
  archive: ArchivedTab[];
  activeTabId: string | null;
}

/** A named group of projects in the Projects panel (one level deep). */
export interface ProjectFolder {
  id: string;
  name: string;
  /** Folded in the panel (kept across restarts). */
  collapsed: boolean;
  /** Its projects in panel order. */
  projectIds: string[];
}

export interface PresetCell {
  color?: string;
  profileId: string;
  role?: AgentRole;
  model?: string;
  worktree: boolean;
  name?: string;
  prompt?: string;
  /** The cell connects to this saved host when the preset is opened (a deleted host gives a local shell). */
  sshHostId?: string;
  /**
   * 1.1.1: the folder the cell starts in: relative to the project root with "/" when it was inside it, else absolute; absent = the
   * project root. A folder missing in the target project falls back to the root (shared/gridTemplates.ts).
   */
  dir?: string;
  /** 1.1.1: the cell starts with its alerts muted. */
  muted?: true;
}

/** A grid template (UI: "szablon"; 1.1.1). Stored as `presets` for MCP's save_preset / presetId; no sessions, no secrets. */
export interface Preset {
  id: string;
  name: string;
  layout: GridLayout;
  cells: PresetCell[];
  projectId?: string;
}

export interface Snippet {
  id: string;
  name: string;
  text: string;
  autoSend: boolean;
  icon?: string;
  color?: string;
  projectId?: string;
  /** Highlighting of the text (shared/codeLanguages.ts); absent = shell. */
  language?: string;
  /** The values last entered for its variables (shared/snippetVars.ts), offered again on the next send. */
  values?: Record<string, string>;
  /** 1.3.0: tags of the Library, as typed (no `#`); absent = none (shared/library.ts `cleanSnippetTags`). */
  tags?: string[];
  /** 1.3.0: pinned to the top of the Library; absent = not pinned. */
  pinned?: boolean;
  /** 1.3.0: last change in the Library (ms since the epoch); absent = unknown. */
  updatedAt?: number;
}

/** A note of the Notes panel (1.0.4): a small plain-text page; `projectId` keeps it to one project. */
export interface Note {
  id: string;
  name: string;
  text: string;
  projectId?: string;
  color?: string;
  /** Highlighting of the text (shared/codeLanguages.ts); absent = Markdown with highlighted code blocks. */
  language?: string;
  /** Pinned to the top of the list (1.0.7); absent = not pinned. */
  pinned?: boolean;
  /** Last change of the name or text (ms since the epoch); 0 when unknown. */
  updatedAt: number;
}

export type ShellKind ='pwsh' | 'powershell' | 'cmd' | 'zsh' | 'bash';

export interface Settings {
  /** null until the language is confirmed on first launch. */
  language: Language | null;
  fontSize: number;
  shell: ShellKind;
  lastProfileId: string;
  /** Startup update behaviour (see `UpdateMode`); replaces the former boolean `autoInstallUpdates`. */
  updateMode: UpdateMode;
  /** Show the docked "AI account limits" section in the sidebar. */
  showAiUsage: boolean;
  /** How often the limits are read, in minutes (1, 5 or 15). */
  usageIntervalMinutes: number;
  /** The docked section is folded to one line. */
  usageCollapsed: boolean;
  /** Notifications and sounds for the agent events (finished, needs you, error); replaces the retired `notifications` and `waitingSound*` keys. */
  alerts: AlertSettings;
  /** 1.1.2: switching the main Claude (and optionally Codex) account automatically at a limit (see shared/autoSwitch). */
  accountSwitch: AutoSwitchSettings;
  /** 1.2.6: send `continue` to a Claude session whose automatic continue stopped after a login change (shared/loginResume.ts); only `false` turns it off. */
  resumeAfterLoginChange?: boolean;
  /** Which grids start in the background after launch (see shared/backgroundLoad.ts). */
  backgroundLoad: BackgroundLoadMode;
  /** Keyboard shortcuts the user changed: action id to combo (`Ctrl+Shift+E`), or null when the shortcut is switched off (see shared/shortcuts.ts). */
  shortcuts: ShortcutOverrides;
  /** 1.3.0: a copy of the `mode.toggle` override, which 1.2.8 drops from `shortcuts` (shared/shortcuts.ts `shortcutSettings`); absent = its default. */
  modeToggleKey?: string | null;
  /** Ask before closing a grid, a cell or the app while a Claude or Codex cell is working ("do not ask again" turns it off). */
  confirmCloseWorking: boolean;
  /** 1.2.5: hosts (with port) whose terminal links open without asking ("Nie pytaj więcej o ten adres"; shared/linkTrust.ts). */
  trustedLinkHosts?: string[];
  /** Lines of history each terminal keeps (one of SCROLLBACK_CHOICES, shared/terminalLimits.ts). */
  scrollbackLines: number;
  /** 1.3.1: text selected with the mouse in a terminal is copied at once; only `false` turns it off. */
  copyOnSelect?: boolean;
  /** Colour theme of SSH terminals (Settings > SSH); a host may choose its own (shared/sshThemes.ts). */
  sshTheme: SshThemeId;
  /** Command suggestions in SSH terminals and the host command history behind them; only `false` turns them off. */
  sshAutocomplete?: boolean;
  /** Path completion from the server in SSH terminals (1.0.6, remotePaths.ts); only `false` turns it off. */
  sshPathComplete?: boolean;
  /** 1.0.6: SSH cells connected when the app closed connect again at start, into the folder they were in. Off by default. */
  sshRestoreSessions?: boolean;
  /** 1.0.7: the status bar under connected SSH terminals (sshBar.ts); only `false` turns it off. */
  sshStatusBar?: boolean;
  /** 1.0.7: the items of the SSH status bar the user chose (sshBar.ts, `barChoice`); absent: the default ones. */
  sshStatusBarItems?: Partial<Record<SshBarItem, boolean>>;
  /** The top strip shows the tabs of every project ('all', 1.0.0) or only of the active project (shared/workspaceOrder.ts). */
  stripScope: StripScope;
  /** 1.0.9: optional panels of the rail of 1.2.8 switched on (`true`); absent = off. 1.3.0 keeps the switches for it (shared/sidebarPanels.ts). */
  sidePanels?: Partial<Record<'monitor' | 'waiting', boolean>>;
  /** 1.1.4: how a coordinator delegates and how many agents it uses at once (Settings > Agenci, shared/delegation.ts). */
  delegation: DelegationSettings;
  /** 1.2.8: Claude Code and Codex cells get the unimux MCP app tools, also without a role (Settings > Agenci); applies at the agent's next start. */
  agentTools: boolean;
  /** 1.2.8: an agent's app action that removes, pushes or writes to a server waits for the user's Allow in unimux (writing queries and installing a key always do). */
  agentToolsConfirm: boolean;
  /** 1.2.8: PostgreSQL functions whose call makes an agent's `query` ask first, on top of the built-in list (shared/sqlAskFunctions.ts): bare lower-case names, `name*` a prefix. */
  agentSqlAskFunctions: string[];
  /** 1.3.0: the workspace the main area shows, the CLI grid or the Agent chat (shared/appMode.ts); 'cli' while Agent mode is off. */
  appMode: AppMode;
  /** 1.3.0: the choice of the first start was made, or the user went to Agent mode without it (shell/firstStart.ts); written only when true (absent = false). Earlier 1.3.0 builds had a card about Agent mode, hence the name. */
  agentModeIntroDismissed?: boolean;
  /** 1.3.0: the rail pages the user pinned or unpinned per mode (shared/sidebarPanels.ts normalizeRailPins); absent = the defaults. */
  railPins?: RailPins;
  /** 1.3.0: per-provider settings (shared/providers.ts normalizeProviderPrefsMap); absent until the first change. */
  providers?: Record<ProviderId, ProviderPrefs>;
  /** 1.3.0: the provider of new grids and agents (shared/providers.ts normalizeDefaultProvider); absent = Claude. */
  defaultProvider?: ProviderId;
  /** 1.3.0: the model of new agents (normalizeDefaultModel); absent = the provider's own default. */
  defaultModel?: string;
  /** 1.3.0: the user's own provider commands, edited only in the settings form (normalizeCustomProviders). */
  customProviders?: CustomProvider[];
  /** 1.3.0: OpenAI or Anthropic compatible endpoints run through OpenCode (normalizeEndpoints). */
  endpoints?: EndpointProvider[];
  /** 1.3.0: Agent mode limits and open threads (shared/chat.ts normalizeAgentModeSettings); absent until the first change. */
  agentMode?: AgentModeSettings;
  /** 1.3.0: the one-time note about running Claude in Agent mode was accepted; written only when true (absent = false). */
  agentModeNoticeSeen?: boolean;
  /** 1.3.0: what each account's plan costs a month, keyed by account key (shared/usageLedger.ts normalizeUsagePlans); absent until the first one is set. */
  usagePlans?: UsagePlans;
  /** 1.3.0: cell gap and density (shared/appearance.ts normalizeAppearance); absent = the defaults. */
  appearance?: Appearance;
  /** 1.3.0: dictation and conversations (shared/voice.ts normalizeVoice); absent = the defaults. */
  voice?: VoiceSettings;
  /** 1.3.0: the user's own MCP servers, secrets by name only (shared/mcpServers.ts normalizeMcpServers); absent until the first one is added. */
  mcpServers?: McpServerDef[];
  /** 1.3.0: helper agents work in a git worktree of their own (shared/conductor.ts memberWorktreesOn); written only when false (absent = on). */
  memberWorktrees?: boolean;
  /** 1.3.1: agents may use programs of this computer, asking about every step; written only when true (absent = off). */
  computerUse?: boolean;
  /** 1.3.1: agents may use the browser beside a chat; written only when false (absent = on). */
  agentBrowser?: boolean;
  /** 1.3.1: where the address field of that browser searches (shared/browserAddress.ts); absent = DuckDuckGo. */
  browserSearch?: BrowserSearch;
  /** 1.3.0: no refresh script of the Dashboard runs (Settings > Pulpit); written only when true (absent = false). */
  dashboardScriptsPaused?: boolean;
  /** 1.3.0: routines run on their schedule without the user (shared/routines.ts); written only when true (absent = off). */
  routinesEnabled?: boolean;
  /** 1.3.1: the port of the webhooks on this computer (shared/routines.ts normalizeWebhookPort); absent = WEBHOOK_PORT. */
  webhookPort?: number;
}

export interface AppState {
  version: 1;
  automation: AutomationState;
  projects: Project[];
  /** Folders of the Projects panel (1.2.4, shared/projectFolders.ts); absent until the first folder. */
  projectFolders?: ProjectFolder[];
  /** The top-level order of the Projects panel: project and folder ids (1.2.4); absent until the first folder. */
  sidebarOrder?: string[];
  activeProjectId: string | null;
  profiles: Profile[];
  presets: Preset[];
  snippets: Snippet[];
  /** The notes of the Notes panel (1.0.4, shared/notes.ts); absent in older files. */
  notes: Note[];
  /** Saved SSH hosts (no secrets: those live in <data>/ssh/vault.json, owned by main). */
  sshHosts: SshHost[];
  /** Saved SSH identities (user name and key reference; their passwords live in the SSH vault). Absent in files before identities. */
  sshIdentities: SshIdentity[];
  /** The SFTP view's last local folder and last remote folder per host (0.9.8). */
  sftp: SftpPlaces;
  /**
   * The order of the top strip (1.0.0): grids of all projects and file tabs, as keys of
   * shared/workspaceOrder.ts. Absent until the per-project orders of 0.9.x are migrated.
   */
  workspaceOrder?: string[];
  /** Tabs in their own window (1.0.6, shared/detached.ts); written by main only. Absent when none is detached. */
  detachedWindows?: DetachedWindow[];
  /** Saved database connections (1.0.0; no secrets: passwords live in <data>/db/vault.json, owned by main). */
  dbConnections: DbConnection[];
  /** Colours of the connection folders (1.0.3, shared/db.ts normalizeDbGroupColors); a connection shows its folder's. */
  dbGroupColors: Record<string, string>;
  settings: Settings;
  sidebarCollapsed: boolean;
  /** 1.2.8's Snippets panel is open; since 1.3.0 always written `false` (the Library replaced it, see `libraryOpen`). */
  snippetsOpen: boolean;
  /**
   * 1.2.8's Notes panel is open; it shares the right column (and `snippetsWidth`) with the snippets. Since 1.3.0 written from
   * `libraryOpen`, so a downgrade opens the notes where the Library was open.
   */
  notesOpen: boolean;
  sidebarWidth: number;
  snippetsWidth: number;
  /** 1.3.0: the Library (notes and prompts, shared/library.ts) is open in the right column; `snippetsWidth` is its width. */
  libraryOpen: boolean;
}

export interface ProjectFileEntry {
  name: string;
  /** Relative to the project root, with forward slashes. */
  path: string;
  kind: 'directory' | 'file' | 'symlink';
}

export type ProjectDirectory =
  | { ok: true; entries: ProjectFileEntry[]; truncated: boolean }
  | { ok: false; error: string };

export type ProjectFilePreview =
  | { kind: 'text'; text: string; size: number; truncated: boolean }
  | { kind: 'image'; mime: string; dataUrl: string; size: number }
  /** A columnar file (Parquet) read by main: the first rows as display strings (null = NULL). */
  | { kind: 'table'; format: 'parquet'; columns: string[]; types: string[]; rows: (string | null)[][]; totalRows: number; size: number }
  | { kind: 'binary'; size: number }
  | { kind: 'error'; message: string };

export interface SessionInfo {
  cli: ProviderId;
  id: string;
  cwd: string;
  title: string;
  startedAt: number;
  updatedAt: number;
  /** Held in a worktree folder of the project (not the project folder): its branch (or folder name) and whether it still exists. */
  worktree?: { path: string; label: string; branch?: string; exists: boolean };
  /** 1.3.0: the catalog agent a chat thread ran it with; the cell goes on with it. */
  agentRef?: string;
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error' | 'unavailable';
  message?: string;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  version?: string;
  percent?: number;
  /** When the last successful check finished (ms since epoch) and the newest version GitHub reported. */
  checkedAt?: number;
  /** Builds without automatic installation (portable Windows, and a macOS app that cannot replace itself) link to downloads. */
  portable?: boolean;
  url?: string;
}
