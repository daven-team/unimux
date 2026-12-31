// The one frame of the window (shared/panels.ts `fitFrame`) and what the panel on the right holds (shared/rightPanel.ts), with
// the actions that open and close it. In the main bundle and free of Agent mode code: the chat tells `setChatOpen`.
// A detail is shown either by its entry in shell/rightRegistry.tsx or by the view it belongs to, through `DetailSlot`.
import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { isServerGrid } from '../../../shared/appMode';
import { detachedGridIds } from '../../../shared/detached';
import { setLibraryOpen } from '../../../shared/library';
import { mainSurface, type MainSurface } from '../../../shared/mainSurface';
import { fitFrame, RAIL_WIDTH, SHOWN_MIN, STRIP_WIDTH, WORK_MIN, type Frame, type Panel, type PanelSide } from '../../../shared/panels';
import {
  ANY_WORK, closeDetail as withoutDetail, closeTabs, openTab, rightView, showDetail as withDetail,
  type RightDetail, type RightState, type RightTab, type RightView, type RightWork,
} from '../../../shared/rightPanel';
import { sidePanelFolded } from '../../../shared/sidebarPanels';
import { SFTP_BOTH_SIDES } from '../../../shared/sftpView';
import { splitFits } from '../../../shared/splitView';
import { activeProject, activeTab } from '../../../shared/state';
import { hasTeamWork } from '../../../shared/teamPanel';
import { featureOn } from '../features';
import { showTerminalTabs, useFileStore } from '../files';
import { getShownFileId, useSplitStore } from '../splitView';
import { isPanelAside, useSftpStore } from '../sftpStore';
import { getS, setUi, update, useStore } from '../store';
import { detachedId } from '../windowRole';
import { getAppMode } from './appModeActions';
import { askToDrop } from './askToDrop';
import { useForms } from './formStore';
import { leaveMainViews } from './railView';

/** What a detail that is about to go is asked and told. */
export interface DetailHooks {
  /** Whether something typed would be lost with it. */
  isDirty?: () => boolean;
  /** Its own question before it is lost; without it the one about changes that were not saved. */
  ask?: () => Promise<boolean>;
  /** It is gone. */
  onClose?: () => void;
}

interface RightPanelStore extends Omit<RightState, 'library'> {
  isChatOpen: boolean;
  /** The thread in the chat; null: none, or one that has not begun. */
  chatId: string | null;
  /** That chat is the conversation of a group, so its settings are those of the group. */
  isGroupChat: boolean;
  /** The panel opened last: the one that stays where there is room for one only. */
  last: PanelSide;
  /** The same beside a page, where both were called back for that page only. */
  pageLast: PanelSide;
  /** The panel was put away with its tab and its details; `library`: the Library was open too. */
  hidden: { library: boolean } | null;
  /** The tab it showed last. */
  lastTab: RightTab | null;
  /** The project whose tasks were opened: their tab stays there until it is closed, also when nothing is left in it. */
  teamOf: string | null;
  /** The work whose detail takes its place ("Większy"), or `browserKey` of the chat whose browser does. */
  grown: string | null;
  /** From the bottom of the window's body to the top of what stays of the chat under its browser (chatFoot.ts). */
  footHeight: number;
  /** The width of the body of the window. */
  available: number;
  /** The width of a panel while its edge is dragged. */
  live: Partial<Record<Panel, number>>;
  /** What the views in front draw into the panel, by the work of a detail or `HISTORY_SLOT`. */
  slots: Readonly<Record<string, HTMLElement>>;
  /** Those of them that the panel has taken in: what they hold can take the focus. */
  placed: Readonly<Record<string, true>>;
  /** The place in the head of the panel for what its content says there (RightHead). */
  head: HTMLElement | null;
  /** Counts the openings by key, which take the focus into the panel. */
  focusSeq: number;
}

export const HISTORY_SLOT = 'tab:history';

export const useRightPanel = create<RightPanelStore>(() => ({
  tab: null, details: {}, isChatOpen: false, chatId: null, isGroupChat: false, last: 'left', pageLast: 'left', hidden: null, lastTab: null, teamOf: null, grown: null, footHeight: 0, isStart: false, available: window.innerWidth, live: {}, slots: {}, placed: {}, head: null, focusSeq: 0,
}));

const hooks = new Map<string, DetailHooks>();
let opener: HTMLElement | null = null;
/** What in the panel itself opened the detail over it (the pencil of a host). */
let innerOpener: HTMLElement | null = null;

// ── what is on the screen ───────────────────────────────────────────────────

export interface FrameNow extends Frame {
  surface: MainSurface;
  /** The width of the strip with the tools at the right edge (shell/ToolStrip.tsx); 0 where there is none. */
  strip: number;
  /** The page that has the whole width (a rail view), or null. */
  page: string | null;
  /** The chat stands beside that page, or in its place where there is no room for both. */
  pageChat: 'beside' | 'only' | null;
  work: RightWork;
  workKey: string;
  view: RightView;
  /** The browser lies over the chat it belongs to, but not over its foot: the message field and the questions stay the real ones, free under the page. */
  foot: boolean;
}

let current: FrameNow | null = null;
let currentKey = '';
let seen: readonly unknown[] = [];

/** The rail and the strip of the tools; a window of its own has neither. */
const isMain = detachedId === null;
const RAIL = isMain ? RAIL_WIDTH : 0;
const STRIP = isMain ? STRIP_WIDTH : 0;

/** What the frame depends on. Read when it is asked for: some of these modules import this one. */
const stores = () => [useStore, useRightPanel, useSftpStore, useFileStore, useSplitStore, useForms];

/** The frame as it is now; the same object until something in it changes. */
export function frameNow(): FrameNow {
  const hasLibrary = isMain && featureOn('library');
  const hasBrowser = isMain && featureOn('agentBrowser');
  // Every follower asks after every change of a store: only the first one counts it out.
  const inputs = [hasLibrary, hasBrowser, ...stores().map((store) => store.getState())];
  if (current !== null && inputs.every((input, i) => input === seen[i])) return current;
  seen = inputs;
  const { s, ui } = useStore.getState();
  const st = useRightPanel.getState();
  // A window of its own has no mode.
  const mode = isMain ? getAppMode() : 'cli';
  const room = st.available - RAIL - STRIP;
  const fileId = getShownFileId();
  const form = useForms.getState().front;
  let surface = mainSurface({
    mode, railView: ui.railView, formOpen: form !== null, sftpActive: useSftpStore.getState().isFront, fileOpen: fileId !== null, serverGrid: isServerGridFront(), split: useSplitStore.getState().on,
  });
  const page = ui.railView;
  const work: RightWork = {
    tools: isMain, chat: mode === 'agent' && st.isChatOpen, browser: hasBrowser && mode === 'agent' && st.isChatOpen, sql: HISTORY_SLOT in st.slots,
    // Only the main window has it, and only where there is a task or a message.
    team: mode === 'cli' && isMain && s.activeProjectId !== null && ((st.tab === 'team' && st.teamOf === s.activeProjectId) || hasTeamWork(s.automation, s.activeProjectId)),
    library: hasLibrary,
  };
  const workKey = surface === 'file' || surface === 'split' ? fileKey(fileId!) : surface === 'form' ? `form:${form}` : surface === 'agent' && st.chatId !== null ? chatKey(st.chatId) : surface;
  const view = rightView({ tab: st.tab, details: st.details, library: s.libraryOpen || st.hidden?.library === true, isHidden: st.hidden !== null, isStart: st.isStart }, work, workKey, page, ui.pageRight);
  const isLeftOpen = !sidePanelFolded({ collapsed: s.sidebarCollapsed, page, pagePanel: ui.pagePanel });
  const fit = (isDivided: boolean, hasLeft = isLeftOpen, hasRight = view.isOpen): Frame => fitFrame({
    available: st.available,
    left: isMain && hasLeft ? st.live.sidebar ?? s.sidebarWidth : null,
    right: hasRight ? st.live.snippets ?? s.snippetsWidth : null,
    last: page === null ? st.last : st.pageLast,
    rail: RAIL + STRIP,
    isDivided,
  });
  let frame = fit(
    // A page often has a list of its own, and SFTP has two sides.
    surface === 'split' || page !== null || surface === 'sftp',
  );
  // A panel that was opened beside the split stays, and the split is back when it closes.
  if (surface === 'split' && !splitFits(workWidth(frame, room))) {
    surface = useFileStore.getState().activeFileId === fileId ? 'file' : 'grid';
    frame = fit(false);
  }
  // Both sides of SFTP have no room beside the SSH panel, and one of them is, or was, the list of the same hosts.
  const isSshShown = frame.right > 0 && view.tab === 'ssh' && view.detail === null;
  if (surface === 'sftp' && page === null && isSshShown && workWidth(frame, room) < SFTP_BOTH_SIDES && isPanelAside(useSftpStore.getState())) {
    // The list on the left, which waited for the panel, takes its place only where both sides fit beside it.
    frame = fit(true, isLeftOpen, false);
    if (workWidth(frame, room) < SFTP_BOTH_SIDES) frame = fit(true, false, false);
  }
  if (view.detail && st.grown === view.detail.owner && frame.right > 0) Object.assign(frame, { over: true, right: room - frame.left });
  const pageChat = page !== 'threads' || ui.pageThread === null ? null : workWidth(frame, room) >= PAGE_AND_CHAT ? 'beside' : 'only';
  const hasPage = view.tab === 'browser' && view.detail === null && surface === 'agent' && page === null && st.chatId !== null && frame.right > 0;
  if (hasPage && st.grown === browserKey(st.chatId!)) Object.assign(frame, { over: true, right: room - frame.left });
  // Also with no room beside the chat: there it can be written to at least.
  const next: FrameNow = { ...frame, strip: STRIP, surface, page, pageChat, work, workKey, view, foot: hasPage && frame.over };
  const key = JSON.stringify(next);
  if (current === null || key !== currentKey) [current, currentKey] = [next, key];
  return current;
}

/** In Agent mode the terminal of a server was opened (`ui.isServerGridFront`) and still is the grid of the project. */
export function isServerGridFront(): boolean {
  const { s, ui } = useStore.getState();
  if (!ui.isServerGridFront) return false;
  const grid = activeTab(activeProject(s));
  return !!grid && isServerGrid(grid) && !detachedGridIds(s).has(grid.id);
}

/** With less than this a list of threads and a chat would both be too narrow to read. */
const PAGE_AND_CHAT = 1100;

/** What the panels leave to the work of the `room` between the rail and the strip. */
const workWidth = ({ left, right, over }: Frame, room: number): number => room - left - (over ? 0 : right);

/** Opens the split view: the panels it has no room beside are put away, the right one first (one that waits too: it would take the place of the left one). */
export function makeSplitRoom(): void {
  const isWaiting = (): boolean => { const { surface, page } = frameNow(); return page === null && surface === 'file' && useSplitStore.getState().on && getAppMode() === 'cli'; };
  if (!isWaiting() || !splitFits(useRightPanel.getState().available - RAIL - STRIP)) return;
  if (frameNow().view.isOpen) hideRight();
  if (isWaiting() && frameNow().left > 0) update((s) => ({ ...s, sidebarCollapsed: true }));
}

/** Tells of every change that may move the frame. */
export function subscribeFrame(listener: () => void): () => void {
  const offs = stores().map((store) => store.subscribe(listener));
  return () => { for (const off of offs) off(); };
}

/** A part of the frame, followed. */
export function useFrame<T>(select: (frame: FrameNow) => T): T {
  return useSyncExternalStore(subscribeFrame, () => select(frameNow()));
}

/** The work of a file, database or Redis tab. */
export const fileKey = (id: string): string => `file:${id}`;

/** The work of a chat that has begun: what belongs to it goes and comes back with it. */
export const chatKey = (threadId: string): string => `chat:${threadId}`;
const browserKey = (threadId: string): string => `tab:browser:${threadId}`;

/** Whether the panel shows this tab, with no detail over it. */
export const isTabShown = ({ right, view }: FrameNow, tab: RightTab): boolean => right > 0 && view.tab === tab && view.detail === null;

/** Whether the right panel has a place beside the work (else it lies over it). */
export const hasRoomBeside = (): boolean => useRightPanel.getState().available - RAIL - STRIP >= WORK_MIN + SHOWN_MIN.snippets;

// ── opening ─────────────────────────────────────────────────────────────────

/** The panel is on the screen again: what had the focus gets it back once it closes. */
function bringUp(isByKey: boolean, change: Partial<RightPanelStore>): void {
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body && !active.closest('.right-panel')) opener = active;
  useRightPanel.setState((st) => ({ ...change, focusSeq: isByKey ? st.focusSeq + 1 : st.focusSeq }));
}

/** The panel comes to the front where there is room for one only. One that was put away shows what was opened now, not its old tab. */
export function raiseRight(isByKey = false): void {
  const { page, view } = frameNow();
  // The form that a page opened stands beside that page, and nothing of the work changes.
  if (page !== null && view.isOpen && view.detail) { bringUp(isByKey, { pageLast: 'right' }); return; }
  // Beside SFTP the list of the hosts stands aside until it is called.
  useSftpStore.setState({ isPanelCalled: true });
  bringUp(isByKey, { last: 'right', ...(useRightPanel.getState().hidden && { hidden: null, tab: null, isStart: false }) });
}

/** Runs `then` at once, or after a question that was answered with yes. */
function after(answer: boolean | Promise<boolean>, then: () => void): void {
  if (answer === true) then();
  else if (answer) void answer.then((yes) => { if (yes) then(); });
}

/** Shows a tab; a detail over the tabs goes first, asked about when something typed would be lost. */
export function openRight(tab: RightTab, isByKey = false): void {
  const { page, view } = frameNow();
  // Beside a page there is the Library alone, for as long as that page is, and nothing of the work changes.
  if (page !== null && tab === 'library') { after(!view.isOpen || closeDetail(), () => { setUi({ pageRight: page }); bringUp(isByKey, { pageLast: 'right' }); }); return; }
  if (page !== null) { setWorkTab(tab); return; }
  after(closeDetail(), () => {
    setWorkTab(tab);
    raiseRight(isByKey);
  });
}

/** The tab of the work, without a word about which panel is in front: what a page covers is there when the work is back. */
export function setWorkTab(tab: RightTab): void {
  const next = openTab({ ...useRightPanel.getState(), library: getS().libraryOpen }, tab);
  useRightPanel.setState({ tab: next.tab, hidden: null, lastTab: tab, isStart: false });
  if (next.library !== getS().libraryOpen) update((s) => setLibraryOpen(s, next.library));
}

/** The X of the panel: closes what its head names, a detail or else the tabs. The other panel comes back when it had to wait. */
export function closeRight(): void {
  const { page, view } = frameNow();
  if (view.detail && (page === null || view.isOpen)) { void closeDetail(); return; }
  if (page !== null) { keepFocus(() => setUi({ pageRight: null })); return; }
  keepFocus(() => {
    const next = closeTabs({ ...useRightPanel.getState(), library: getS().libraryOpen });
    useRightPanel.setState(({ grown }) => ({ tab: next.tab, hidden: null, isStart: false, grown: grown !== null && grown === browserKey(useRightPanel.getState().chatId ?? '') ? null : grown }));
    if (getS().libraryOpen) update((s) => setLibraryOpen(s, false));
  });
}

/** Puts the panel away with all it holds, without a question; `toggleRightPanel` brings it back as it was. */
export function hideRight(): void {
  if (frameNow().page !== null) { closeRight(); return; }
  const library = getS().libraryOpen;
  keepFocus(() => {
    useRightPanel.setState({ hidden: { library } });
    if (library) update((s) => setLibraryOpen(s, false));
  });
}

/** An agent asked for what comes up now (`openForAgent`), not the user. */
let isForAgent = false;

/** Something was brought to the front of the work: a panel with no room beside it lies over that, so it goes; beside the work it stays. `then` moves the focus once nothing covers the work. */
export function revealWork(then?: () => void): void {
  if (!frameNow().over || (isForAgent && isTypingInRight())) return;
  if (frameNow().foot) shrinkBrowser(); else hideRight();
  if (then) requestAnimationFrame(then);
}

/** Runs what an agent asked the app to show, up to its first await: it never takes away the field the user is typing in. */
export function openForAgent<T>(open: () => T): T {
  isForAgent = true;
  try { return open(); } finally { isForAgent = false; }
}

/** The browser takes the place of the chat but for its foot. A file in front of the chat goes back into its tab. */
export function growBrowser(): void {
  const { chatId } = useRightPanel.getState();
  if (chatId === null) return;
  if (frameNow().surface !== 'agent') showTerminalTabs();
  useRightPanel.setState({ grown: browserKey(chatId) });
}

/** Back to the chat: the browser stands beside it again, or is put away where it has no room there. */
export function shrinkBrowser(): void {
  useRightPanel.setState({ grown: null });
  if (frameNow().over) hideRight();
}

/** Undoes `hideRight`. */
function unhide(): void {
  const { hidden } = useRightPanel.getState();
  if (!hidden) return;
  useRightPanel.setState({ hidden: null });
  if (hidden.library) update((s) => setLibraryOpen(s, true));
}

/** The button and the key of one tab: opens it, and closes the panel when the tab is in front already. */
export function toggleRightTab(tab: RightTab, isByKey = false): void {
  if (isTabShown(frameNow(), tab)) closeRight(); else openRight(tab, isByKey);
}

/** The button and the key of the panel itself: puts it away, and back as it was. With nothing open it offers what a chat can have there; elsewhere it shows the tab it had last, or the files. */
export function toggleRightPanel(isByKey = false): void {
  if (frameNow().right > 0) { hideRight(); return; }
  if (frameNow().page !== null) { openRight('library', isByKey); return; }
  unhide();
  const { view } = frameNow();
  if (view.isOpen) { raiseRight(isByKey); return; }
  if (frameNow().surface === 'agent' && frameNow().work.chat) {
    useRightPanel.setState({ isStart: true });
    raiseRight(isByKey);
    return;
  }
  // Without a project there are no files yet.
  const hasProject = getS().activeProjectId !== null;
  const canOpen = (tab: RightTab): boolean => view.tabs.includes(tab) && (hasProject || (tab !== 'files' && tab !== 'git'));
  const { lastTab } = useRightPanel.getState();
  const tab = [...(lastTab ? [lastTab] : []), 'files' as const, 'library' as const, ...view.tabs].find(canOpen);
  if (tab) openRight(tab, isByKey);
}

/** The tasks of the project on screen, also before there is any. They belong to the grids, so a page goes away for them. */
export function toggleTeam(isByKey = false): void {
  if (frameNow().page !== null) leaveMainViews();
  if (!isTabShown(frameNow(), 'team')) useRightPanel.setState({ teamOf: getS().activeProjectId });
  toggleRightTab('team', isByKey);
}

/** The tab is on the screen with something in it: when the last of that is removed it stays. */
export const keepTeam = (projectId: string): void => { if (useRightPanel.getState().teamOf !== projectId) useRightPanel.setState({ teamOf: projectId }); };

/** Agent mode tells whether a chat is open, and which one. */
export const setChatOpen = (isChatOpen: boolean, chatId: string | null = null): void => useRightPanel.setState({ isChatOpen, chatId });

// ── details ─────────────────────────────────────────────────────────────────

/** Puts a detail over the tabs. Another one of the same work has to be closed before (`closeDetail`), which asks when needed. */
export function showDetail(detail: RightDetail, own: DetailHooks = {}): void {
  hooks.set(detail.owner, own);
  const before = useRightPanel.getState();
  const isSame = before.details[detail.owner]?.id === detail.id && before.details[detail.owner].kind === detail.kind;
  if (!isSame) innerOpener = document.activeElement?.closest('.right-panel') ? document.activeElement as HTMLElement : null;
  useRightPanel.setState({ details: withDetail({ ...before, library: false }, detail).details, grown: before.grown === detail.owner && !isSame ? null : before.grown });
}

/** Takes a detail away without a question. */
export function dropDetail(owner: string): void {
  hooks.delete(owner);
  if (!(owner in useRightPanel.getState().details)) return;
  useRightPanel.setState((st) => ({ details: withoutDetail({ ...st, library: false }, owner).details, grown: st.grown === owner ? null : st.grown }));
}

/** Whether the detail of this work holds something typed that would be lost. */
export const hasUnsaved = (owner: string): boolean => hooks.get(owner)?.isDirty?.() === true;

/** The view that drew the detail took it away: the key was deleted, or another tab is in front. */
export const leaveDetail = (owner: string): void => { if (owner in useRightPanel.getState().details) keepFocus(() => dropDetail(owner)); };

/** Closes a detail, of the work in front by default; asks first when something typed would be lost. Whether it is closed. */
export function closeDetail(owner = frameNow().view.detail?.owner): boolean | Promise<boolean> {
  const detail = owner === undefined ? undefined : useRightPanel.getState().details[owner];
  if (!detail) return true;
  const close = (): void => {
    const own = hooks.get(detail.owner);
    keepFocus(() => { dropDetail(detail.owner); own?.onClose?.(); });
  };
  if (!hasUnsaved(detail.owner)) { close(); return true; }
  // The question is about something that can be seen.
  if (frameNow().page === null) unhide();
  return (hooks.get(detail.owner)?.ask ?? askToDrop)().then((yes) => {
    // Another one took its place while the question was open.
    if (yes && useRightPanel.getState().details[detail.owner] === detail) close();
    return yes;
  });
}

/** The works that are gone take their details along. Whether something typed was lost. */
export function dropDetailsOf(isGone: (owner: string) => boolean): boolean {
  let isLost = false;
  for (const owner of Object.keys(useRightPanel.getState().details)) {
    if (owner === ANY_WORK || !isGone(owner)) continue;
    isLost ||= hasUnsaved(owner);
    const own = hooks.get(owner);
    dropDetail(owner);
    own?.onClose?.();
  }
  return isLost;
}

/** Where a view draws its detail, or its tab; null: it does so no more. */
export function setSlot(key: string, element: HTMLElement | null): void {
  useRightPanel.setState(({ slots, placed }) => {
    const { [key]: _element, ...others } = slots;
    const { [key]: _placed, ...stillPlaced } = placed;
    return { slots: element ? { ...others, [key]: element } : others, placed: stillPlaced };
  });
}

export const setPlaced = (key: string): void => useRightPanel.setState(({ placed }) => (key in placed ? {} : { placed: { ...placed, [key]: true } }));

// ── focus ───────────────────────────────────────────────────────────────────

/** Whether the user is writing in the panel: a commit message, a prompt of the Library. */
export function isTypingInRight(): boolean {
  const active = document.activeElement;
  return !!active?.closest('.right-panel') && active.closest('input, textarea, [contenteditable="true"]') !== null;
}

/** Whether something that opens on its own has to wait: the user is writing in the panel, or has a detail in it. */
export function isRightTaken(): boolean {
  const { page, view } = frameNow();
  // Beside a page the detail of the work is out of sight.
  return isTypingInRight() || (view.detail !== null && (page === null || view.isOpen));
}

/** Before the work that came to the front asks whether the user is typing somewhere: a field in the detail of the work that
 *  left goes with it, so it lets go of the focus. */
export function leaveGoneDetail(): void {
  const active = document.activeElement as HTMLElement | null;
  const owner = active?.closest<HTMLElement>('[data-detail-of]')?.dataset.detailOf;
  if (owner !== undefined && owner !== frameNow().view.detail?.owner) active!.blur();
}

/** Does what takes something out of the panel. A focus that goes with it returns to what opened it, else to what opened the panel, else to its button. */
function keepFocus(change: () => void): void {
  const isInPanel = document.activeElement?.closest('.right-panel') != null;
  change();
  if (!isInPanel) return;
  requestAnimationFrame(() => {
    const now = document.activeElement;
    if (now && now !== document.body && !now.closest('[inert]')) return;
    const el = [innerOpener, opener].find((each) => each?.isConnected && !each.closest('[inert], [hidden]')) ?? document.querySelector<HTMLElement>('[data-testid="titlebar-right-panel"]');
    el?.focus({ preventScroll: true });
  });
}
