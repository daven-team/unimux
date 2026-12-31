// Owns one xterm.js instance per cell for the app's lifetime. Hidden cells keep their terminal in
// an off-screen "parking" element so output keeps flowing; visible cells get a WebGL renderer.
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal, type ILink, type IMarker } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { unpackHostMessage, type HostToRenderer, type HostToRendererPort, type RendererToHost } from '../../../shared/ipc';
import { PtyFrameDecoder } from '../../../shared/ptyFrames';
import type { BoundThread } from '../../../shared/codexHooks';
import { screenWaitsForBackground } from '../../../shared/backgroundWait';
import { AgentInference, keySequence, type InferredAgent, type ScreenLine, type ScreenState } from '../../../shared/agentInfer';
import { FailureScanner } from '../../../shared/outputFailure';
import { DEFAULT_QUIET_MS, GAP_MS, isFocusOrMouseReport, isUserInput, sameDetail, StatusTracker, type CellAsk, type CellSignals, type CellStatus, type HookEvent, type HookInfo, type StatusCause, type StatusDetail, type StatusReason } from '../../../shared/status';
import { hookDetail, StatusLog, type StatusTrigger } from '../../../shared/statusLog';
import { titleBusy, tuiActivity } from '../../../shared/tuiStatus';
import { parseShellMark, type ShellMarkKind } from '../../../shared/shellIntegration';
import { sshModeReset } from '../../../shared/ssh';
import type { RemoteListResult } from '../../../shared/remotePaths';
import type { SshStatsRun } from '../../../shared/sshBar';
import { EMPTY_CWD, parseOsc7, parseOsc99, trackOsc7, trackOsc99, type CwdTrack } from '../../../shared/remoteCwd';
import { inputModesOff, isMouseReport, MouseFloodGuard, terminalModeReset } from '../../../shared/termReset';
import { encodeWin32Key } from '../../../shared/win32input';
import { CommandMarks } from './commandMarks';
import { folderAt, linksAt, pathsAt, recentLinks, recentPaths } from './terminalAddresses';
import { mayAnswer, permissionAsk, permissionKeys, showsCommand, type PermissionAnswer, type PermissionCellState } from '../../../shared/permissionAction';
import { tr } from '../i18n';
import { confirmTerminalLink } from '../terminalLinks';
import { applyScrollback, DEFAULT_SCROLLBACK_LINES, maxWebglContexts, PENDING_OUTPUT_CHARS } from '../../../shared/terminalLimits';
import { nextLossCount, pickPrewarm, pickStale, planAttach, planWebgl, webglPrewarmReserve, WEBGL_GRANT_BUDGET_MS, WEBGL_PREWARM_GAP_MS, WEBGL_PREWARM_IDLE_MS, WEBGL_PREWARM_QUIET_MS, webglBackoff, WebglLimit, type WebglCandidate } from '../../../shared/webglPool';
import { onWindowShown } from '../windowShown';
import { webviewEngine } from '../platform';
import { finalReplaySize, replaySegments, writeReplaySegments, type ReplaySize } from '../../../shared/replay';
import { cursorOffset, reflowedCursor, type WrapBuffer } from '../../../shared/cursorReflow';
import { coalesceViewportSync, type ViewportUnsync } from '../../../shared/viewportSync';
import { spareAbove } from '../../../shared/cellBox';
import { snapCharWidth } from '../../../shared/cellWidth';
import { asksOnScreen, codexShows, promptLine, type PromptLine, type PromptScreen } from '../../../shared/promptLine';
import { AGENT_START_OSC, AGENT_START_PAYLOAD, showsLaunchLine, StartWatch, type StartScreen } from '../../../shared/startScreen';
import type { ScreenRow, ScreenText } from '../../../shared/commandScreen';
import { messageChannelPost, StagedQueue } from '../../../shared/stagedQueue';
import { RestartMute } from '../../../shared/restartMute';
import type { SshTheme } from '../../../shared/sshThemes';
import type { ThemeName } from '../../../shared/appearance';
import { currentTheme, onThemeChange } from '../theme/theme';
import { moveTo, pressAt, steadyReport, type Press } from '../../../shared/steadyClick';
import { CLIPBOARD_AFTER_USE_MS, clipboardText, startsInAlternateScreen } from '../../../shared/terminalClipboard';
import { groundOf, groundReport, terminalLook, type TerminalLook } from './terminalLook';

/** Time one frame may spend fitting terminals to resized cells (see TerminalManager.runFits). */
const FIT_BUDGET_MS = 8;
/** Ack tick of output below TRICKLE_ACK_BYTES per terminal (see ack). */
const TRICKLE_ACK_MS = 100;
const TRICKLE_ACK_BYTES = 64 * 1024;
/** Window size changes closer together than this are a drag of the window edge (see the constructor). */
const WINDOW_DRAG_MS = 150;
/** Between the two sizes that make a program draw its whole screen again (see redraw). */
const REDRAW_MS = 120;
/** The focused terminal's cursor stops blinking after this long without a key, a paste or output (every blink is a redraw). */
const CURSOR_IDLE_MS = 30_000;

/** Loses a GL context now, so Chromium stops counting it before the garbage collector would. */
function loseGl(gl: WebGL2RenderingContext | null): void {
  try { if (gl && !gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already gone */ }
}

const FONT = '"Cascadia Mono", "Cascadia Code", Consolas, Menlo, "SFMono-Regular", "Courier New", monospace';

/** How many signs of text the input `d` of the user adds; below zero: what it takes away. A key that clears the line takes all. */
function ownText(d: string): number {
  if (d.startsWith('\x1b[200~')) d = d.replace(/\x1b\[20[01]~/g, '');
  else if (d.startsWith('\x1b[3~')) return -1;
  else if (d.length > 1 && d.startsWith('\x1b') && !/^\x1b[\x08\x7fd]/.test(d)) return 0;
  // Esc, Ctrl+C, Ctrl+U, Ctrl+W, Ctrl+K, and Alt with Backspace or D.
  if (/[\x03\x0b\x15\x17\x1b]/.test(d)) return -Infinity;
  const taken = d.match(/[\x08\x7f]/g)?.length ?? 0;
  return [...d.replace(/[\x00-\x20\x7f]/g, '')].length - taken;
}

interface Entry {
  id: string;
  /** performance.now() of the last key the user typed into this terminal (the prompt queue must not send over it). */
  typedAt?: number;
  /** That key was Enter. */
  typedEnter?: boolean;
  /** performance.now() of the last key or mouse button of the user in this terminal (a program may write the clipboard then). */
  usedAt?: number;
  /** 1.3.0: the window does not know yet what the CLI does (see awaitSignals); its hooks are held meanwhile. */
  unknown?: boolean;
  held?: Array<{ event: HookEvent; info?: HookInfo }>;
  /** 1.3.0: the listeners of `onDetail` heard that its CLI is gone. */
  saidGone?: boolean;
  /** 1.3.0: the backend was told that a text without Enter was typed (see CellSignals.draft). */
  draft?: boolean;
  /** 1.3.0: how many signs of the user's own text stand before the cursor since the last Enter, as far as their keys tell. */
  wrote?: number;
  /** 1.3.0: the CLI asked something when they began to type: all of it up to the Enter is the answer, no word to the agent. */
  isAnswering?: boolean;
  term: Terminal;
  fit: FitAddon;
  webgl: WebglAddon | null;
  /** When the terminal was last shown (LRU order of the WebGL contexts kept by parked terminals). */
  shownAt: number;
  /** When the terminal was created (a never shown one may hold a prewarmed context for WEBGL_PARKED_MS from here). */
  createdAt: number;
  /** Last live output (performance.now()): busy cells get a WebGL context before quiet ones. */
  outputAt: number | undefined;
  /** When the WebGL context was last created, given up or lost (hysteresis, webglPool.ts). */
  webglChangedAt: number | undefined;
  /** No new context before this time (back-off after a lost one). */
  webglBlockedUntil: number | undefined;
  /** The GL context of `webgl` (given back explicitly on release, so Chromium's count matches ours). */
  webglGl: WebGL2RenderingContext | null;
  /** When the current (or last) context was created. */
  webglGrantedAt: number;
  /** Lost contexts in a row (a context that lived WEBGL_HEALTHY_MS starts the count over). */
  webglLosses: number;
  host: HTMLDivElement;
  tracker: StatusTracker;
  win32: boolean;
  agent: boolean;
  /** Codex cell: approval OSC 9 is an attention signal and the output is scanned for a failed turn (usage limit). */
  codex: boolean;
  /** A provider TUI without precise signals: redraw noise is not work and a busy title is (see tuiStatus.ts). */
  approximate: boolean;
  /** The provider's own quiet time (registry `idleMs`) when it was given; undefined = the tracker's default. */
  idleMs: number | undefined;
  scanner: FailureScanner;
  /** Stops mouse reports that only a shell prompt is echoing (see termReset.ts). */
  guard: MouseFloodGuard;
  /** Which agent the user started by hand in this (shell) cell, guessed from the typed lines and the screen (see agentInfer.ts). */
  infer: AgentInference;
  attachedTo: HTMLElement | null;
  resizeObs: ResizeObserver | null;
  /** The box (clientWidth x clientHeight) of the cell the terminal was last fitted to. */
  fitBox?: string;
  /** >0 while replayed history is being parsed: terminal query replies must not reach the pty. */
  replaying: number;
  /** The commands of the shell in it: jumping between them, copying what the last one printed. */
  commands: CommandMarks;
  /** The last press of the left button: one that moved on selected something and opens no link. */
  press?: Press;
  isPressed?: boolean;
  /** The last line there was when the user scrolled up from the end, and how many came since (see checkEnd). */
  leftAt?: IMarker;
  linesBelow?: number | null;
  scrollTimer?: number;
  /** The terminal had the keyboard before that press. */
  hadKeyboard?: boolean;
  /** 1.0.7: the prompt marks seen in the replay being parsed (the last one, a C among them, the prompts), see replayedMarks. */
  replayMarks: { last: ShellMarkKind; sawStart: boolean; prompts: number } | null;
  /** A fit asked for during a replay: it runs once the replay is parsed (a fit in between would parse it at the wrong size). */
  refitAfterReplay: boolean;
  /** The process of the cell is there: the host began its output. A start that is only asked for has none yet. */
  hasPty?: boolean;
  /** The pty runs already and `lastSize` is its size (a replay told it): a presize must resize it too. */
  ptyLive: boolean;
  lastSize: { cols: number; rows: number };
  /** Selection redraw that arrived while the terminal was parked (see `deferParkedSelection`). */
  parkedSelection: unknown[] | null;
  applySelection: ((args: unknown[]) => void) | null;
  /** The colours the user chose for this SSH terminal; without them it looks like the app and follows its theme. */
  own?: TerminalLook;
  /** The look xterm has: a parked terminal may be a change of the theme behind (see repaint). */
  look: TerminalLook;
  /** Its program wants to hear when the ground turns light or dark (`CSI ? 2031 h`). */
  followsGround?: boolean;
  /** An SSH session: no ConPTY hints, no win32-input-mode, no local exit line (spec 6.2). */
  remote: boolean;
  /** The add-on of an SSH terminal (command autocomplete), see setRemoteAddon. */
  addon: RemoteAddon | null;
  /** 1.0.9: bumped on every status or detail change and every keystroke: a notification's answer token names one value. */
  askEpoch: number;
  /** Undoes the per-frame scrollbar sync (viewportSync.ts) before the terminal is disposed; null when xterm has no viewport. */
  unsyncViewport: ViewportUnsync | null;
  /** 1.1.5: the start card of an agent cell (startScreen.ts) and the timer of its next decision. */
  start: StartWatch;
  startTimer: ReturnType<typeof setTimeout> | null;
}

/** What SSH terminals get on top (the command autocomplete, sshAutocomplete.ts): a look at every key first, and a dispose. */
/** So often at most a terminal looks whether it is at its end. */
const SCROLL_CHECK_MS = 100;

/** A file that a terminal names, with the line it names. */
export interface CellFile { path: string; line: number | null }
export interface CellFiles {
  find(cellId: string, texts: string[], from?: string): Promise<Array<CellFile | null>>;
  open(cellId: string, file: CellFile): void;
}

/**
 * The pty port: a MessagePort in Electron 1.1.4; in the Tauri build (1.2.0) the bridge's port object (bridge/ptyPort.ts),
 * which calls onmessage synchronously with binary frames (Uint8Array, decoded here by PtyFrameDecoder).
 */
export interface PtyPort {
  postMessage(message: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  start(): void;
  close(): void;
}

export interface RemoteAddon {
  /** A key event before xterm handles it; false = the add-on consumed it. */
  key(ev: KeyboardEvent): boolean;
  dispose(): void;
}

/** `reason` is why the cell last became waiting (done / attention / error); `hooked` = precise hooks drive this cell; `info.turn` keys the alert of a turn. */
type StatusListener = (cellId: string, status: CellStatus, prev: CellStatus, cause: StatusCause, reason: StatusReason, hooked: boolean, info?: HookInfo) => void;

/** Recent status transitions of every cell, for bug reports (no message text). */
export const statusLog = new StatusLog();

export interface EnsureOptions {
  fontSize: number;
  agent: boolean;
  /** The profile runs Codex. */
  codex?: boolean;
  /** The cell is an SSH session (src/renderer/src/ssh.ts). */
  remote?: boolean;
  /** Quiet time before a heuristic turn counts as done (the provider's registry `idleMs`); only provider TUI cells pass it. */
  idleMs?: number;
  /** A provider TUI that reports no turn end itself: its status is guessed from output and title (see tuiStatus.ts). */
  approximate?: boolean;
  onFontSize?: (size: number) => void;
  /** The size its pty has already, for a terminal that may never be shown: without a box to fit to it would stay at 80 x 24. */
  cols?: number;
  rows?: number;
}

/** The keys unimux presses by itself, as a terminal without key events sends them. */
const PLAIN_KEYS = { Escape: '\x1b', Backspace: '\x7f', ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', Enter: '\r' } as const;

class TerminalManager {
  private entries = new Map<string, Entry>();
  /** Part of every permission answer token: a token of an earlier page (before a reload) never matches. */
  private readonly askNonce = Math.random().toString(36).slice(2, 10);
  private port: PtyPort | null = null;
  /** The Tauri host's frames (one streaming UTF-8 decoder per terminal); renewed with every port. */
  private frames = new PtyFrameDecoder();
  /** Restarted cells whose old process may still print until the host's reset frame (see prepareSpawn). */
  private restartMute = new RestartMute();
  /** The first terminal output of this window was reported for startup.log. */
  private firstOutput = false;
  private pending = new Map<string, Array<{ data: string; replay: boolean; sizes?: ReplaySize[] }>>();
  /** Terminals whose `pending` had to lose its start: they ask the host for the replay instead, which knows the modes. */
  private cutPending = new Set<string>();
  private exited = new Set<string>();
  private disposed = new Set<string>();
  private statusListeners = new Set<StatusListener>();
  private exitListeners = new Set<(cellId: string) => void>();
  /** The app pastes right now, and not the user. */
  private isPasting = false;
  private bindListeners = new Set<(cellId: string, thread: BoundThread) => void>();
  private detailListeners = new Set<(cellId: string, detail: StatusDetail | undefined) => void>();
  private floodListeners = new Set<(cellId: string) => void>();
  private startListeners = new Set<(cellId: string) => void>();
  /** Where a terminal is opened (xterm measures its glyphs there, so it has a real size). */
  private staging: HTMLDivElement;
  /** Where terminals wait while no cell shows them: `display: none` so the browser spends no style or layout work on them (xterm pauses its renderer by itself). */
  private parking: HTMLDivElement;
  private buildNumber = 0;
  private acks = new Map<string, number>();
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  /** False while the window is minimized or hidden: no terminal is drawn and parked ones keep no WebGL context (output still buffers). */
  private windowShown = true;
  /** WebGL contexts handed out at most (64 on Chromium, 12 on WebKit): lowered when the engine turns out to allow fewer (see `contextLost`). */
  private webglLimit = new WebglLimit(maxWebglContexts(webviewEngine()));
  /** Parked terminals get a context in idle time while fewer than `limit - reserve` exist, the reserve of the engine (webglPool.ts webglPrewarmReserve). */
  private prewarmPick(now: number): string | null {
    const limit = this.webglLimit.limit;
    return pickPrewarm(this.webglCandidates(), limit, now, webglPrewarmReserve(webviewEngine(), limit));
  }
  /** When the last WebGL context was created. */
  private lastGrantAt = -Infinity;
  /** The 400 ms status tick runs only while there are terminals: an empty window (first run, no project) never wakes up for it. */
  private statusTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.staging = document.createElement('div');
    this.staging.style.cssText = 'position:fixed;left:-20000px;top:0;width:1200px;height:800px;overflow:hidden;visibility:hidden;';
    document.body.appendChild(this.staging);
    this.parking = document.createElement('div');
    this.parking.style.cssText = 'display:none;';
    document.body.appendChild(this.parking);
    window.addEventListener('message', (e) => {
      if (e.data === 'mc:pty-port' && e.ports[0]) this.setPort(e.ports[0] as unknown as PtyPort);
    });
    // The Tauri bridge's port (bridge/ptyPort.ts): an event, and the global for a manager created after it was attached.
    window.addEventListener('mc:pty-port', (e) => { const port = (e as CustomEvent<PtyPort>).detail; if (port) this.setPort(port); });
    const early = (window as { __MC_PTY_PORT__?: PtyPort }).__MC_PTY_PORT__;
    if (early) queueMicrotask(() => { if (!this.port) this.setPort(early); });
    // Minimize / restore / hide / show / focus changes make agents redraw: that output is not work (see StatusTracker.environment).
    const environment = () => {
      const now = performance.now();
      for (const e of this.entries.values()) e.tracker.environment(now);
    };
    document.addEventListener('visibilitychange', environment);
    window.addEventListener('focus', environment);
    window.addEventListener('blur', environment);
    onWindowShown((shown) => { this.setWindowShown(shown); environment(); });
    this.watchScale();
    onThemeChange(() => this.repaintAll());
    // A shown terminal on the DOM renderer (the pool was short, or its context was lost) asks again once a second; the
    // plan itself limits how often a context moves between cells on screen. Without terminals there is nothing to release,
    // balance or prewarm; the tick stays, as the limit recovers one step per tick (WebglLimit.recover).
    setInterval(() => {
      if (this.webglLimit.recover(performance.now())) console.warn(`WebGL contexts limit raised to ${this.webglLimit.limit}`);
      if (!this.entries.size) return;
      this.releaseStale();
      if (this.needsWebgl()) this.balanceWebgl();
      else if (this.windowShown && this.prewarmPick(performance.now())) this.schedulePrewarm();
    }, 1000);
    document.addEventListener('focusin', () => { if (this.needsWebgl()) this.balanceWebgl(); this.syncHostFocus(); });
    // During focusout the next element does not have the focus yet: look once the move is done.
    document.addEventListener('focusout', () => setTimeout(() => this.syncHostFocus(), 0));
    // Capture: the event does not bubble, and xterm reports a lost context only 3 s later (after waiting for a restore).
    document.addEventListener('webglcontextlost', (ev) => this.contextLost(ev.target), true);
    const input = () => { this.inputAt = performance.now(); };
    for (const type of ['keydown', 'pointerdown', 'wheel'] as const) window.addEventListener(type, input, { capture: true, passive: true });
    // A window edge being dragged: as for a panel edge (holdFits), the cells are fitted once the size stops changing instead
    // of at every pause of the pointer (each fit of a 16-cell grid reflowed every scrollback). A single change (maximize,
    // restore, snap) is fitted at once as before; only a second change within WINDOW_DRAG_MS starts the hold.
    let lastResize = -Infinity;
    let releaseHold: (() => void) | null = null;
    let quiet: number | undefined;
    window.addEventListener('resize', () => {
      const now = performance.now();
      const dragging = now - lastResize < WINDOW_DRAG_MS;
      lastResize = now;
      if (!dragging && !releaseHold) return;
      releaseHold ??= this.holdFits();
      clearTimeout(quiet);
      quiet = window.setTimeout(() => { const release = releaseHold; releaseHold = null; release?.(); }, WINDOW_DRAG_MS);
    });
  }

  /**
   * The window runs without background throttling (status ticks and output must not slow down while it is minimized), so
   * drawing stops here instead: every terminal box is taken out of the layout, which pauses xterm's renderer, and parked
   * terminals give their WebGL contexts back. Shown ones keep theirs (the context idles while xterm is paused): given back,
   * a restore drew 20 cells with the DOM renderer and created 20 contexts at once, a 120-140 ms frame (now 20-30 ms, for 45
   * MiB of GPU memory while minimized). xterm keeps writing into its buffer; showing the window again redraws and refits.
   */
  private setWindowShown(shown: boolean): void {
    if (shown === this.windowShown) return;
    this.windowShown = shown;
    if (!shown) {
      for (const e of this.entries.values()) {
        if (e.host.contains(document.activeElement)) this.refocus = e.id;
        e.host.style.display = 'none';
        if (!e.attachedTo) this.releaseWebgl(e);
      }
      return;
    }
    for (const e of this.entries.values()) {
      e.host.style.display = '';
      if (!e.attachedTo) continue; // a parked one resumes when attached
      this.repaint(e);
      this.refit(e);
      this.scrolled(e);
      e.unsyncViewport?.resume();
    }
    this.balanceWebgl();
    this.schedulePrewarm();
    const refocus = this.refocus ? this.entries.get(this.refocus) : undefined;
    this.refocus = null;
    if (refocus?.attachedTo && (!document.activeElement || document.activeElement === document.body)) refocus.term.focus();
  }

  /** The terminal that had the keyboard focus when the window was minimized. */
  private refocus: string | null = null;

  /** ConPTY (and its win32-input-mode) applies only to local terminals on Windows. */
  private conpty(e: Entry): boolean {
    return window.mc.platform === 'win32' && !e.remote;
  }

  setWindowsBuild(n: number): void {
    this.buildNumber = n;
  }

  private setPort(port: PtyPort): void {
    if (port === this.port) return;
    this.port?.close();
    this.port = port;
    this.frames = new PtyFrameDecoder();
    // Acks owed to the previous host/port are meaningless for the new one, and so are its listings.
    this.acks.clear();
    for (const done of this.listings.values()) done({ ok: false, reason: 'gone' });
    this.listings.clear();
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.ackTimer = null;
    port.onmessage = (e) => {
      const messages = e.data instanceof Uint8Array ? this.frames.messages(e.data) : unpackHostMessage(e.data as HostToRendererPort);
      for (const m of messages) this.onHostMessage(m);
    };
    port.start();
    // Tell the host about the sizes we already know (e.g. after a host restart).
    for (const e of this.entries.values()) this.post({ t: 'resize', id: e.id, cols: e.term.cols, rows: e.term.rows });
    this.syncHostFocus(true);
  }

  /** Lines of history a terminal keeps (Settings > Terminal, see setScrollback). */
  private scrollback = DEFAULT_SCROLLBACK_LINES;

  /** The terminal last reported to the pty host as focused (its output keeps the short coalescing window). */
  private hostFocus: string | null = null;

  private focusedTerminal(): string | null {
    const active = document.activeElement;
    if (!active) return null;
    for (const e of this.entries.values()) if (e.term.textarea === active) return e.id;
    return null;
  }

  private syncHostFocus(force = false): void {
    const id = this.focusedTerminal();
    if (id === this.hostFocus && !force) return;
    this.hostFocus = id;
    this.post({ t: 'focus', id });
  }

  private post(m: RendererToHost): void {
    this.port?.postMessage(m);
  }

  private onHostMessage(m: HostToRenderer): void {
    if (m.t === 'sshStatsResult') {
      const done = this.statRuns.get(m.reqId);
      this.statRuns.delete(m.reqId);
      done?.(m.result);
      return;
    }
    if (m.t === 'sshListResult') {
      const done = this.listings.get(m.reqId);
      this.listings.delete(m.reqId);
      done?.(m.result);
      return;
    }
    // A restarted cell: what its old process printed before the host killed it is dropped (acked, so the host never pauses).
    const routed = this.restartMute.route(m);
    if (routed === 'drop') { this.ack(m); return; }
    const started = m.t === 'reset' || m.t === 'replay' ? this.entries.get(m.id) : undefined;
    if (started) { started.hasPty = true; this.checkKeys(started); }
    if (routed === 'done' || m.t === 'reset') return; // a reset only ends the wait
    if (m.t === 'data' && !this.firstOutput) { this.firstOutput = true; window.mc?.startupMark?.('first-output'); }
    if (m.t === 'exit') { this.ended(m.id, m.code); return; }
    const e = this.entries.get(m.id);
    if (!e) {
      if (this.disposed.has(m.id)) {
        this.ack(m); // in-flight output of a closed cell
        return;
      }
      const q = this.pending.get(m.id) ?? [];
      this.ack(m); // queued output is bounded below, so the host need not wait for it
      if (m.t === 'replay') { q.length = 0; this.cutPending.delete(m.id); }
      q.push(m.t === 'replay' ? { data: m.data, replay: true, sizes: m.sizes } : { data: m.data, replay: false });
      // Bound memory for busy cells that are never shown: keep roughly the newest PENDING_OUTPUT_CHARS.
      let size = q.reduce((n, x) => n + x.data.length, 0);
      while (size > PENDING_OUTPUT_CHARS && q.length > 1) { size -= q.shift()!.data.length; this.cutPending.add(m.id); }
      this.pending.set(m.id, q);
      return;
    }
    if (m.t === 'replay') {
      this.startStep(e, e.start.stop());
      e.term.reset();
      e.followsGround = false;
      e.guard.reset();
      this.writeReplay(e, m.data, m.sizes);
    } else {
      e.term.write(m.data, () => {
        this.ack(m);
        // During a start, after the clear: the CLI's first visible output (see startScreen.ts).
        if (e.start.awaitingOutput && this.entries.get(e.id) === e) this.startStep(e, e.start.output(performance.now(), this.screenShows(e)));
      });
      e.outputAt = performance.now();
      if (!e.agent) e.infer.output(performance.now());
      if (e.guard.watching(performance.now())) e.guard.output(performance.now(), m.data, this.inAlternate(e));
      // Published right away: output alone can flip the status to "working" (it used to surface only later).
      // A provider TUI's pure redraws (cursor moves, frame borders) are not work (see tuiStatus.ts).
      if (!e.approximate || tuiActivity(m.data, this.inAlternate(e)) === 'work') {
        this.setStatus(e, () => { e.tracker.output(performance.now()); return e.tracker.takeRenotify() ? 'renotify' : undefined; }, 'output');
      }
      // Live output only (a replay never comes through here): a failed Codex turn prints a red error line and fires no hook.
      if (e.codex) {
        const failure = e.scanner.feed(m.data);
        if (failure) this.setStatus(e, () => e.tracker.failure(failure, performance.now()), 'output');
      }
    }
  }

  /** Tells the pty host that this output was parsed (or dropped), so it can keep sending (flow control). */
  private ack(m: HostToRenderer): void {
    if (m.t !== 'data') return;
    // One message per cell per tick instead of one per output chunk.
    // Characters for the Electron host, bytes for the Tauri host (its frames say how many).
    const pending = (this.acks.get(m.id) ?? 0) + (m.bytes ?? m.data.length);
    this.acks.set(m.id, pending);
    // A trickle (agents printing) is acked every TRICKLE_ACK_MS: every ack is an IPC call, and the 8 ms tick made about 60 calls
    // a second with 20 busy cells or 8 in a minimized window (R2), while the host only needs the acks once a terminal gets near
    // its FlowGate high water (1 MiB). Anything bigger is acked at the normal pace, so a flood is never held back by the slower tick.
    const delay = pending < TRICKLE_ACK_BYTES ? TRICKLE_ACK_MS : 8;
    if (this.ackTimer !== null && delay < this.ackDelay) { clearTimeout(this.ackTimer); this.ackTimer = null; }
    if (this.ackTimer === null) {
      this.ackDelay = delay;
      this.ackTimer = setTimeout(() => {
        this.ackTimer = null;
        for (const [id, chars] of this.acks) this.post({ t: 'ack', id, chars });
        this.acks.clear();
      }, delay);
    }
  }
  private ackDelay = 8;

  /**
   * The replay is parsed at the sizes the pty had when it was written (see shared/replay), and only then is the terminal fitted
   * to its box: one fit and at most one pty resize, after the replay (a detached window's grid is narrower or wider).
   */
  private writeReplay(e: Entry, data: string, sizes?: ReplaySize[]): void {
    const segments = replaySegments(data, sizes);
    const ptySize = finalReplaySize(segments);
    e.replaying++;
    e.replayMarks = null; // a replay is the whole history: only its own marks count
    writeReplaySegments(e.term, segments, () => {
      e.replaying--;
      if (ptySize) { e.lastSize = ptySize; e.ptyLive = true; } // what the pty has now: the fit below resizes it when the box differs
      if (e.replaying > 0 || this.entries.get(e.id) !== e) return;
      // The shell still runs where the history left it (at its prompt, or in a command): the status starts from there.
      const marks = e.replayMarks;
      e.replayMarks = null;
      if (marks) this.setStatus(e, () => e.tracker.replayedMarks(marks, performance.now()), 'shell');
      if (ptySize || e.refitAfterReplay) {
        e.refitAfterReplay = false;
        if (this.fitHolds > 0) this.heldFits.add(e); else this.refit(e);
      }
      if (startsInAlternateScreen(data) && this.inAlternate(e)) this.redraw(e);
      // The theme may have changed while the history was read, or before this window had the terminal.
      if (e.followsGround) this.tellGround(e);
    });
  }

  /** Makes a full-screen program draw its whole screen again: one row less for a moment (a size that stays the same says nothing). */
  private redraw(e: Entry): void {
    if (e.term.rows < 3) return;
    const resize = (rows: number) => {
      e.tracker.environment(performance.now());
      this.post({ t: 'resize', id: e.id, cols: e.term.cols, rows });
    };
    resize(e.term.rows - 1);
    setTimeout(() => { if (this.entries.get(e.id) === e) resize(e.term.rows); }, REDRAW_MS);
  }

  has(cellId: string): boolean {
    return this.entries.has(cellId);
  }

  /** The process of the cell ended in this page, with or without a terminal here, and none was started since. */
  hasEnded(cellId: string): boolean {
    return this.exited.has(cellId);
  }

  /** When the user last typed into the cell's terminal (performance.now()); -Infinity when never. */
  typedAt(cellId: string): number {
    return this.entries.get(cellId)?.typedAt ?? -Infinity;
  }

  /** Precise signals (Claude hooks, the Codex notify hook) drive the cell's status. */
  hooked(cellId: string): boolean {
    return this.entries.get(cellId)?.tracker.isHooked ?? false;
  }

  /**
   * 1.3.0: Codex was started with its prompt on the command line (see StatusTracker.promptGiven); Claude's hooks say more.
   * `resumed`: in a conversation that goes on.
   */
  promptGiven(cellId: string, resumed = false): void {
    const e = this.entries.get(cellId);
    if (e?.codex) this.setStatus(e, () => e.tracker.promptGiven(resumed), 'output');
  }

  /** 1.3.0: the turn that Codex was started with goes on, as far as anybody knows. */
  givenTurn(cellId: string): boolean {
    return this.entries.get(cellId)?.tracker.givenTurn ?? false;
  }

  /**
   * 1.3.0: this window shows a terminal that runs already. Until it hears what is known of its CLI (`takeOver`), that is
   * unknown here, and the hooks of the CLI wait.
   */
  awaitSignals(cellId: string): void {
    const e = this.entries.get(cellId);
    if (!e || e.remote) return;
    e.unknown = true;
    e.held = [];
  }

  /** 1.3.0: nothing may be typed into the cell by itself: this window does not know yet what its CLI does. */
  isUnknown(cellId: string): boolean {
    return this.entries.get(cellId)?.unknown === true;
  }

  /**
   * 1.3.0: the running CLI of a cell whose terminal this window took over, as the window before knew it, and what it said when
   * nobody listened. `null`: nobody knows; the next hook tells.
   */
  takeOver(cellId: string, known: CellSignals | null): void {
    const e = this.entries.get(cellId);
    if (!e || e.remote) return;
    const held = e.held ?? [];
    e.held = undefined;
    if (known) {
      e.unknown = false;
      this.setStatus(e, () => e.tracker.takeOver(known, performance.now()), 'restore');
      if (known.draft && e.typedAt === undefined) {
        // After the turn end that was just restored: the text is still in the prompt line.
        e.typedAt = performance.now() + 1;
        e.typedEnter = false;
        e.draft = true;
      }
    }
    // A hook that came on its own after the question was put may be in the answer too.
    const missed = (known?.missed ?? []).map(({ event, info }) => ({ event, info: info ?? undefined }));
    const heard = new Set(missed.map((hook) => JSON.stringify(hook)));
    const late = [...missed, ...held.filter((hook) => !heard.has(JSON.stringify(hook)))];
    // Of the turns that Codex ended meanwhile only the last one counts: at one moment they would look like a turn that went on
    // after its first end, and the thread of the cell like that of a sub-agent.
    const lastEnd = late.map(({ info }) => info?.codex === true).lastIndexOf(true);
    late.forEach(({ event, info }, i) => { if (!info?.codex || i === lastEnd) this.hook(cellId, event, info); });
    if (missed.length) e.tracker.doubt();
  }

  /** 1.3.0: the CLI of the agent cell ended: its plain shell is back, also after commands that the user ran there since. */
  cliEnded(cellId: string): boolean {
    return this.entries.get(cellId)?.tracker.cliGone ?? false;
  }

  /**
   * 1.3.0: in the shell of a CLI that ended runs a program that takes a prompt as one paste, as a CLI does that the user started
   * there by hand. Any other command leaves what is typed to the shell, which runs it next.
   */
  takesPromptByHand(cellId: string): boolean {
    return this.entries.get(cellId)?.tracker.runsCommand === true && this.bracketedPaste(cellId);
  }

  /**
   * 1.3.0: an earlier page said that the CLI does not work, and its prompt line does not show (yet): the history is still being
   * drawn, or a question came that nobody heard. Other providers have no prompt line that unimux knows.
   */
  isStale(cellId: string): boolean {
    const e = this.entries.get(cellId);
    if (!e || !e.agent || e.approximate || e.remote) return false;
    return e.tracker.isTaken && e.tracker.status !== 'working' && !e.tracker.cliGone && !this.promptLine(cellId);
  }

  /** 1.3.0: the CLI itself said that it waits (StatusTracker.isSure); else the screen has to show its prompt line. */
  isSure(cellId: string): boolean {
    return this.entries.get(cellId)?.tracker.isSure ?? false;
  }

  /** 1.3.0: the screen of a running Claude Code or Codex shows a dialog that takes the keys, whatever its status says. */
  asks(cellId: string): boolean {
    const e = this.entries.get(cellId);
    if (!e || !e.agent || e.approximate || e.remote || e.replaying > 0 || (e.tracker.cliGone && !e.tracker.runsCommand)) return false;
    return asksOnScreen(e.codex, this.promptScreen(e));
  }

  /** What the screen shows and where its cursor stands. */
  private promptScreen(e: Entry): PromptScreen {
    const { cursorX, cursorY, baseY } = e.term.buffer.active;
    const line = e.term.buffer.active.getLine(baseY + cursorY);
    let hint = false;
    for (let x = cursorX; x < e.term.cols; x++) {
      const cell = line?.getCell(x);
      if (!cell?.getChars().trim()) continue;
      hint = cell.isDim() !== 0;
      if (!hint) break;
    }
    return { rows: this.screenRows(e), cursorRow: cursorY, cursorCol: cursorX, hint };
  }

  /**
   * 1.3.0: the prompt line that the screen of a running Claude Code or Codex shows right now (shared/promptLine.ts); null for
   * other cells, for a Claude Code that did not report its start, for a Codex that draws and while something else takes the keys.
   */
  promptLine(cellId: string): PromptLine {
    const e = this.entries.get(cellId);
    if (!e || !e.agent || e.approximate || e.remote || e.replaying > 0) return null;
    if (e.tracker.cliGone || !(e.codex || e.tracker.isUp)) return null;
    // No hook tells that Codex works, but then it draws all the time.
    if (e.codex && performance.now() - (e.outputAt ?? -Infinity) < GAP_MS) return null;
    return promptLine(e.codex, this.promptScreen(e));
  }

  /** The program in the terminal switched bracketed paste on: a multi-line paste arrives as one block. */
  bracketedPaste(cellId: string): boolean {
    return this.entries.get(cellId)?.term.modes.bracketedPasteMode ?? false;
  }

  ensure(cellId: string, opts: EnsureOptions): Entry {
    const existing = this.entries.get(cellId);
    if (existing) {
      existing.agent = opts.agent;
      existing.codex = opts.codex === true;
      existing.tracker.setCodex(existing.codex);
      existing.tracker.setAgent(existing.agent);
      existing.approximate = opts.approximate === true;
      // A profile switch away from a provider with its own idle time goes back to the default.
      if (opts.idleMs !== undefined) existing.tracker.setQuietMs(opts.idleMs);
      else if (existing.idleMs !== undefined) existing.tracker.setQuietMs(DEFAULT_QUIET_MS);
      existing.idleMs = opts.idleMs;
      const remote = opts.remote === true;
      if (existing.remote !== remote) {
        existing.remote = remote;
        existing.term.options.windowsPty = remote || window.mc.platform !== 'win32' ? {} : { backend: 'conpty', buildNumber: this.buildNumber || 26100 };
        existing.term.options.reflowCursorLine = !remote && window.mc.platform === 'win32';
        this.syncAddon(existing);
      }
      return existing;
    }
    this.disposed.delete(cellId);
    const host = document.createElement('div');
    host.className = 'term-host';
    this.staging.appendChild(host);

    const look = terminalLook(currentTheme());
    const openLink = (event: MouseEvent, address: string) => {
      event.preventDefault();
      if (entry.press) moveTo(entry.press, event.clientX, event.clientY);
      if (entry.press?.hasMoved) return;
      void confirmTerminalLink(address);
    };
    const term = new Terminal({
      theme: look.colors,
      linkHandler: { activate: openLink },
      fontFamily: FONT,
      fontSize: opts.fontSize,
      lineHeight: 1.1,
      cursorBlink: true,
      scrollback: this.scrollback,
      allowProposedApi: true,
      // ConPTY reflows its own buffer on a resize, the line with the cursor too, and does not redraw it: xterm has to reflow
      // that line as well, or the next output lands where ConPTY thinks the reflowed prompt ends (text over the old prompt).
      ...(window.mc.platform === 'win32' && opts.remote !== true ? { windowsPty: { backend: 'conpty' as const, buildNumber: this.buildNumber || 26100 }, reflowCursorLine: true } : {}),
      ...(opts.cols && opts.rows ? { cols: opts.cols, rows: opts.rows } : {}),
      rightClickSelectsWord: false,
      // A program that takes the mouse gets the drags too: Shift, on a Mac Option, selects in the terminal instead.
      macOptionClickForcesSelection: true,
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: look.contrast,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    // After xterm's own links (OSC 8), which win where both see one.
    term.registerLinkProvider({ provideLinks: (row, found) => found(linksAt(term, row).map(({ url, range }) => ({ text: url, range, activate: (event) => openLink(event, url) }))) });
    if (opts.remote !== true) term.registerLinkProvider({ provideLinks: (row, found) => void this.fileLinks(entry, row).then(found) });
    term.open(host);
    // Measured and opened: from now on it waits out of the layout until a cell shows it.
    this.parking.appendChild(host);
    this.skipHiddenSelectionRedraws(term);
    // Both renderers lay out WebGL's cell width: a context that comes or goes never changes the columns (shared/cellWidth.ts).
    snapCharWidth(term);

    const entry: Entry = {
      id: cellId, term, fit, look, webgl: null, shownAt: 0, createdAt: performance.now(), outputAt: undefined, webglChangedAt: undefined, webglBlockedUntil: undefined, webglGl: null, webglGrantedAt: -Infinity, webglLosses: 0, host, tracker: new StatusTracker(), win32: false, agent: opts.agent,
      codex: opts.codex === true, approximate: opts.approximate === true, idleMs: opts.idleMs, scanner: new FailureScanner(), guard: new MouseFloodGuard(), commands: new CommandMarks(term), infer: new AgentInference(window.mc.platform === 'win32' && opts.remote !== true), attachedTo: null, resizeObs: null, replaying: 0, replayMarks: null, refitAfterReplay: false, ptyLive: false, lastSize: { cols: term.cols, rows: term.rows },
      parkedSelection: null, applySelection: null, remote: opts.remote === true, addon: null, askEpoch: 0,
      // No scrollbar syncs (and no frames for them) while nobody sees it: a minimized window or a terminal parked off any cell
      // (`entry` is read at sync time, after it is built). attach() and setWindowShown resume it.
      unsyncViewport: coalesceViewportSync(term, host, undefined, () => !this.windowShown || entry.attachedTo === null),
      start: new StartWatch(), startTimer: null,
    };
    const wake = () => this.wakeCursor(entry);
    for (const type of ['keydown', 'paste', 'focusin'] as const) host.addEventListener(type, wake, { capture: true, passive: true });
    for (const type of ['keydown', 'paste'] as const) host.addEventListener(type, () => { entry.usedAt = performance.now(); }, { capture: true, passive: true });
    host.addEventListener('mousedown', (ev) => this.mouseDown(entry, ev), { capture: true });
    entry.tracker.setCodex(entry.codex);
    entry.tracker.setAgent(entry.agent);
    if (opts.idleMs !== undefined) entry.tracker.setQuietMs(opts.idleMs);
    entry.tracker.onBind = (thread) => this.bindListeners.forEach((l) => l(cellId, thread));
    entry.tracker.bgGuard = () => this.screenWaits(entry);
    entry.tracker.codexScreen = () => codexShows(this.promptScreen(entry));
    // Prompt marks say "a command runs" only; a full-screen program, an agent typed by hand or a command run in an agent cell
    // after its CLI ended is judged by its output (see StatusTracker.output).
    entry.tracker.interactiveGuard = () => this.inAlternate(entry) || entry.agent || entry.infer.agent !== null;
    this.entries.set(cellId, entry);
    this.syncAddon(entry);
    this.statusTimer ??= setInterval(() => this.tickStatuses(), 400);
    this.deferParkedSelection(entry);
    this.schedulePrewarm();

    // ConPTY asks its host terminal for win32-input-mode with CSI ? 9001 h.
    const setW32 = (on: boolean) => (params: (number | number[])[]) => {
      if (this.conpty(entry) && params.includes(9001)) entry.win32 = on;
      return false; // let xterm process the remaining modes
    };
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, setW32(true));
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, setW32(false));
    // xterm does not know these: a program that wants to be told when the ground turns light or dark, and one that asks now. A
    // replay is history: a mode it switched on still counts, a question in it had its answer.
    const setFollows = (on: boolean) => (params: (number | number[])[]) => {
      if (params.includes(2031)) entry.followsGround = on;
      return false;
    };
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, setFollows(true));
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, setFollows(false));
    // A full reset (`reset` after a program that crashed) ends the wish too.
    term.parser.registerEscHandler({ final: 'c' }, () => { entry.followsGround = false; return false; });
    term.parser.registerCsiHandler({ prefix: '?', final: 'n' }, (params) => {
      if (params[0] !== 996) return false;
      if (entry.replaying === 0) this.tellGround(entry);
      return true;
    });
    // A program that switches mouse tracking on again is alive and wants the reports: lift a flood mute.
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
      if (params.some((p) => typeof p === 'number' && p >= 1000 && p <= 1003)) entry.guard.reset();
      return false;
    });
    // 1.1.5: the launch line starts with a clear (startScreen.ts): an erase of the display while the launch line is on screen
    // is that clear, the CLI comes next. Looked at only while a start card waits for it; xterm still erases as usual.
    term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (entry.start.awaitingClear && entry.replaying === 0 && (params[0] === 2 || params[0] === 3)) {
        this.startStep(entry, entry.start.cleared(performance.now(), showsLaunchLine(this.bufferLines(entry))));
      }
      return false;
    });
    // 1.2.0, Windows: an agent CLI started without a shell has no launch line to clear; its terminal says so instead.
    term.parser.registerOscHandler(AGENT_START_OSC, (payload) => {
      if (payload === AGENT_START_PAYLOAD && entry.start.awaitingClear && entry.replaying === 0) {
        this.startStep(entry, entry.start.cleared(performance.now(), true));
      }
      return true;
    });
    // A program with a selection of its own (Claude Code on its full screen) hands the text over; a replay is history.
    term.parser.registerOscHandler(52, (payload) => {
      const text = entry.replaying === 0 && performance.now() - Math.max(entry.usedAt ?? -Infinity, entry.typedAt ?? -Infinity) < CLIPBOARD_AFTER_USE_MS ? clipboardText(payload) : null;
      if (text) window.mc.clipboardWrite(text);
      return true;
    });
    // Codex (tui.notifications) and others signal "needs attention" with OSC 9.
    term.parser.registerOscHandler(9, (payload) => {
      // 9;4;... = progress, 9;9;... = cwd reporting (oh-my-posh etc.) - not notifications.
      if (payload.startsWith('9;')) {
        entry.infer.reportCwd(payload.slice(2));
        if (entry.remote) this.remoteCwds.set(cellId, trackOsc99(this.remoteCwds.get(cellId) ?? EMPTY_CWD, parseOsc99(payload.slice(2))));
      }
      if (/^(4|9);/.test(payload)) return true;
      if (entry.agent && entry.replaying === 0) this.setStatus(entry, () => entry.tracker.osc9(), 'osc9');
      return true;
    });
    // OSC 7 (file://host/path): the folder of a remote shell, for "Otwórz SFTP tutaj" (0.9.8). Local shells are not asked.
    term.parser.registerOscHandler(7, (payload) => {
      if (entry.remote) this.remoteCwds.set(cellId, trackOsc7(this.remoteCwds.get(cellId) ?? EMPTY_CWD, parseOsc7(payload)));
      return true;
    });
    // Prompt marks of the shell (OSC 133, and VS Code's OSC 633 from a remote shell set up for it): command running vs at the
    // prompt, the exit code, and an agent CLI that ended back to its shell (shellIntegration.ts). A replay is history, not news.
    const shellMark = (payload: string) => {
      const mark = parseShellMark(payload);
      // The program that wanted to hear of the ground is gone, maybe without a word: a prompt would print the report.
      if (mark?.kind === 'D') entry.followsGround = false;
      if (mark) entry.commands.mark(mark.kind);
      if (mark && entry.replaying === 0) {
        this.setStatus(entry, () => entry.tracker.shellMark(mark.kind, performance.now(), mark.code), 'shell');
        // The shell's prompt back during a start: the CLI ended (the lines are read before the prompt is drawn).
        this.startStep(entry, entry.start.shellMark(mark.kind, mark.code, performance.now(), () => this.bufferLines(entry)));
      } else if (mark && mark.kind !== 'D') {
        const seen = entry.replayMarks;
        entry.replayMarks = { last: mark.kind, sawStart: (seen?.sawStart ?? false) || mark.kind === 'C', prompts: (seen?.prompts ?? 0) + (mark.kind === 'A' ? 1 : 0) };
      }
      return true;
    };
    term.parser.registerOscHandler(133, shellMark);
    term.parser.registerOscHandler(633, shellMark);
    term.onBell(() => {
      if (entry.agent && entry.replaying === 0) this.setStatus(entry, () => entry.tracker.osc9(), 'osc9');
    });

    term.onTitleChange((title) => {
      if (!entry.agent) entry.infer.title(title, performance.now());
      // A provider TUI that shows its work in the title (a spinner frame, "working"): that counts as output.
      if (entry.approximate && entry.replaying === 0 && titleBusy(title) === true) this.setStatus(entry, () => entry.tracker.output(performance.now()), 'output');
    });
    term.attachCustomKeyEventHandler((ev) => this.handleKey(entry, ev));
    term.onData((d) => {
      if (entry.replaying > 0) return;
      // A shell that prints every mouse report (the CLI died and left tracking on) must not be fed more of them.
      if (isMouseReport(d)) {
        const wasTripped = entry.guard.tripped;
        if (entry.guard.report(performance.now(), d, this.inAlternate(entry))) {
          if (!wasTripped) this.mouseFlood(entry);
          return;
        }
        const steady = entry.isPressed ? steadyReport(entry.press, d) : d;
        if (steady === null) return;
        d = steady;
      }
      // Focus / mouse reports (a click on the cell) and device replies are the terminal's, not the user's: they must not
      // count as typing (neither here nor for the pty host's output window), and the redraw they make the agent do must not
      // count as work.
      const typed = isUserInput(d);
      // The cell is asked to start and its process is not there: nobody gets these keys (or, at a restart, the old process that
      // is about to go, whose question nobody sees any more), so they count as nothing typed either.
      if (typed && this.restartMute.muted(cellId)) return;
      if (typed) {
        this.inferInput(entry, d);
        // Its line breaks are no Enter.
        const isPaste = d.startsWith('\x1b[200~');
        if (!this.isPasting) this.ownInput(entry, ownText(d), !isPaste && d.includes('\r'));
        this.userInput(entry, d.includes('\r'), d === '\x1b' || d === '\x03');
        if (isPaste) this.noteDraft(entry, true);
      }
      else if (isFocusOrMouseReport(d)) entry.tracker.terminalReply(performance.now());
      this.post(typed ? { t: 'write', id: cellId, data: d } : { t: 'write', id: cellId, data: d, reply: true });
    });
    term.onScroll(() => this.scrolled(entry));
    term.onResize(() => this.scrolled(entry));
    // Binary data is a mouse report in the X10 encoding: a terminal reply.
    term.onBinary((d) => entry.replaying === 0 && this.post({ t: 'write', id: cellId, data: d, reply: true }));

    // A wheel gesture sends many events: the size follows each one, the fit (reflow + pty resize) runs once per frame.
    let zoomFrame = 0;
    host.addEventListener('wheel', (ev) => {
      if (!ev.ctrlKey && !(window.mc.platform === 'darwin' && ev.metaKey)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const size = Math.max(8, Math.min(32, (term.options.fontSize ?? 13) + (ev.deltaY < 0 ? 1 : -1)));
      term.options.fontSize = size;
      if (!zoomFrame) zoomFrame = requestAnimationFrame(() => { zoomFrame = 0; this.refit(entry); });
      opts.onFontSize?.(size);
    }, { passive: false, capture: true });

    host.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (term.hasSelection()) {
        window.mc.clipboardWrite(term.getSelection());
        term.clearSelection();
      } else {
        this.pasteFromClipboard(entry);
      }
    });

    const queued = this.pending.get(cellId);
    if (queued) {
      this.pending.delete(cellId);
      // Without its start the queue says nothing of the modes the program switched on: the host has them (while the process runs).
      const isCut = this.cutPending.delete(cellId) && this.port !== null && !this.exited.has(cellId);
      if (isCut) this.post({ t: 'replay', id: cellId });
      else for (const q of queued) {
        if (q.replay) this.writeReplay(entry, q.data, q.sizes);
        else term.write(q.data);
      }
    }
    return entry;
  }

  /**
   * xterm's DOM renderer (what a parked terminal falls back to) redraws every row on each selection refresh, which
   * output triggers on every scroll, and it ignores the "not visible" pause. A parked cell therefore burned CPU
   * rebuilding invisible DOM. While parked we keep only the newest selection state and apply it on attach.
   * Relies on xterm internals, so it quietly does nothing if they change.
   */
  private deferParkedSelection(entry: Entry): void {
    const rs = (entry.term as unknown as { _core?: { _renderService?: { handleSelectionChanged?: (...a: unknown[]) => void } } })._core?._renderService;
    const original = rs?.handleSelectionChanged;
    if (!rs || typeof original !== 'function') return;
    entry.applySelection = (args) => original.apply(rs, args);
    rs.handleSelectionChanged = (...args: unknown[]) => {
      if (entry.attachedTo) original.apply(rs, args);
      else entry.parkedSelection = args;
    };
  }

  /** Settings > Terminal: what the mouse selects is copied at once. */
  private copiesSelection = true;

  setCopyOnSelect(on: boolean): void {
    this.copiesSelection = on;
  }

  /** Finds the files among what a terminal names, and opens one (cellFiles.ts): the manager knows neither the disk nor the editor. */
  files: CellFiles | null = null;

  /**
   * The files that row `row` names, as links (1.3.1). A click opens one in a shell whose terminal has the keyboard already: the
   * click that only brings you to a cell opens nothing. In a program that takes the mouse the click is the program's, and
   * Ctrl (Command on a Mac) with a click opens the file; the line under it shows when it would.
   */
  private async fileLinks(entry: Entry, row: number): Promise<ILink[] | undefined> {
    const { term } = entry;
    const paths = this.files ? pathsAt(term, row) : [];
    if (!paths.length) return undefined;
    const files = await this.files!.find(entry.id, paths.map((path) => path.text), this.folderOf(entry, row)).catch(() => []);
    const opens = (ev: MouseEvent | KeyboardEvent) => (window.mc.platform === 'darwin' ? ev.metaKey : ev.ctrlKey) || term.modes.mouseTrackingMode === 'none';
    const links = paths.flatMap(({ text, range }, i): ILink[] => {
      const file = files[i];
      if (!file) return [];
      const isFree = term.modes.mouseTrackingMode === 'none';
      let stop = () => {};
      const link: ILink = {
        text, range, decorations: { underline: isFree, pointerCursor: isFree },
        activate: (ev) => {
          if (entry.press) moveTo(entry.press, ev.clientX, ev.clientY);
          if (entry.press?.hasMoved || !opens(ev) || (!entry.hadKeyboard && !(ev.ctrlKey || ev.metaKey))) return;
          this.files?.open(entry.id, file);
        },
        hover: (ev) => {
          const show = (e: MouseEvent | KeyboardEvent) => { if (link.decorations) link.decorations.underline = link.decorations.pointerCursor = opens(e); };
          queueMicrotask(() => show(ev)); // xterm puts its own decorations in place after this call
          stop();
          window.addEventListener('keydown', show, true);
          window.addEventListener('keyup', show, true);
          stop = () => { window.removeEventListener('keydown', show, true); window.removeEventListener('keyup', show, true); };
        },
        leave: () => stop(),
        dispose: () => stop(),
      };
      return [link];
    });
    return links.length ? links : undefined;
  }

  /** Where a relative name in row `row` starts: the folder an agent was started in by hand, else the one the shell's prompt names. */
  private folderOf(entry: Entry, row: number): string | undefined {
    if (entry.agent) return undefined;
    return (entry.infer.agent && entry.infer.cwd) || folderAt(entry.term, row);
  }

  /** The files the newest output of a cell names, the newest first (the palette). */
  async recentFiles(cellId: string): Promise<CellFile[]> {
    const entry = this.entries.get(cellId);
    if (!entry || entry.remote || !this.files) return [];
    const { length } = entry.term.buffer.active;
    const files = await this.files.find(cellId, recentPaths(entry.term), this.folderOf(entry, length)).catch(() => []);
    const seen = new Set<string>();
    return files.flatMap((file) => {
      const key = `${file?.path}:${file?.line}`;
      if (!file || seen.has(key)) return [];
      seen.add(key);
      return [file];
    });
  }

  private endPress: (() => void) | null = null;

  /**
   * The left button: a selection made with it is copied when it is released, wherever that is. The right one copies or pastes
   * (`contextmenu` in ensure), so a program that takes the mouse does not hear of it: Claude Code pasted a second time.
   */
  private mouseDown(entry: Entry, ev: MouseEvent): void {
    const { term } = entry;
    entry.usedAt = performance.now();
    if (ev.button === 2 && term.modes.mouseTrackingMode !== 'none') {
      ev.stopPropagation();
      ev.preventDefault();
      term.focus();
      return;
    }
    if (ev.button !== 0) return;
    this.endPress?.();
    const press = entry.press = pressAt(ev.clientX, ev.clientY);
    entry.isPressed = true;
    entry.hadKeyboard = document.activeElement === term.textarea;
    // Before xterm hears of the same event.
    const moved = (e: MouseEvent) => moveTo(press, e.clientX, e.clientY);
    window.addEventListener('mousemove', moved, { capture: true, passive: true });
    let hasChanged = false;
    const selection = term.onSelectionChange(() => { hasChanged = true; });
    const released = (e: MouseEvent) => {
      entry.usedAt = performance.now();
      moved(e);
      // xterm finishes the selection in its own listener of this event.
      setTimeout(() => {
        this.endPress?.();
        if (hasChanged && this.copiesSelection && term.hasSelection()) window.mc.clipboardWrite(term.getSelection());
      }, 0);
    };
    this.endPress = () => { this.endPress = null; entry.isPressed = false; selection.dispose(); window.removeEventListener('mousemove', moved, true); window.removeEventListener('mouseup', released, true); };
    window.addEventListener('mouseup', released, { capture: true, once: true });
  }

  private handleKey(entry: Entry, ev: KeyboardEvent): boolean {
    if (entry.addon && !entry.addon.key(ev)) return false;
    const { term } = entry;
    const ctrl = ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.getModifierState('AltGraph');
    const command = window.mc.platform === 'darwin' && ev.metaKey && !ev.ctrlKey && !ev.altKey;

    if (ev.type === 'keydown' && (ctrl || command)) {
      // Copy: Ctrl+C with a selection, Ctrl+Shift+C always.
      if (ev.code === 'KeyC' && (term.hasSelection() || ev.shiftKey || command)) {
        if (term.hasSelection()) window.mc.clipboardWrite(term.getSelection());
        term.clearSelection();
        ev.preventDefault();
        return false;
      }
      // Paste text; without text in the clipboard (e.g. an image) forward the key so the app
      // (Claude image paste) can handle it.
      if (ev.code === 'KeyV') {
        ev.preventDefault();
        const key = { type: 'keydown', code: ev.code, key: ev.key, ctrlKey: true, altKey: false, shiftKey: ev.shiftKey };
        void window.mc.clipboardRead().then((text) => {
          if (text) entry.term.paste(text);
          else if (entry.win32) this.post({ t: 'write', id: entry.id, data: encodeWin32Key(key)! + encodeWin32Key({ ...key, type: 'keyup' })! });
          else this.post({ t: 'write', id: entry.id, data: '\x16' });
        });
        return false;
      }
    }
    if (entry.win32) {
      if (ev.type !== 'keydown' && ev.type !== 'keyup') return false;
      if (ev.isComposing || ev.keyCode === 229) return true; // IME
      const seq = encodeWin32Key(ev);
      if (!seq) return true;
      ev.preventDefault();
      if (ev.type === 'keydown' && !['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(ev.key)) {
        this.inferInput(entry, keySequence(ev));
        const isEnter = ev.code === 'Enter' || ev.code === 'NumpadEnter';
        this.ownInput(entry, ownText(ev.key === 'Backspace' ? ctrl || ev.altKey ? '\x17' : '\x7f' : keySequence(ev)), isEnter && !ev.shiftKey);
        this.userInput(entry, isEnter, ev.key === 'Escape' || (ctrl && ev.code === 'KeyC'));
      }
      this.post({ t: 'write', id: entry.id, data: seq });
      return false;
    }
    return true;
  }

  private pasteFromClipboard(entry: Entry): void {
    void window.mc.clipboardRead().then((text) => text && entry.term.paste(text));
  }

  /** Pastes text as one bracketed-paste block; `submit` presses Enter afterwards. */
  paste(cellId: string, text: string, submit: boolean, opts: { focus?: boolean } = {}): void {
    const e = this.entries.get(cellId);
    if (!e) return;
    this.isPasting = true;
    try {
      e.term.paste(text);
    } finally {
      this.isPasting = false;
    }
    // What the user sends themselves is theirs.
    if (!submit) this.ownInput(e, ownText(text), false);
    // Separate write so TUIs see Enter after the paste block, not inside it.
    if (submit) setTimeout(() => this.submit(cellId), 60);
    if (opts.focus !== false) e.term.focus();
  }

  /** Presses Enter in the cell (after a paste): counts as a submitted prompt for the status. */
  submit(cellId: string): void {
    const e = this.entries.get(cellId);
    if (!e) return;
    this.inferInput(e, '\r');
    e.wrote = 0;
    e.isAnswering = false;
    if (e.agent && !e.remote) window.mc.reportEntered(cellId, false);
    this.userInput(e, true);
    this.post({ t: 'write', id: cellId, data: e.win32 ? '\x1b[13;28;13;1;0;1_\x1b[13;28;13;0;0;1_' : '\r' });
  }

  /**
   * 1.2.8: presses a key `times` times in the cell for the app (renderer/loginResume.ts, sessionOwner.ts), as key events in a
   * win32-input-mode cell. Not the user's typing: the status and "typed since the turn end" stay as they are.
   */
  pressKey(cellId: string, code: keyof typeof PLAIN_KEYS, times = 1): boolean {
    const e = this.entries.get(cellId);
    if (!e || e.replaying > 0) return false;
    const key = { code, key: code, ctrlKey: false, altKey: false, shiftKey: false };
    const once = e.win32 ? `${encodeWin32Key({ ...key, type: 'keydown' })}${encodeWin32Key({ ...key, type: 'keyup' })}` : PLAIN_KEYS[code];
    this.post({ t: 'write', id: cellId, data: once.repeat(Math.max(1, times)) });
    return true;
  }

  /** 1.2.8: the rows of the cell's screen as drawn now (the active buffer), null while it replays or is gone. */
  screen(cellId: string): string[] | null {
    const e = this.entries.get(cellId);
    return e && e.replaying === 0 ? this.screenRows(e) : null;
  }

  attach(cellId: string, el: HTMLElement): void {
    const e = this.entries.get(cellId);
    if (!e || e.attachedTo === el) return;
    el.appendChild(e.host);
    e.attachedTo = el;
    this.repaint(e);
    e.shownAt = performance.now();
    e.host.style.display = this.windowShown ? '' : 'none';
    // The context first, then the fit below: the first frame and the first fit are WebGL's (see grantOnAttach).
    if (!this.grantOnAttach(e)) this.queueBalance();
    // Without a context the selection would be drawn twice (by the DOM renderer now, by WebGL a frame later): the balance
    // applies it once the terminal has its renderer (continueWebgl).
    if (e.parkedSelection && e.webgl) {
      e.applySelection?.(e.parkedSelection);
      e.parkedSelection = null;
    }
    e.resizeObs?.disconnect();
    let t: number | undefined;
    e.resizeObs = new ResizeObserver(() => {
      // The first report of every observation, and any report of a box that is the size the terminal was last fitted to,
      // changes nothing: a grid coming to the front fitted its cells again 25 ms later for nothing (about 0.5 ms each).
      if (e.fitBox === `${el.clientWidth}x${el.clientHeight}`) return;
      clearTimeout(t);
      if (this.fitHolds > 0) { this.heldFits.add(e); return; }
      t = window.setTimeout(() => { if (this.fitHolds > 0) this.heldFits.add(e); else this.queueFit(e); }, 25);
    });
    e.resizeObs.observe(el);
    // The fit waits until every terminal of this commit is in place (a microtask): fitting each one right after inserting it
    // made the browser lay out the page again for every cell (16 layouts, 26 ms, when a 16-cell grid came to the front).
    // Whoever needs the size before that (a spawn, size(), xterm()) gets the fit first (flushFits). It also stands for the
    // renderer fit a context granted above queued (refitForRenderer).
    this.fitQueue.delete(e);
    this.pendingFits.add(e);
    if (!this.fitsQueued) {
      this.fitsQueued = true;
      queueMicrotask(() => this.flushFits());
    }
    // The scrollbar syncs skipped while parked: queued for the next frame, so they run after the fit above (a microtask).
    // A hidden window resumes them when it shows (setWindowShown).
    if (this.windowShown) e.unsyncViewport?.resume();
    this.scrolled(e);
    if (this.focusOnAttach?.cellId === cellId) { const { onKeyboard } = this.focusOnAttach; this.focusOnAttach = null; this.giveKeyboard(e, onKeyboard); }
  }

  /** Terminals attached in this task whose fit is still due (see attach). */
  private pendingFits = new Set<Entry>();
  private fitsQueued = false;

  private flushFits(): void {
    this.fitsQueued = false;
    if (!this.pendingFits.size) return;
    const due = [...this.pendingFits];
    this.pendingFits.clear();
    for (const e of due) this.refit(e);
  }

  /** Terminals whose box changed (a resized window, panel or grid divider), fitted in the next frames (see runFits). */
  private fitQueue = new Set<Entry>();
  private fitFrame = 0;

  private queueFit(e: Entry): void {
    this.fitQueue.add(e);
    if (!this.fitFrame) this.fitFrame = requestAnimationFrame(() => this.runFits());
  }

  /**
   * A fit reflows the terminal's scrollback and resizes its canvas (a new drawing buffer): 2 to 10 ms each, so 15 cells of a
   * grid fitted after a window or panel resize held one frame for 35 to 50 ms. Each frame now fits for at most
   * FIT_BUDGET_MS (at least one terminal, the focused one first); the rest follow in the next frames.
   */
  private runFits(): void {
    this.fitFrame = 0;
    const started = performance.now();
    const focused = [...this.fitQueue].find((e) => document.activeElement === e.term.textarea);
    const order = focused ? [focused, ...[...this.fitQueue].filter((e) => e !== focused)] : [...this.fitQueue];
    let fitted = 0;
    for (const e of order) {
      if (fitted > 0 && performance.now() - started >= FIT_BUDGET_MS) break;
      this.fitQueue.delete(e);
      this.refit(e);
      fitted++;
    }
    if (this.fitQueue.size) this.fitFrame = requestAnimationFrame(() => this.runFits());
  }

  private fitHolds = 0;
  /** Terminals whose box changed while fits were held: each is fitted once when the last hold ends. */
  private heldFits = new Set<Entry>();

  /**
   * Holds the fitting of shown terminals while a panel edge or a grid divider is dragged: a fit reflows the whole
   * scrollback and makes the agent redraw, so it happens once when the drag ends instead of at every pause of the pointer.
   * Returns the release (calling it again does nothing).
   */
  holdFits(): () => void {
    this.fitHolds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.fitHolds = Math.max(0, this.fitHolds - 1);
      if (this.fitHolds > 0) return;
      for (const e of this.heldFits) this.queueFit(e);
      this.heldFits.clear();
    };
  }

  private balanceFrame = 0;
  /**
   * The contexts for terminals attached in one go (a grid that opens, a tab that comes to the front) are handed out once, in
   * the next animation frame, before it is drawn. A context and its shaders take tens of milliseconds each: created at every
   * attach, they held back the cells mounted after it (their spawns waited for the contexts of all the cells before them).
   * A new 12-cell grid showed its prompts after 588 ms with a 273 ms task, now after 540 ms with a 196 ms one.
   */
  private queueBalance(): void {
    if (this.balanceFrame) return;
    this.balanceFrame = requestAnimationFrame((frame) => {
      this.balanceFrame = 0;
      this.balanceWebgl(frame);
    });
  }

  /** A shown terminal draws through the DOM renderer and is not backing off. */
  private needsWebgl(): boolean {
    if (!this.windowShown) return false;
    const now = performance.now();
    for (const e of this.entries.values()) if (e.attachedTo && !e.webgl && !(e.webglBlockedUntil !== undefined && e.webglBlockedUntil > now)) return true;
    return false;
  }

  /**
   * Hands out the WebGL contexts within `webglLimit` (webglPool.ts): shown terminals first, the focused and busy ones before
   * quiet ones; a parked terminal keeps its context only while one is free. A shown terminal never thrashes: it keeps a new
   * context for a few seconds and at most one context per plan moves between cells on screen.
   */
  private balanceWebgl(frame?: number): void {
    if (!this.windowShown) return;
    const now = performance.now();
    const plan = planWebgl(this.webglCandidates(), this.webglLimit.limit, now);
    // A victim is given back only while it is where the plan saw it (a parked one shown again meanwhile keeps its context).
    this.planReleases = plan.release.map((id) => ({ id, attached: this.entries.get(id)?.attachedTo != null }));
    this.planGrants = plan.grant;
    // In an animation frame (queueBalance) the first slice is this frame's; from an event or a timer it waits for the next
    // frame, so one frame never gets two slices.
    if (frame !== undefined) this.continueWebgl(frame);
    else this.queueSlice();
  }

  private webglCandidates(): WebglCandidate[] {
    const focused = document.activeElement;
    return [...this.entries.values()].map((o) => ({
      id: o.id, hasWebgl: o.webgl !== null, attached: o.attachedTo !== null, shownAt: o.shownAt, createdAt: o.createdAt, focused: focused !== null && focused === o.term.textarea,
      outputAt: o.outputAt, changedAt: o.webglChangedAt, blockedUntil: o.webglBlockedUntil, keep: this.neighbours.has(o.id),
    }));
  }

  /** The cells of the grids next to the one on screen (webglPool.ts adjacentGridCells): they may hold a context while parked. */
  private neighbours = new Set<string>();

  setNeighbours(ids: readonly string[]): void {
    if (ids.length === this.neighbours.size && ids.every((id) => this.neighbours.has(id))) return;
    this.neighbours = new Set(ids);
    this.schedulePrewarm();
  }

  /**
   * Parked terminals not shown for WEBGL_PARKED_MS give their contexts back (webglPool.ts pickStale). Nothing on screen changes:
   * a parked terminal is not drawn and not fitted, and showing it again creates its context before its first frame (attach).
   */
  private releaseStale(): void {
    const now = performance.now();
    for (const id of pickStale(this.webglCandidates(), now)) {
      const e = this.entries.get(id);
      if (!e?.webgl || e.attachedTo) continue;
      this.releaseWebgl(e);
      e.webglChangedAt = now;
    }
  }

  /**
   * A terminal shown without a context gets one now, before its fit and its first frame (webglPool.ts planAttach), so it is
   * never drawn by the DOM renderer and never fitted at the DOM renderer's cell size (other columns, a pty resize). A parked
   * terminal may give its context up for it. Returns false when it has to wait for the per-frame plan.
   */
  private grantOnAttach(e: Entry): boolean {
    if (e.webgl || !this.windowShown) return e.webgl !== null;
    const now = performance.now();
    const plan = planAttach(this.webglCandidates(), e.id, this.webglLimit.limit, now);
    if (!plan.grant) return false;
    const victim = plan.release ? this.entries.get(plan.release) : undefined;
    if (victim?.webgl && !victim.attachedTo) { this.releaseWebgl(victim); victim.webglChangedAt = now; }
    this.createWebgl(e, now);
    return e.webgl !== null;
  }

  /** The last key press, paste or focus in a terminal (see wakeCursor). */
  private cursorWokeAt = -Infinity;
  private cursorTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * A focused terminal's blinking cursor redraws it about 1.7 times a second for as long as it sits there: after
   * CURSOR_IDLE_MS without a key, a paste or output it stops blinking (the cursor stays drawn) and blinks again at the next
   * key, paste or focus. One timer for the whole window; output only counts through `outputAt`, it arms nothing.
   */
  private wakeCursor(e: Entry): void {
    this.cursorWokeAt = performance.now();
    if (!e.term.options.cursorBlink) e.term.options.cursorBlink = true;
    this.cursorTimer ??= setTimeout(() => this.idleCursor(), CURSOR_IDLE_MS);
  }

  private idleCursor(): void {
    this.cursorTimer = null;
    const active = document.activeElement;
    let e: Entry | undefined;
    for (const x of this.entries.values()) if (x.term.textarea === active) { e = x; break; }
    // An unfocused terminal does not blink; it wakes up again when it gets the focus.
    if (!e || !e.term.options.cursorBlink) return;
    const idle = performance.now() - Math.max(this.cursorWokeAt, e.outputAt ?? -Infinity);
    if (idle < CURSOR_IDLE_MS) { this.cursorTimer = setTimeout(() => this.idleCursor(), CURSOR_IDLE_MS - idle); return; }
    e.term.options.cursorBlink = false;
  }

  private prewarmHandle = 0;
  /** The last key press, pointer press or wheel turn anywhere in the window (prewarming waits for a quiet moment). */
  private inputAt = -Infinity;
  private prewarmRetry: number | undefined;

  /**
   * Parked terminals of the grids next to the shown one (started in the background) and of grids shown in the last
   * WEBGL_PARKED_MS (their contexts were given back while the window was minimized) get their context in idle time, one per
   * idle callback, while plenty of the pool is free (webglPool.ts pickPrewarm); a grid nobody looked at gets none. Switching
   * to their grid then costs nothing: without it the contexts are created in the task that shows the grid (grantOnAttach).
   * Shown terminals always come first: nothing is prewarmed while a plan still hands out contexts.
   */
  private schedulePrewarm(): void {
    if (this.prewarmHandle || this.prewarmRetry !== undefined || typeof requestIdleCallback !== 'function') return;
    this.prewarmHandle = requestIdleCallback((deadline) => { this.prewarmHandle = 0; this.prewarmWebgl(deadline); });
  }

  private prewarmWebgl(deadline: IdleDeadline): void {
    if (!this.windowShown || this.planGrants.length) return;
    const now = performance.now();
    const id = this.prewarmPick(now);
    const e = id ? this.entries.get(id) : undefined;
    if (!e) return;
    if (deadline.timeRemaining() >= WEBGL_PREWARM_IDLE_MS || now - this.inputAt >= WEBGL_PREWARM_QUIET_MS) this.createWebgl(e, now);
    // Short idle periods (frames keep coming): the next one a little later rather than at every frame.
    this.prewarmRetry = window.setTimeout(() => { this.prewarmRetry = undefined; this.schedulePrewarm(); }, WEBGL_PREWARM_GAP_MS);
  }

  private queueSlice(): void {
    if (this.sliceFrame) return;
    this.sliceFrame = requestAnimationFrame((frame) => { this.sliceFrame = 0; this.continueWebgl(frame); });
  }

  /** The rest of the last plan, carried out over the next frames (see continueWebgl). */
  private planReleases: Array<{ id: string; attached: boolean }> = [];
  private planGrants: string[] = [];

  /**
   * Carries out the plan in slices: a context compiles its shaders synchronously (about 10 ms each), so a 12-cell grid
   * coming to the front created 12 of them in one frame (a 200 ms freeze on every tab or project switch). Each frame now
   * creates contexts for at most WEBGL_GRANT_BUDGET_MS (at least one, the most wanted first: focused, busy, then the rest);
   * the others draw with xterm's DOM renderer until their turn a frame or a few later.
   */
  private continueWebgl(frame: number): void {
    if (!this.windowShown) { this.planReleases = []; this.planGrants = []; return; }
    // Callbacks of one frame share its timestamp: a second slice in the same frame waits for the next one.
    if (frame === this.lastSlice) { this.queueSlice(); return; }
    this.lastSlice = frame;
    const started = performance.now();
    const limit = this.webglLimit.limit;
    let held = 0;
    for (const e of this.entries.values()) if (e.webgl) held++;
    const releaseOne = (): boolean => {
      while (this.planReleases.length) {
        const { id, attached } = this.planReleases.shift()!;
        const victim = this.entries.get(id);
        if (!victim?.webgl || (victim.attachedTo !== null) !== attached) continue;
        this.releaseWebgl(victim);
        victim.webglChangedAt = started;
        held--;
        return true;
      }
      return false;
    };
    // A lowered limit: the excess goes at once.
    while (held > limit && releaseOne()) { /* released */ }
    let granted = 0;
    while (this.planGrants.length) {
      if (granted > 0 && performance.now() - started >= WEBGL_GRANT_BUDGET_MS) break;
      const e = this.entries.get(this.planGrants[0]);
      if (!e || e.webgl || !e.attachedTo) { this.planGrants.shift(); continue; }
      if (held >= limit && !releaseOne()) { this.planGrants = []; break; }
      this.planGrants.shift();
      this.createWebgl(e, performance.now());
      if (e.webgl) held++;
      granted++;
    }
    if (!this.planGrants.length) this.planReleases = [];
    // A selection that changed while a terminal was parked is drawn once it has its renderer for good (see attach).
    for (const e of this.entries.values()) {
      if (e.parkedSelection && e.attachedTo && (e.webgl || !this.planGrants.includes(e.id))) {
        e.applySelection?.(e.parkedSelection);
        e.parkedSelection = null;
      }
    }
    if (this.planGrants.length) this.queueSlice();
  }

  private sliceFrame = 0;
  private lastSlice = -1;

  /**
   * xterm redraws the selection after every scroll of the buffer (`onScroll` -> SelectionService.refresh -> a frame later
   * `handleSelectionChanged`), and the DOM renderer answers that by drawing all its rows, paused or not. A window nobody sees
   * draws its terminals with the DOM renderer (the contexts were given back, setWindowShown), and WebView2 keeps running
   * animation frames for a minimized window (Electron stopped them): 8 busy cells in a minimized window cost the renderer about
   * 18 percent of a core in row building and glyph width measuring for output nobody sees. While the window is not shown, a
   * redraw of a selection that was empty and still is gets skipped; showing the window refreshes every row anyway (xterm's
   * paused refresh).
   */
  private skipHiddenSelectionRedraws(term: Terminal): void {
    const selection = (term as unknown as { _core?: { _selectionService?: { refresh?: (linux?: boolean) => void; hasSelection?: boolean } } })._core?._selectionService;
    const refresh = selection?.refresh;
    if (!selection || typeof refresh !== 'function') return;
    // Only a redraw that changes nothing is skipped: the last one that went through drew no selection either.
    let drawnEmpty = false;
    selection.refresh = (linux?: boolean) => {
      const empty = !selection.hasSelection;
      if (!this.windowShown && empty && drawnEmpty) return;
      drawnEmpty = empty;
      refresh.call(selection, linux);
    };
  }

  /**
   * Gives a terminal's context back. A disposed WebglAddon leaves its context to the garbage collector, and until then
   * Chromium still counts it (and may evict a live one for it): the context is lost explicitly first.
   */
  private releaseWebgl(e: Entry): void {
    const { webgl, webglGl } = e;
    if (!webgl) return;
    e.webgl = null;
    e.webglGl = null;
    loseGl(webglGl);
    try { webgl.dispose(); } catch { /* the canvas is gone with the context */ }
    this.refitForRenderer(e);
  }

  /**
   * The WebGL renderer rounds the cell width to device pixels (7.61 px with the DOM renderer is 7 px with WebGL at 100 percent),
   * so a terminal fitted while the DOM renderer drew it (the first frames of a start, before its context came) kept the DOM
   * renderer's narrower column count while its box stayed the same size: no ResizeObserver report, no new fit. Both renderers
   * now lay out the same cell width (snapCharWidth in ensure), so this fit normally changes nothing; it stays as the safety net
   * for an xterm without the internals snapCharWidth needs (only a changed size reaches the pty).
   */
  private refitForRenderer(e: Entry): void {
    if (!e.attachedTo || !this.windowShown) return;
    if (this.fitHolds > 0) this.heldFits.add(e); else this.queueFit(e);
  }

  /** The GL context the addon draws with: from xterm internals, else the new canvas in the terminal that has no 2D context. */
  private glOf(webgl: WebglAddon, before: Set<HTMLCanvasElement>, host: HTMLElement): WebGL2RenderingContext | null {
    const internal = (webgl as unknown as { _renderer?: { _gl?: unknown } })._renderer?._gl;
    if (typeof WebGL2RenderingContext !== 'undefined' && internal instanceof WebGL2RenderingContext) return internal;
    for (const canvas of host.querySelectorAll('canvas')) {
      if (before.has(canvas) || canvas.getContext('2d')) continue;
      const gl = canvas.getContext('webgl2');
      if (gl) return gl;
    }
    return null;
  }

  private createWebgl(e: Entry, now: number): void {
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => this.webglGone(e, webgl));
      this.lastGrantAt = now;
      const before = new Set(e.host.querySelectorAll('canvas'));
      e.term.loadAddon(webgl);
      e.webgl = webgl;
      e.webglGl = this.glOf(webgl, before, e.host);
      e.webglGrantedAt = now;
      e.webglChangedAt = now;
      this.refitForRenderer(e);
    } catch {
      // No WebGL on this machine (or right now): the DOM renderer draws; ask again much later.
      e.webgl = null;
      e.webglBlockedUntil = now + 60_000;
    }
  }

  /** xterm gave up waiting for a lost context to come back: the DOM renderer takes over, a new context follows after a back-off. */
  private webglGone(e: Entry, webgl: WebglAddon): void {
    webgl.dispose();
    if (e.webgl !== webgl) return;
    const now = performance.now();
    e.webgl = null;
    e.webglGl = null;
    e.webglChangedAt = now;
    e.webglLosses = nextLossCount(e.webglLosses, e.webglGrantedAt, now);
    e.webglBlockedUntil = now + webglBackoff(e.webglLosses);
    this.refitForRenderer(e);
  }

  /**
   * Chromium loses its oldest context at once when a new one goes over its limit. Losses right after we created a context
   * therefore mean the limit is lower than CHROMIUM_WEBGL_CONTEXTS (the switch did not apply): the pool shrinks to what
   * Chromium allows (webglPool.ts WebglLimit), so contexts are never created only to push out another one. Only the contexts
   * of terminals that hold one count; a context we gave back ourselves is not a loss.
   */
  private contextLost(target: EventTarget | null): void {
    let held = 0;
    let ours = false;
    for (const e of this.entries.values()) {
      if (!e.webgl) continue;
      held++;
      if (e.webglGl && e.webglGl.canvas === target) ours = true;
    }
    if (ours && this.webglLimit.lost(performance.now(), held, this.lastGrantAt)) console.warn(`WebGL contexts limited to ${this.webglLimit.limit} by Chromium`);
  }

  detach(cellId: string, el: HTMLElement): void {
    const e = this.entries.get(cellId);
    if (!e || e.attachedTo !== el) return;
    e.resizeObs?.disconnect();
    e.resizeObs = null;
    this.heldFits.delete(e);
    this.pendingFits.delete(e);
    this.fitQueue.delete(e);
    e.shownAt = performance.now();
    // The WebGL context stays with the parked terminal (xterm pauses it while hidden), so showing the grid again is instant;
    // after WEBGL_PARKED_MS out of sight it goes back (releaseStale) unless its grid is next to the shown one.
    this.parking.appendChild(e.host);
    e.attachedTo = null;
  }

  /**
   * fit() of a terminal. A ConPTY terminal reflows the line with the cursor (reflowCursorLine) but xterm leaves the cursor's
   * column as it was; it goes back to its place in the reflowed line, where ConPTY has it (shared/cursorReflow.ts, 1.0.7).
   */
  private fitTerm(e: Entry): void {
    const view = (): WrapBuffer => {
      const b = e.term.buffer.active;
      return { cursorRow: b.baseY + b.cursorY, cursorX: b.cursorX, isWrapped: (row) => b.getLine(row)?.isWrapped === true };
    };
    // Only a terminal at rest (a prompt): with output still on its way the parsed buffer is not where ConPTY's cursor is.
    const quiet = e.outputAt === undefined || performance.now() - e.outputAt > 250;
    const track = e.term.options.reflowCursorLine === true && e.term.buffer.active.type === 'normal' && quiet && e.tracker.status !== 'working';
    const cols = e.term.cols;
    const offset = track ? cursorOffset(view(), cols) : 0;
    e.fit.fit();
    if (!track || e.term.cols === cols) return;
    const to = reflowedCursor(view(), offset, e.term.cols);
    if (!to) return;
    const y = to.row - e.term.buffer.active.baseY;
    if (y < 0 || y >= e.term.rows) return;
    e.term.write(`[${y + 1};${to.x + 1}H`); // to the terminal only: nothing reaches the pty
  }

  /**
   * Another display scale (a window moved to another screen) makes the rows higher or lower while the box of the cell stays as it
   * is, so no observer of its size tells: the last row was cut off, or a row was missing.
   */
  private watchScale(): void {
    const query = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    query?.addEventListener('change', () => {
      this.watchScale();
      // xterm measures its cells again in a listener of its own.
      setTimeout(() => { for (const e of this.entries.values()) if (e.attachedTo) this.queueFit(e); }, 0);
    }, { once: true });
  }

  /** The remainder of a row lies above and below the terminal, not only below it. A shift: the fit does not see it. */
  private spreadRows(e: Entry, height: number): void {
    const cell = (e.term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { height?: number } } } } } })._core?._renderService?.dimensions?.css?.cell?.height;
    const top = cell ? spareAbove(height, e.term.rows, cell, window.devicePixelRatio || 1) : 0;
    if (e.term.element) e.term.element.style.top = top ? `${top}px` : '';
  }

  private refit(e: Entry): void {
    if (e.replaying > 0) { e.refitAfterReplay = true; return; }
    if (!e.attachedTo || !e.attachedTo.isConnected || !this.windowShown) return; // a hidden window refits on show
    const { clientWidth, clientHeight } = e.attachedTo;
    if (clientWidth < 20 || clientHeight < 20) return;
    // Read before the fit, which needs the same layout: after it the browser would lay out the page once more for every cell.
    const height = e.host.clientHeight;
    try {
      this.fitTerm(e);
      this.spreadRows(e, height);
    } catch {
      return;
    }
    e.fitBox = `${clientWidth}x${clientHeight}`;
    if (e.term.cols !== e.lastSize.cols || e.term.rows !== e.lastSize.rows) {
      e.lastSize = { cols: e.term.cols, rows: e.term.rows };
      e.tracker.environment(performance.now()); // the agent redraws after a resize

      this.post({ t: 'resize', id: e.id, cols: e.term.cols, rows: e.term.rows });
    }
  }

  /**
   * Fits a terminal that is not shown yet to the box its cell will get, so a background start spawns the pty at the right
   * size (no resize and redraw when the grid is opened later). Nothing is sent to the pty; the spawn reads `size()`.
   */
  presize(cellId: string, width: number, height: number): void {
    const e = this.entries.get(cellId);
    if (!e || e.attachedTo || e.replaying > 0 || width < 100 || height < 60) return;
    e.host.style.width = `${Math.floor(width)}px`;
    e.host.style.height = `${Math.floor(height)}px`;
    try {
      this.fitTerm(e);
      const changed = e.term.cols !== e.lastSize.cols || e.term.rows !== e.lastSize.rows;
      e.lastSize = { cols: e.term.cols, rows: e.term.rows };
      // An adopted pty (replayed) is not spawned at this size: it has to be told.
      if (e.ptyLive && changed) this.post({ t: 'resize', id: e.id, cols: e.term.cols, rows: e.term.rows });
    } catch {
      // keep the default size
    } finally {
      e.host.style.width = '';
      e.host.style.height = '';
    }
  }

  /** Re-sends the current size (e.g. right after a spawn that raced with a resize). */
  syncSize(cellId: string): void {
    this.flushFits();
    const e = this.entries.get(cellId);
    if (e) this.post({ t: 'resize', id: cellId, cols: e.term.cols, rows: e.term.rows });
  }

  size(cellId: string): { cols: number; rows: number } {
    this.flushFits();
    const e = this.entries.get(cellId);
    return e ? { cols: e.term.cols, rows: e.term.rows } : { cols: 120, rows: 30 };
  }

  /** `onKeyboard`: the terminal has the keyboard now (not called when it did not get it). */
  focus(cellId: string, onKeyboard?: () => void): void {
    const e = this.entries.get(cellId);
    if (e) this.giveKeyboard(e, onKeyboard);
    // A cell whose terminal is still waiting for its turn (stage) takes the focus once it is shown.
    else if (this.stages.has(cellId)) this.focusOnAttach = { cellId, onKeyboard };
  }

  /**
   * Calls `run` once the program of the cell takes keys and the user sees where they go: its process is there and no start card
   * covers it. Only the last one who asked waits.
   */
  whenTakesKeys(cellId: string, run: () => void): void {
    this.keysAwaited = { cellId, run };
    const e = this.entries.get(cellId);
    if (e) this.checkKeys(e);
  }
  private keysAwaited: { cellId: string; run: () => void } | null = null;

  private checkKeys(e: Entry): void {
    if (this.keysAwaited?.cellId !== e.id || !e.hasPty || e.start.screen) return;
    const { run } = this.keysAwaited;
    this.keysAwaited = null;
    run();
  }

  private giveKeyboard(e: Entry, onKeyboard?: () => void): void {
    e.term.focus();
    if (document.activeElement === e.term.textarea) onKeyboard?.();
  }

  /** The cell asked for the focus before its terminal existed (see focus). */
  private focusOnAttach: { cellId: string; onKeyboard?: () => void } | null = null;

  /**
   * Terminals of cells that mount together (the first grid at startup, a grid opened for the first time) are created one per
   * task (shared/stagedQueue.ts), the focused cell first: new Terminal + open (glyph measuring, a forced layout) + its WebGL
   * context + the fit and the spawn, about 15-20 ms each, used to be one task of 350-400 ms for 20 cells. Each `run` creates,
   * shows and starts its terminal in one go, so the pty still spawns at the size of its cell.
   */
  private stages = new StagedQueue(messageChannelPost());

  /** Queues `run` (ensure + attach + start of one cell); returns the cancel for an unmount before its turn. */
  stage(cellId: string, run: () => void, first: boolean): () => void {
    const cancel = this.stages.add(cellId, run, first);
    return () => {
      cancel();
      if (this.focusOnAttach?.cellId === cellId && !this.stages.has(cellId)) this.focusOnAttach = null;
    };
  }

  /** The xterm of a cell, for find in its scrollback (terminalFind.tsx reads the buffer and draws decorations). */
  xterm(cellId: string): Terminal | undefined {
    this.flushFits();
    return this.entries.get(cellId)?.term;
  }

  /** The commands of the shell in a cell (terminals/commandMarks.ts). */
  commands(cellId: string): CommandMarks | undefined {
    return this.entries.get(cellId)?.commands;
  }

  /** The web addresses in the newest lines of a cell, the newest first. */
  links(cellId: string): string[] {
    const term = this.entries.get(cellId)?.term;
    return term ? recentLinks(term) : [];
  }

  isFocused(cellId: string): boolean {
    const e = this.entries.get(cellId);
    return !!e && document.activeElement === e.term.textarea;
  }

  /** Lines of history of every terminal (Settings > Terminal): new ones start with it, live ones change now (shrinking drops the oldest lines). */
  setScrollback(lines: number): void {
    this.scrollback = applyScrollback([...this.entries.values()].map((e) => e.term), lines);
  }

  /** The colours of an SSH terminal (shared/sshThemes.ts); without a theme it looks like the app, as every other terminal does. */
  setTheme(cellId: string, theme?: SshTheme): void {
    const e = this.entries.get(cellId);
    if (!e || e.own?.colors === theme?.colors) return;
    e.own = theme && { colors: theme.colors, contrast: theme.minimumContrastRatio ?? 1, ground: groundOf(theme.colors.background) };
    this.repaint(e);
  }

  /** Whether the ground of a terminal is light or dark (what is painted on it has to read there). */
  ground(cellId: string): ThemeName {
    return (this.entries.get(cellId)?.own ?? terminalLook(currentTheme())).ground;
  }

  /**
   * Gives a terminal the look it should have. xterm draws again by itself, the WebGL renderer included (it rebuilds its glyph
   * atlas), a parked terminal when it is shown. The program hears of a ground that turned, once the new colours are the answer to its
   * next question for them.
   */
  private repaint(e: Entry): void {
    const look = e.own ?? terminalLook(currentTheme());
    if (e.look === look) return;
    const turned = e.look.ground !== look.ground;
    e.look = look;
    e.term.options.minimumContrastRatio = look.contrast;
    e.term.options.theme = look.colors;
    if (turned && e.followsGround && e.replaying === 0) this.tellGround(e);
  }

  private tellGround(e: Entry): void {
    this.post({ t: 'write', id: e.id, data: groundReport(e.look.ground), reply: true });
  }

  /** The theme of the app changed: the terminals on screen change with the page, the others one by one in idle time. */
  private repaintAll(): void {
    for (const e of this.entries.values()) if (e.attachedTo && this.windowShown) this.repaint(e);
    this.repaintParked();
  }

  private repaintQueued = false;

  private repaintParked(): void {
    if (this.repaintQueued) return;
    const look = terminalLook(currentTheme());
    const next = [...this.entries.values()].find((e) => e.look !== (e.own ?? look));
    if (!next) return;
    this.repaintQueued = true;
    const run = () => { this.repaintQueued = false; if (this.entries.get(next.id) === next) this.repaint(next); this.repaintParked(); };
    // WebKit has no idle time to ask for. A program that wants to know hears it soon in a busy window too.
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 500 });
    else setTimeout(run, 16);
  }

  setFontSize(cellId: string, size: number): void {
    const e = this.entries.get(cellId);
    if (!e) return;
    e.term.options.fontSize = size;
    this.refit(e);
  }

  /** The conversation a Codex process starts with (the saved session when resuming); its committed turn ends bind the cell's session. */
  beginCodex(cellId: string, session?: { id: string; confirmed?: boolean }): void {
    this.entries.get(cellId)?.tracker.threads.begin(session);
  }

  /** Manual reset: switches off mouse / focus / paste / application modes of the terminal; text and scrollback stay. */
  resetInput(cellId: string): void {
    const e = this.entries.get(cellId);
    if (!e) return;
    e.guard.reset();
    e.followsGround = false;
    e.term.write(terminalModeReset(this.inAlternate(e), this.conpty(e)));
  }

  /** A full-screen program (a TUI) owns the terminal: it is not a shell prompt echoing mouse reports. */
  private inAlternate(e: Entry): boolean {
    return e.term.buffer.active.type === 'alternate';
  }

  private mouseFlood(e: Entry): void {
    e.followsGround = false;
    e.term.write(inputModesOff(this.conpty(e)));
    this.floodListeners.forEach((l) => l(e.id));
  }

  /** The terminal stopped forwarding mouse reports that a shell was echoing (the modes were reset). */
  onMouseFlood(l: (cellId: string) => void): () => void {
    this.floodListeners.add(l);
    return () => this.floodListeners.delete(l);
  }

  /** The last folder an SSH cell's shell reported (OSC 7 or an OSC 9;9 POSIX path), for "Otwórz SFTP tutaj". */
  private remoteCwds = new Map<string, CwdTrack>();
  remoteCwd(cellId: string): string | undefined {
    return this.remoteCwds.get(cellId)?.path ?? undefined;
  }
  /** The shell reported a folder of another machine last (a nested ssh): this cell's server cannot complete its paths. */
  remoteCwdForeign(cellId: string): boolean {
    return this.remoteCwds.get(cellId)?.foreign === true;
  }

  private listings = new Map<number, (result: RemoteListResult) => void>();
  private listingId = 0;

  /** SSH path completion (1.0.6): lists a folder on the cell's own SSH connection (the Pty Host runs it, see SshManager.list). */
  sshList(cellId: string, req: { dir: string; cwd: string | null; cwdOnly?: boolean }): Promise<RemoteListResult> {
    if (!this.port) return Promise.resolve({ ok: false, reason: 'gone' });
    const reqId = ++this.listingId;
    return new Promise((resolve) => {
      // The Pty Host gives up after 5 s itself; no answer at all (it went away) must not hold the cell's next listing.
      const timer = setTimeout(() => { this.listings.delete(reqId); resolve({ ok: false, reason: 'gone' }); }, 8000);
      this.listings.set(reqId, (result) => { clearTimeout(timer); resolve(result); });
      this.post({ t: 'sshList', id: cellId, reqId, dir: req.dir, cwd: req.cwd, ...(req.cwdOnly ? { cwdOnly: true } : {}) });
    });
  }

  private statRuns = new Map<number, (result: SshStatsRun) => void>();

  /** SSH status bar (1.0.7): one run of sshBar.barScript on the cell's own SSH connection (see SshManager.stats). */
  sshStats(cellId: string, first: boolean): Promise<SshStatsRun> {
    if (!this.port) return Promise.resolve({ ok: false, reason: 'gone' });
    const reqId = ++this.listingId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.statRuns.delete(reqId); resolve({ ok: false, reason: 'gone' }); }, 8000);
      this.statRuns.set(reqId, (result) => { clearTimeout(timer); resolve(result); });
      this.post({ t: 'sshStats', id: cellId, reqId, first });
    });
  }

  private remoteAddon: ((cellId: string, term: Terminal) => RemoteAddon) | null = null;

  /** Installs the add-on of SSH terminals (once, at startup); terminals that exist already get it too. */
  setRemoteAddon(factory: (cellId: string, term: Terminal) => RemoteAddon): void {
    this.remoteAddon = factory;
    for (const e of this.entries.values()) this.syncAddon(e);
  }

  private syncAddon(e: Entry): void {
    if (e.remote && !e.addon && this.remoteAddon) e.addon = this.remoteAddon(e.id, e.term);
    else if (!e.remote && e.addon) { e.addon.dispose(); e.addon = null; }
  }

  /** The process of a cell ended. A terminal unimux killed sends no exit of its own: whoever killed it for good says so here. */
  ended(cellId: string, code: number): void {
    this.exited.add(cellId);
    const e = this.entries.get(cellId);
    if (e) {
      e.hasPty = false;
      e.unknown = false; // that its process is gone is all there is to know
      e.held = undefined;
      e.infer.exited();
      e.followsGround = false;
      e.term.write(inputModesOff(this.conpty(e)));
      if (!e.remote) e.term.write(`\r\n\x1b[90m[${tr('Terminal')} · ${tr('zakończony')}]\x1b[0m\r\n`);
      this.setStatus(e, () => e.tracker.exited(code), 'exit');
      this.startStep(e, e.start.stop());
    }
    this.exitListeners.forEach((l) => l(cellId));
  }

  /** An SSH session ended: the modes its remote programs switched on are switched off, the alternate screen is left (I2). */
  resetSshModes(cellId: string): void {
    const e = this.entries.get(cellId);
    if (!e) return;
    e.followsGround = false;
    e.term.write(sshModeReset(this.inAlternate(e)));
  }

  /**
   * Before an SSH connect or reconnect: like prepareSpawn, the terminal starts empty (1.0.5), so the new session never shows
   * what an earlier session or attempt left; the cell card covers the cell until the shell opens.
   */
  prepareReconnect(cellId: string): void {
    const e = this.entries.get(cellId);
    // A new login starts in its own folder: the old report no longer says where the shell is.
    this.remoteCwds.delete(cellId);
    this.exited.delete(cellId);
    if (!e) return;
    e.win32 = false;
    e.guard.reset();
    // I2: a TUI that ran when the old session went away must not leave its modes in the new one (reset() clears them too).
    e.term.reset();
    e.followsGround = false;
    e.scanner.reset();
    e.infer.exited();
    this.startStep(e, e.start.stop());
    this.setStatus(e, () => e.tracker.reset(), 'restore');
  }

  /**
   * Called right before (re)spawning the pty for a cell. `awaitReset` (spawnCell): the host kills the old process only after
   * its startup checks, so the cell's output is ignored until the reset frame of the new one (see spawnAnswered).
   */
  prepareSpawn(cellId: string, session?: { id: string; confirmed?: boolean }, opts: { awaitReset?: boolean } = {}): void {
    const e = this.entries.get(cellId);
    this.exited.delete(cellId);
    if (opts.awaitReset) this.restartMute.begin(cellId);
    if (!e) return;
    e.win32 = false;
    e.hasPty = false;
    e.ptyLive = false;
    e.guard.reset();
    e.scanner.reset();
    e.infer.exited();
    e.term.reset();
    e.followsGround = false;
    this.setStatus(e, () => e.tracker.reset(), 'restore');
    // A new process: this window hears all of it.
    e.unknown = false;
    e.held = undefined;
    // A new prompt line: what was typed went with the old one.
    e.typedAt = e.typedEnter = e.draft = undefined;
    e.tracker.threads.begin(session);
    // 1.1.5: an agent cell shows its start card until the CLI is up (a plain shell or an SSH session never does).
    this.startStep(e, e.agent && !e.remote ? e.start.begin(performance.now(), !!session, !!opts.awaitReset) : e.start.stop());
  }

  /** The spawn after prepareSpawn(awaitReset) answered; `startsPty`: a new terminal (and its reset frame) follows. */
  spawnAnswered(cellId: string, startsPty: boolean): void {
    this.restartMute.answered(cellId, startsPty);
    const e = this.entries.get(cellId);
    if (!e) return;
    e.start.answered(performance.now(), startsPty);
    this.startStep(e, false);
  }

  // ── the start card (startScreen.ts) ───────────────────────────────────────

  /** The start card of a cell: starting, failed, or null (the terminal shows). */
  startScreen(cellId: string): StartScreen | null {
    return this.entries.get(cellId)?.start.screen ?? null;
  }

  /** Called with the cell id whenever its start card changes. */
  onStartScreen(l: (cellId: string) => void): () => void {
    this.startListeners.add(l);
    return () => this.startListeners.delete(l);
  }

  /** "Pokaż terminal": the card goes, the terminal with its whole output shows. */
  showTerminal(cellId: string): void {
    const e = this.entries.get(cellId);
    if (e) this.startStep(e, e.start.stop());
  }

  /** Publishes a change of the card and arms the timer of its next decision (the settle, the safety timeout). */
  private startStep(e: Entry, changed: boolean): void {
    if (changed) this.startListeners.forEach((l) => l(e.id));
    this.checkKeys(e);
    if (e.startTimer) { clearTimeout(e.startTimer); e.startTimer = null; }
    const at = e.start.nextAt();
    if (at === undefined || this.entries.get(e.id) !== e) return;
    e.startTimer = setTimeout(() => { e.startTimer = null; this.startStep(e, e.start.tick(performance.now())); }, Math.max(0, at - performance.now()) + 5);
  }

  /** The terminal's recent lines (the active buffer, wrapped rows joined into their logical line). */
  private bufferLines(e: Entry, max = 400): string[] {
    const buffer = e.term.buffer.active;
    const lines: string[] = [];
    for (let y = Math.max(0, buffer.length - max); y < buffer.length; y++) {
      const line = buffer.getLine(y);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] = lines[lines.length - 1].padEnd(e.term.cols) + text;
      else lines.push(text);
    }
    return lines;
  }

  /**
   * 1.3.0: the newest rows of a terminal as text, shown or not, for the windows that run a command out of sight
   * (shared/commandScreen.ts); null when it is gone.
   */
  readScreen(cellId: string, max = 400): ScreenText | null {
    const e = this.entries.get(cellId);
    if (!e) return null;
    const buffer = e.term.buffer.active;
    const skipped = Math.max(0, buffer.length - max);
    const rows: ScreenRow[] = [];
    for (let y = skipped; y < buffer.length; y++) {
      const line = buffer.getLine(y);
      rows.push({ text: line?.translateToString(!buffer.getLine(y + 1)?.isWrapped) ?? '', wrapped: line?.isWrapped === true });
    }
    return { rows, cols: e.term.cols, cursorRow: buffer.baseY + buffer.cursorY - skipped, cursorCol: buffer.cursorX, quietMs: performance.now() - (e.outputAt ?? e.createdAt) };
  }

  /** Something is on the screen (any non-blank cell in view). */
  private screenShows(e: Entry): boolean {
    const buffer = e.term.buffer.active;
    for (let y = 0; y < e.term.rows; y++) if (buffer.getLine(buffer.baseY + y)?.translateToString(true).trim()) return true;
    return false;
  }

  /**
   * `handedOver` (1.0.6): the terminal moved to a detached window and may come back; its later replay must then be kept
   * (a closed cell's in-flight output is dropped instead).
   */
  dispose(cellId: string, handedOver = false): void {
    const e = this.entries.get(cellId);
    if (!e) return;
    e.resizeObs?.disconnect();
    this.heldFits.delete(e);
    this.pendingFits.delete(e);
    this.fitQueue.delete(e);
    e.addon?.dispose();
    e.unsyncViewport?.();
    if (e.startTimer) { clearTimeout(e.startTimer); e.startTimer = null; }
    clearTimeout(e.scrollTimer);
    // The context is given back first (as in releaseWebgl), the addon goes with the terminal: disposed on its own it would
    // bring up the DOM renderer of a terminal that is about to go and redraw it (12 ms per cell when a grid was detached).
    const gl = e.webglGl;
    e.webgl = null;
    e.webglGl = null;
    loseGl(gl);
    try { e.term.dispose(); } catch { /* the canvas is gone with the context */ }
    e.host.remove();
    this.entries.delete(cellId);
    this.exited.delete(cellId);
    this.remoteCwds.delete(cellId);
    this.pending.delete(cellId);
    this.cutPending.delete(cellId);
    // Bytes of a character the terminal was cut in the middle of never belong to a later terminal of the cell.
    this.frames.forget(cellId);
    this.restartMute.end(cellId);
    if (handedOver) this.disposed.delete(cellId); else this.disposed.add(cellId);
    if (!this.entries.size && this.statusTimer) { clearInterval(this.statusTimer); this.statusTimer = null; }
  }

  // ── statuses ──────────────────────────────────────────────────────────────

  status(cellId: string): CellStatus {
    return this.entries.get(cellId)?.tracker.status ?? 'idle';
  }

  hook(cellId: string, event: HookEvent, info?: HookInfo): void {
    const e = this.entries.get(cellId);
    if (!e) return;
    if (e.held) { e.held.push({ event, info: info ?? undefined }); return; }
    e.unknown = false;
    // The CLI goes on: what it asked is answered.
    if (event !== 'notify') e.isAnswering = false;
    this.setStatus(e, () => e.tracker.hook(event, performance.now(), info), event, info);
    // A session began (Claude Code asks for the trust of the folder before that): an Enter answered a question or ran a
    // command, so nothing the user typed is left in the prompt line.
    if (event === 'session' && e.typedEnter) e.typedAt = undefined;
    // Any hook (SessionStart, a Codex notify...) says the CLI runs: its start card goes.
    this.startStep(e, e.start.hook(performance.now()));
  }

  /** Claude Code's screen shows it waiting for background work (agent cells only, never a shell or SSH session); see bgGuard. */
  private screenWaits(e: Entry): boolean {
    return e.agent && !e.codex && screenWaitsForBackground(e.term.buffer.active, e.term.rows);
  }

  onStatus(l: StatusListener): () => void {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }

  /** The short reason of a cell's status changed (tool, permission, exit code...; see StatusDetail) or whether its CLI is gone (`cliEnded`), with or without a status change. */
  onDetail(l: (cellId: string, detail: StatusDetail | undefined) => void): () => void {
    this.detailListeners.add(l);
    return () => this.detailListeners.delete(l);
  }

  /** The current status detail of a cell (undefined when there is none). */
  detail(cellId: string): StatusDetail | undefined {
    return this.entries.get(cellId)?.tracker.detail;
  }

  /** How long the last command of a shell cell ran (see StatusTracker.commandTook). */
  commandTook(cellId: string): number | undefined {
    return this.entries.get(cellId)?.tracker.commandTook;
  }

  private scrollListeners = new Set<(cellId: string) => void>();
  /** Told when a terminal leaves its end or comes back to it, and of new lines meanwhile. */
  onScrolledUp(l: (cellId: string) => void): () => void {
    this.scrollListeners.add(l);
    return () => this.scrollListeners.delete(l);
  }

  /** How many lines came in below while the user reads further up; null at the end. */
  linesBelow(cellId: string): number | null {
    return this.entries.get(cellId)?.linesBelow ?? null;
  }

  scrollToEnd(cellId: string): void {
    const term = this.entries.get(cellId)?.term;
    // xterm scrolls from where its scrollbar is, which after a resize of a terminal scrolled up is some rows off: the first
    // scroll can stop short of the end and sets it right, the second one gets there.
    term?.scrollToBottom();
    term?.scrollToBottom();
  }

  /** xterm tells of every line that scrolls: they are looked at together, and only in a terminal that is on screen. */
  private scrolled(e: Entry): void {
    if (e.scrollTimer !== undefined || !e.attachedTo || !this.windowShown) return;
    e.scrollTimer = window.setTimeout(() => { e.scrollTimer = undefined; this.checkEnd(e); }, SCROLL_CHECK_MS);
  }

  private checkEnd(e: Entry): void {
    if (this.entries.get(e.id) !== e) return;
    const buffer = e.term.buffer.active;
    // The end is the last row with something in it: a terminal that grew has empty rows below its prompt.
    let end = buffer.baseY + e.term.rows - 1;
    let isUp = buffer.type === 'normal' && buffer.viewportY < buffer.baseY && e.replaying === 0;
    while (isUp && end > buffer.baseY + buffer.cursorY && !buffer.getLine(end)?.translateToString(true)) end--;
    isUp &&= end >= buffer.viewportY + e.term.rows;
    if (isUp) e.leftAt ??= e.term.registerMarker(end - buffer.baseY - buffer.cursorY);
    else {
      e.leftAt?.dispose();
      e.leftAt = undefined;
    }
    const last = e.leftAt?.line ?? -1;
    // The line it was left at is gone from the history: more than there is room for.
    const lines = isUp ? (last < 0 ? buffer.length : Math.max(0, end - last)) : null;
    if (lines === (e.linesBelow ?? null)) return;
    e.linesBelow = lines;
    for (const l of this.scrollListeners) l(e.id);
  }

  private askState(e: Entry): PermissionCellState {
    const t = e.tracker;
    return { status: t.status, reason: t.lastReason, detail: t.detail, hooked: t.isHooked, agent: e.agent && !e.remote, codex: e.codex };
  }

  /** The bottom rows of the cell's screen (the active buffer, whatever is scrolled into view). */
  private screenRows(e: Entry): string[] {
    const buffer = e.term.buffer.active;
    const rows: string[] = [];
    for (let y = 0; y < e.term.rows; y++) rows.push(buffer.getLine(buffer.baseY + y)?.translateToString(true) ?? '');
    return rows;
  }

  /**
   * 1.0.9: the token a permission notification carries when its Allow / Deny may be offered: the cell is in an answerable
   * permission state (see permissionAsk) and its screen shows the dialog with "Yes" highlighted. Null: only "Pokaż".
   */
  permissionToken(cellId: string): string | null {
    const e = this.entries.get(cellId);
    if (!e || e.replaying > 0 || !permissionAsk(this.askState(e))) return null;
    return mayAnswer({ token: 'probe', current: 'probe', state: this.askState(e), screen: this.screenRows(e) }) ? `${this.askNonce}.${e.askEpoch}` : null;
  }

  /**
   * 1.3.0: what the cell waits for, for the island on the desktop. The dialog may not be drawn yet, so the token says only
   * that it is a permission that may be answered: `answerPermission` looks at the screen.
   */
  askOf(cellId: string): Omit<CellAsk, 'name'> {
    const e = this.entries.get(cellId);
    if (!e || e.tracker.status !== 'waiting' || e.tracker.lastReason !== 'attention') return {};
    const { kind, tool } = e.tracker.detail ?? {};
    const mayAsk = e.replaying === 0 && permissionAsk(this.askState(e)) === 'claude';
    return { need: kind, tool, ...(mayAsk ? { token: `${this.askNonce}.${e.askEpoch}` } : {}) };
  }

  /**
   * 1.0.9: Allow / Deny from a notification. Types Enter (the highlighted "Yes") or Esc into the cell only when nothing changed
   * since the notification (same token), the cell is still in that permission state and the dialog is on screen; false
   * otherwise (the caller then only shows the cell). Counts as the user's keystroke for the status, like the keyboard.
   * `command`: what the island on the desktop showed; the dialog must be about the same.
   */
  answerPermission(cellId: string, token: unknown, answer: PermissionAnswer, command?: unknown): boolean {
    const e = this.entries.get(cellId);
    if (!e || e.replaying > 0) return false;
    const current = `${this.askNonce}.${e.askEpoch}`;
    if (!mayAnswer({ token, current, state: this.askState(e), screen: this.screenRows(e) })) return false;
    if (command !== undefined && !(typeof command === 'string' && showsCommand(this.screenRows(e), command))) return false;
    this.userInput(e, answer === 'allow', answer === 'deny');
    this.post({ t: 'write', id: cellId, data: permissionKeys(answer, e.win32) });
    return true;
  }

  /** A Codex turn end was committed and names the thread the cell's stored session should become. */
  onCodexBind(l: (cellId: string, thread: BoundThread) => void): () => void {
    this.bindListeners.add(l);
    return () => this.bindListeners.delete(l);
  }

  onExit(l: (cellId: string) => void): () => void {
    this.exitListeners.add(l);
    return () => this.exitListeners.delete(l);
  }

  /** Tells the backend whether a text without Enter was typed: a window that takes the terminal over does not see it any more. */
  private noteDraft(e: Entry, draft: boolean): void {
    if (!e.agent || e.remote || (e.draft ?? false) === draft) return;
    e.draft = draft;
    window.mc.reportDraft(e.id, draft);
  }

  /**
   * The user's own keys. Their Enter after a text is a word to the agent (`cell:entered`): only in a turn that began so may it use
   * programs of this computer. An Enter alone answers a menu, and so does one digit. `text`: see {@link ownText}.
   */
  private ownInput(e: Entry, text: number, isEnter: boolean): void {
    e.isAnswering ||= e.tracker.status === 'waiting' && e.tracker.lastReason === 'attention';
    e.wrote = Math.max(0, (e.wrote ?? 0) + text);
    if (!isEnter) return;
    const isWord = !e.isAnswering && e.wrote >= (e.tracker.isHooked ? 1 : 2);
    if (isWord && e.agent && !e.remote) window.mc.reportEntered(e.id, true);
    e.wrote = 0;
    e.isAnswering = false;
  }

  /** User keystrokes can change the status (answering a prompt), so listeners must hear about it. */
  private userInput(e: Entry, submitted: boolean, interrupt = false): void {
    e.typedAt = performance.now();
    e.typedEnter = submitted;
    if (interrupt) {
      e.wrote = 0;
      e.isAnswering = false;
      // No CLI says that its turn was broken off, and what the user allowed it ends with the turn.
      if (e.agent && !e.remote) window.mc.reportInterrupted(e.id);
    }
    this.noteDraft(e, !submitted);
    this.setStatus(e, () => {
      const now = performance.now();
      e.tracker.input(now, submitted);
      if (interrupt) e.tracker.interrupt(now);
    }, 'input');
  }

  private setStatus(e: Entry, change: () => unknown, trigger: StatusTrigger, info?: HookInfo): void {
    const prev = e.tracker.status;
    const prevDetail = e.tracker.detail;
    const result = change();
    const { status, lastCause, lastReason, lastError } = e.tracker;
    // Any change (or keystroke, or a new Codex approval) makes an open notification's Allow / Deny stale (see permissionToken).
    if (status !== prev || !sameDetail(prevDetail, e.tracker.detail) || result === 'renotify' || trigger === 'input' || trigger === 'osc9' || trigger === 'restore' || trigger === 'exit') e.askEpoch++;
    // A new start after a command in the shell of a CLI that ended has no other detail, and yet the CLI is not gone any more.
    if (!sameDetail(prevDetail, e.tracker.detail) || e.tracker.cliGone !== (e.saidGone ?? false)) {
      e.saidGone = e.tracker.cliGone;
      const detail = e.tracker.detail;
      this.detailListeners.forEach((l) => l(e.id, detail));
    }
    const hookEvent = trigger === 'stop' || trigger === 'stopbg' || trigger === 'notify' || trigger === 'busy' || trigger === 'fail' || trigger === 'prompt' || trigger === 'session'
      || trigger === 'idle' || trigger === 'compact' || trigger === 'compacted';
    // Transitions are always logged; hook events that changed nothing only when they matter (busy spam would evict the history).
    const changed = status !== prev;
    // What was typed before the end of a turn counts no more (typedSinceSettled); the backend forgets it with this report.
    if (changed && status === 'waiting' && lastReason !== 'attention' && trigger !== 'restore') e.draft = undefined;
    if (changed || result === 'renotify' || (hookEvent && (trigger !== 'busy' || result === 'ignored'))) {
      const detail = [hookDetail(info ?? (status === 'waiting' && lastReason === 'error' && lastError ? { error: lastError } : undefined)), trigger === 'tick-stall' && e.tracker.lastStallKind ? `stall=${e.tracker.lastStallKind}` : ''].filter(Boolean).join(' ');
      statusLog.push({
        at: Date.now(), cellId: e.id, from: prev, to: status, cause: lastCause, trigger, reason: status === 'waiting' ? lastReason : undefined,
        note: result === 'ignored' ? 'ignored' : changed ? undefined : 'no-change', detail: detail || undefined,
      });
    }
    // A renotify (the real Stop after a continued turn) is reported as working -> waiting so the alert rules see a transition.
    if (changed || result === 'renotify') {
      // Failures learned from the output carry their code like a StopFailure hook does; every alert carries its turn key.
      const failure = status === 'waiting' && lastReason === 'error' && lastError ? { error: lastError } : undefined;
      const detailInfo: HookInfo = { ...failure, ...info, turn: e.tracker.turnKey };
      // What another window saw is no news: a cause of its own would alert.
      const cause = trigger === 'restore' ? 'heuristic' : lastCause;
      this.statusListeners.forEach((l) => l(e.id, status, changed ? prev : 'working', cause, lastReason, e.tracker.isHooked, detailInfo));
    }
  }

  // ── agent inference (shell cells) ─────────────────────────────────────────

  /** Feeds what the user typed into a shell cell to the inference; agent cells need none. */
  private inferInput(e: Entry, data: string): void {
    if (!e.agent && data) e.infer.input(data, performance.now(), () => this.screenLine(e));
  }

  /** The logical line of the cursor in the normal buffer (wrapped rows joined), null in a full-screen program. */
  private screenLine(e: Entry): ScreenLine | null {
    const buffer = e.term.buffer.active;
    if (buffer.type === 'alternate') return null;
    const cursorRow = buffer.baseY + buffer.cursorY;
    let row = cursorRow;
    let line = buffer.getLine(row);
    if (!line) return null;
    let text = line.translateToString(true);
    let beforeCursor = line.translateToString(true, 0, buffer.cursorX);
    for (let up = 0; line?.isWrapped && row > 0 && up < 20; up++) {
      row--;
      line = buffer.getLine(row);
      if (!line) break;
      const part = line.translateToString(false);
      text = part + text;
      beforeCursor = part + beforeCursor;
    }
    return { text, row, beforeCursor, above: row > 0 ? buffer.getLine(row - 1)?.translateToString(true) ?? null : null };
  }

  private screenState(e: Entry): ScreenState {
    return { line: this.screenLine(e), alternate: this.inAlternate(e), mouse: e.term.modes.mouseTrackingMode !== 'none' };
  }

  /** The agent the user started by hand in a shell cell (and the folder it started in, when known); null when none is believed to run. */
  inferredAgent(cellId: string): { agent: InferredAgent; cwd: string | null } | null {
    const e = this.entries.get(cellId);
    if (!e || e.agent) return null;
    e.infer.observe(performance.now(), this.screenState(e));
    return e.infer.agent ? { agent: e.infer.agent, cwd: e.infer.cwd } : null;
  }

  private tickStatuses(): void {
    const now = performance.now();
    for (const e of this.entries.values()) {
      if (e.infer.agent && !e.agent) e.infer.observe(now, this.screenState(e));
      // A committed Codex turn end on a cell that already waited changes no status but must alert: report it as a renotify.
      this.setStatus(e, () => { e.tracker.tick(now); return e.tracker.takeRenotify() ? 'renotify' : undefined; }, 'tick-stall');
    }
  }
}

export const terminals = new TerminalManager();
