import { create } from 'zustand';
import { changesOnlySettings, defaultState, repeatSettings } from '../../shared/state';
import type { AppMode } from '../../shared/appMode';
import type { CellStatus, StatusDetail } from '../../shared/status';
import type { AppState } from '../../shared/types';
import type { WaitMark } from '../../shared/waiting';
import type { StateSnapshot } from '../../shared/stateEdits';
import type { StateChange } from '../../shared/statePatch';
import { StateSync } from '../../shared/stateSync';
import { shareStructure } from '../../shared/structuralShare';
import { patchChanges } from '../../shared/renderEquality';
import type { McpInfo } from '../../shared/automation';
import type { LoginTarget } from '../../shared/accounts';
import type { CliId, CliStatusMap } from '../../shared/cliStatus';
import type { ProviderId } from '../../shared/providers';
import type { ConvExportSource } from '../../shared/convExport';
import { toast as showToast } from './ui/Toast';
import { tr } from './i18n';
import { sayNotSaved } from './notSaved';
import type { SettingsSectionId } from '../../shared/settingsPlaces';

/** What the install window does once the CLI is installed: the login it was opened for starts by itself. */
export interface InstallThen { provider: CliId; target: LoginTarget }

export type Modal =
  | { kind: 'grid'; projectId: string }
  | { kind: 'history'; projectId: string }
  | { kind: 'changelog' }
  /** Search across every Claude Code and Codex conversation (1.0.9). */
  | { kind: 'conversations'; restore?: boolean }
  /** Export of one conversation to Markdown (1.1.1); `back`: opened from the conversation search, closing returns there. */
  | { kind: 'convExport'; source: ConvExportSource; back?: 'conversations' }
  | { kind: 'search'; projectId: string }
  | { kind: 'project'; projectId: string }
  | { kind: 'file'; projectId: string; relativePath: string }
  | { kind: 'auth'; provider: 'claude' | 'codex'; target: LoginTarget }
  /** Sign-in of another provider; `method`: its index in `providerSignInMethods`, absent = the window asks. */
  | { kind: 'providerSignIn'; provider: ProviderId; method?: number }
  | { kind: 'broadcast'; projectId: string; tabId: string }
  /** 1.1.1: one prompt to several agent cells; `tabId` = the grid whose agents are checked first. */
  | { kind: 'agentPrompt'; tabId?: string };

/** One group of a dialog's list: a heading, the names it covers and what will happen to them ('kept': nothing is lost). */
export interface DialogGroup { key: string; title: string; names: string[]; note: string; tone: 'wait' | 'kept' }

export type Dialog = { id: number } & (
  | { kind: 'prompt'; title: string; value: string; placeholder?: string; onSubmit: (value: string) => void }
  | {
      kind: 'confirm';
      title: string;
      body: string;
      /** side 'left': the button sits at the left of the footer (1.2.5, "Kopiuj"); hint: a key shown on the button. */
      actions: Array<{ label: string; value: string; danger?: boolean; primary?: boolean; title?: string; side?: 'left'; hint?: string; testId?: string }>;
      /** A checkbox under the text (for example "do not ask again"); its state comes with the choice. */
      check?: string;
      /** 1.2.5: an address shown in a box under the title, its host in bold (the link question). */
      url?: string;
      /** 1.1.2: a grouped list under the text (the update question: what would be interrupted, with the cell names). */
      groups?: DialogGroup[];
      /** The label of the button that closes the dialog without a choice (default "Anuluj"); null: only its cross and Escape do. */
      cancelLabel?: string | null;
      /** What the cross says it does (default "Zamknij"). */
      closeLabel?: string;
      onChoose: (value: string | null, checked?: boolean) => void;
    }
  | {
      /** The values of a snippet's variables before it is sent (1.0.6, shared/snippetVars.ts). */
      kind: 'snippetVars';
      title: string;
      /** The text with its variables, shown as a live preview of what will be sent (built-ins stay as they are). */
      text: string;
      fields: Array<{ name: string; value: string; fallback?: string }>;
      /** The built-ins the text uses (filled in for each cell when it is sent). */
      builtins: string[];
      onSubmit: (values: Record<string, string>) => void;
    });

export interface Ui {
  statuses: Record<string, CellStatus>;
  /** Cells whose last turn failed (waiting with reason error) and why: a StopFailure code or 'usage-limit'. */
  failures: Record<string, string>;
  /** The short reason of a cell's status (tool, permission, exit code...), see shared/statusDetail.ts; absent when there is none. */
  statusDetails: Record<string, StatusDetail>;
  /** Agent cells whose CLI ended and whose shell is back, until the next start: a detail names only what came last in that shell. */
  endedClis: Record<string, true>;
  /**
   * 1.0.9: what each cell waits for and since when (shared/waiting.ts): this window's own cells (renderer/waiting.ts), and in
   * the main window also the cells of the detached windows, as they report them.
   */
  waits: Record<string, WaitMark>;
  focusedCellId: string | null;
  maximizedCellId: string | null;
  palette: boolean;
  modal: Modal | null;
  dialog: Dialog | null;
  cellErrors: Record<string, string>;
  /** 1.3.0: a notice over a running cell (its provider was unavailable, a plain shell started); the cell's next start clears it. */
  cellNotices: Record<string, string>;
  missingPaths: Record<string, true>;
  /** Conversation titles by session id (from Claude/Codex transcripts) - default cell labels. */
  sessionTitles: Record<string, string>;
  /** Bumped when every terminal must be (re)started, e.g. after a pty host crash. */
  epoch: number;
  /** Id of the panel chosen in the left rail (see panelRegistry.tsx); an unknown or unavailable id shows the default panel. */
  sidebarView: string;
  settingsTabOpen: boolean;
  settingsActive: boolean;
  /** 1.3.0: the rail view in front of the main area (a `kind: 'view'` rail page id, shell/railView.ts), or null. */
  railView: string | null;
  /** The terminal of a server was opened in Agent mode, so its grid is in front in the place of the chat (shell/rightPanelStore.ts `isServerGridFront`). */
  isServerGridFront: boolean;
  /** 1.3.0: the page (a rail view, or 'settings') the left panel was called back beside (else it steps aside while a page is on screen); only for as long as that page is open. */
  pagePanel: string | null;
  /** 1.3.0: the left panel was called back beside a page: hidden again it stays mounted, with what was typed in it, until no page is open. */
  pagePanelKept: boolean;
  /** 1.3.0: like `pagePanel`, for the right panel. */
  pageRight: string | null;
  /** 1.3.0: what was in front when the first page opened, for the way back (shell/railView.ts `closeRailPage`); null: the grid, the file or the chat. */
  pageFrom: 'settings' | null;
  /** 1.3.0: the app mode the user was in, when opening a page changed it (shell/railPins.ts), also for the way back; null: it did not. */
  pageFromMode: AppMode | null;
  /** 1.1.2: open Settings at a section and scroll to a row or a control, or open the page of a `provider` (settings/openSettings.ts; `seq` makes a repeated request count). */
  settingsSection: { section: SettingsSectionId; row?: string; focus?: string; provider?: ProviderId; seq: number } | null;
  mcpInfo: McpInfo;
  /** Detected Claude Code / Codex binaries; a missing entry means "not checked yet" (never blocks a start). */
  cliStatus: CliStatusMap;
  /**
   * The install window of a missing CLI; it sits above every modal. `locked` = an install runs (it cannot be dismissed by
   * accident). `update`: it shows this running update of an installed CLI instead of the choice of methods
   * (`from`, `to`: its versions, when they are known).
   */
  install: { cli: ProviderId; locked: boolean; then?: InstallThen; update?: { sessionId: string; ptyId: string; command: string; from?: string; to?: string } } | null;
  /** Cells whose start was skipped because their CLI is not installed (they show the install card and start by themselves once it is found). */
  heldCells: Record<string, true>;
}

interface Store {
  s: AppState;
  ui: Ui;
  ready: boolean;
  update(fn: (s: AppState) => AppState): void;
  setUi(patch: Partial<Ui> | ((ui: Ui) => Partial<Ui>)): void;
  init(snapshot: StateSnapshot): void;
  /** Main's change (a patch): applied, or kept while a full state is being fetched; a change that does not follow ours starts that fetch. */
  applyChange(change: StateChange): void;
  /** Fetches the full state of main again. */
  resync(): Promise<void>;
}

/**
 * A detached window (1.0.6) shows its own tab as the active project and grid (shared/detached.ts viewOverlay); the main
 * window shows the state as it is. Set once before the first state arrives.
 */
let overlay: ((s: AppState) => AppState) | null = null;
export function setStateOverlay(fn: (s: AppState) => AppState): void { overlay = fn; }
const view = (s: AppState): AppState => (overlay ? overlay(s) : s);

const sync = new StateSync({ state: defaultState(window.mc.platform), revision: -1 }, {
  transport: { applyEdit: (edit) => window.mc.applyStateEdit(edit), loadSnapshot: () => window.mc.loadSnapshot() },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  // Main's echo of an edit (and an ack) rebuilds objects the screen already shows: unchanged parts keep their identity,
  // and a state equal to the shown one changes nothing, so components re-render only for what really changed.
  onState: (s) => {
    const shown = useStore.getState().s;
    const next = shareStructure(shown, view(s));
    if (next !== shown) useStore.setState({ s: next });
  },
  onError: (error, edit) => {
    if (edit && changesOnlySettings(edit)) sayNotSaved(tr, () => update((s) => repeatSettings(s, edit)));
    else toast(String(error), 'error');
  },
});

export const useStore = create<Store>((set, get) => ({
  s: defaultState(window.mc.platform),
  ui: {
    statuses: {},
    failures: {},
    statusDetails: {},
    endedClis: {},
    waits: {},
    focusedCellId: null,
    maximizedCellId: null,
    palette: false,
    modal: null,
    dialog: null,
    cellErrors: {},
    cellNotices: {},
    missingPaths: {},
    sessionTitles: {},
    epoch: 0,
    sidebarView: 'projects',
    settingsTabOpen: false,
    settingsSection: null,
    settingsActive: false,
    railView: null,
    isServerGridFront: false,
    pagePanel: null,
    pagePanelKept: false,
    pageRight: null,
    pageFrom: null,
    pageFromMode: null,
    mcpInfo: { running: false },
    cliStatus: {},
    install: null,
    heldCells: {},
  },
  ready: false,
  update(fn) {
    const base = get().s;
    const next = fn(base);
    if (next === base) return;
    const edit = { id: crypto.randomUUID(), base, next };
    set({ s: next });
    // Only what changed goes over the wire; the new state comes back as the patch of `state:changed`, the answer just acknowledges.
    sync.submit(edit);
  },
  setUi(patch) {
    const ui = get().ui;
    const changes = typeof patch === 'function' ? patch(ui) : patch;
    // A patch that changes nothing (focusing the focused cell on every click) does not notify the listeners.
    if (!patchChanges(ui, changes)) return;
    set((st) => ({ ui: { ...st.ui, ...changes } }));
  },
  init(snapshot) {
    set({ s: view(sync.init(snapshot)), ready: true });
  },
  applyChange(change) { sync.receive(change); },
  resync() { return sync.resync(); },
}));

export const getS = () => useStore.getState().s;
export const getUi = () => useStore.getState().ui;
export const update = (fn: (s: AppState) => AppState) => useStore.getState().update(fn);
export const setUi = (patch: Partial<Ui> | ((ui: Ui) => Partial<Ui>)) => useStore.getState().setUi(patch);

/** The 1.2.8 toast call of the whole app: a neutral note, or a danger one for errors (ui/Toast.tsx shows and times them). `detail`: a full path, on hover. */
export function toast(text: string, kind: 'info' | 'error' = 'info', detail?: string): void {
  showToast({ tone: kind === 'error' ? 'danger' : 'neutral', text, detail });
}

let dialogIds = 0;
/** A new dialog replaces an open one: the replaced one resolves as cancelled first, so no caller waits forever. */
function replaceOpenDialog(): number {
  const previous = pendingPrompt;
  pendingPrompt = null;
  previous?.(true);
  return ++dialogIds;
}

export function askText(title: string, value = '', placeholder?: string): Promise<string | null> {
  const id = replaceOpenDialog();
  return new Promise((resolve) => {
    setUi({
      dialog: {
        id, kind: 'prompt', title, value, placeholder,
        onSubmit: (v) => {
          pendingPrompt = null;
          setUi({ dialog: null });
          resolve(v);
        },
      },
    });
    // Closing the modal without submit resolves with null (see Modals).
    pendingPrompt = () => resolve(null);
  });
}

export function askChoice(
  title: string, body: string,
  actions: Array<{ label: string; value: string; danger?: boolean; primary?: boolean; title?: string; testId?: string }>,
  extra: { groups?: DialogGroup[]; cancelLabel?: string | null; closeLabel?: string } = {},
): Promise<string | null> {
  const id = replaceOpenDialog();
  return new Promise((resolve) => {
    setUi({
      dialog: {
        id, kind: 'confirm', title, body, actions, ...extra,
        onChoose: (v) => {
          pendingPrompt = null;
          setUi({ dialog: null });
          resolve(v);
        },
      },
    });
    pendingPrompt = () => resolve(null);
  });
}

/** askChoice with a checkbox: resolves with the chosen value (null when cancelled) and whether the box was ticked. */
export function askChoiceChecked(
  title: string, body: string,
  actions: Array<{ label: string; value: string; danger?: boolean; primary?: boolean; side?: 'left'; hint?: string }>,
  check: string,
  extra: { url?: string } = {},
): Promise<{ value: string | null; checked: boolean; replaced?: true }> {
  const id = replaceOpenDialog();
  return new Promise((resolve) => {
    setUi({
      dialog: {
        id, kind: 'confirm', title, body, actions, check, ...extra,
        onChoose: (value, checked) => {
          pendingPrompt = null;
          setUi({ dialog: null });
          resolve({ value, checked: checked === true });
        },
      },
    });
    pendingPrompt = (replaced) => resolve({ value: null, checked: false, ...(replaced ? { replaced: true } : {}) });
  });
}

/** Asks for the values of a snippet's variables; resolves with them, or null when cancelled. */
export function askSnippetValues(
  title: string, text: string, fields: Array<{ name: string; value: string; fallback?: string }>, builtins: string[],
): Promise<Record<string, string> | null> {
  const id = replaceOpenDialog();
  return new Promise((resolve) => {
    setUi({
      dialog: {
        id, kind: 'snippetVars', title, text, fields, builtins,
        onSubmit: (values) => {
          pendingPrompt = null;
          setUi({ dialog: null });
          resolve(values);
        },
      },
    });
    pendingPrompt = () => resolve(null);
  });
}

/** Resolves the open dialog as cancelled; `replaced` when a newer dialog took its place (not the user's choice). */
let pendingPrompt: ((replaced?: boolean) => void) | null = null;
export function closeModal(): void {
  setUi({ modal: null });
}

export function closeDialog(): void {
  const p = pendingPrompt;
  pendingPrompt = null;
  setUi({ dialog: null });
  p?.();
}
