/** Who needs the user now (shared/chatList.ts), for the group on top of the lists, the counts on the rail and the dots of the mode switch. It sits in the main bundle. */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useSyncExternalStore } from 'react';
import { agentModeSettingsOf, shownThreadsOf, type ChatThread } from '../../../shared/chat';
import { asListed, cellKey, factsOfCell, needsGroup, threadKey, type ListedCell, type NeedsGroup, type Places } from '../../../shared/chatList';
import { threadIdOf } from '../../../shared/conductor';
import { cellOwners } from '../../../shared/detached';
import { getProfile } from '../../../shared/state';
import type { AppState } from '../../../shared/types';
import { useI18n } from '../i18n';
import { questionText, useMcpDialogs } from '../mcpDialogs';
import { useWaitingRuns } from '../routines/approvals';
import { useAppMode } from '../shell/appModeActions';
import { useFrame } from '../shell/rightPanelStore';
import { useStore } from '../store';
import { cellsInFront } from '../waiting';
import { isWindowShown, onWindowShown } from '../windowShown';
import { useAllChannels } from './channelIndex';
import { initThreadIndex, useThreadOnDesk, useThreadOnScreen, useThreads } from './threadIndex';

type Ui = ReturnType<typeof useStore.getState>['ui'];

/** The user has chats: they are in Agent mode or left some open there. Only then is the index read, which starts the chat service. */
export function useHasChats(): boolean {
  const isAgentMode = useAppMode() === 'agent';
  const hasOpen = useStore((st) => {
    const agentMode = agentModeSettingsOf(st.s.settings);
    return agentMode.openThreads.length > 0 || shownThreadsOf(agentMode).length > 0;
  });
  return isAgentMode || hasOpen;
}

function subscribeLook(listener: () => void): () => void {
  const off = onWindowShown(listener);
  window.addEventListener('focus', listener);
  window.addEventListener('blur', listener);
  return () => {
    off();
    window.removeEventListener('focus', listener);
    window.removeEventListener('blur', listener);
  };
}
const isLooking = (): boolean => document.hasFocus() && isWindowShown();

/** The user looks at this window. */
export const useIsLooking = (): boolean => useSyncExternalStore(subscribeLook, isLooking, isLooking);

/** The cells that a window of their own has in front of the user, as one text. */
function cellsInOtherWindows(s: AppState, { waits }: Ui): string {
  const said = Object.keys(waits).filter((id) => waits[id].inFront);
  if (said.length === 0) return '';
  const owners = cellOwners(s);
  return said.filter((id) => owners.has(id)).join('\n');
}

/** Whether the user has a chat or a cell in front of them, by its key. */
function useIsShown(): (key: string) => boolean {
  const looks = useIsLooking();
  const threadId = useThreadOnScreen();
  const onDesk = useThreadOnDesk();
  const hasGrid = useFrame((frame) => frame.surface === 'grid' || frame.surface === 'split');
  const cells = useStore((st) => (looks && hasGrid && !st.ui.settingsActive ? cellsInFront(st.s, st.ui).join('\n') : ''));
  const elsewhere = useStore((st) => cellsInOtherWindows(st.s, st.ui));
  return useMemo(() => {
    const keys = new Set([...(looks && threadId !== null ? [threadKey(threadId)] : []), ...(onDesk !== null ? [threadKey(onDesk)] : []), ...`${cells}\n${elsewhere}`.split('\n').filter(Boolean).map(cellKey)]);
    return (key) => keys.has(key);
  }, [looks, threadId, onDesk, cells, elsewhere]);
}

/** The agent cells that need the user, and those of `places` that did a moment ago, as one text: nothing is drawn again for the others. */
function needingCells(s: AppState, { statuses, waits }: Ui, places: Places): string {
  const found = s.projects.flatMap((project) => project.tabs.flatMap((tab) => tab.cells.flatMap((cell): ListedCell[] => {
    const wait = waits[cell.id];
    const queued = cell.promptQueue?.items.length ?? 0;
    if (!wait && !places.has(cellKey(cell.id))) return [];
    const facts = {
      agent: !cell.ssh && getProfile(s, cell.profileId).cli !== 'shell', status: statuses[cell.id], wait: wait?.kind, error: wait?.error, seen: wait?.seenAt !== undefined, queued, muted: cell.muted === true,
    };
    if (!factsOfCell(facts).needs && !places.has(cellKey(cell.id))) return [];
    return [{ cellId: cell.id, projectId: project.id, tabId: tab.id, facts, at: wait?.since ?? 0 }];
  })));
  return JSON.stringify(found);
}

/** What the agents of chats ask in the dialogs of this window, like whether they may show a file; by thread, the oldest question. */
export function useQuestions(): ReadonlyMap<string, string> {
  const { tr } = useI18n();
  const dialogs = useMcpDialogs();
  return useMemo(() => new Map(dialogs.flatMap((dialog): [string, string][] => {
    const threadId = threadIdOf(dialog.cell);
    return threadId === null ? [] : [[threadId, questionText(dialog, tr)]];
  }).reverse()), [dialogs, tr]);
}

/** The chats that can be opened, the archived ones too, as the lists show them. One whose agent asks in a dialog waits for the user as well. */
export function useOpenableThreads(questions: ReadonlyMap<string, string>): readonly ChatThread[] {
  const projects = useStore((st) => st.s.projects);
  const all = useThreads(ALL);
  return useMemo(() => (
    all.filter((t) => projects.some((p) => p.id === t.projectId)).map(asListed).map((t) => (questions.has(t.id) ? { ...t, needsYou: true } : t))
  ), [all, projects, questions]);
}
const ALL = { includeArchived: true };

const NO_PLACES: Places = new Map();

export interface Needs extends NeedsGroup {
  threads: readonly ChatThread[];
  /** By thread: what its agent asks in a dialog of this window. */
  questions: ReadonlyMap<string, string>;
}

/** The group on top. `isStill`: the pointer or a key is in the list, so no row comes or goes. */
export function useNeeds(isStill = false): Needs {
  const hasChats = useHasChats();
  // The list says when they cannot be read.
  useEffect(() => { if (hasChats) initThreadIndex().catch(() => undefined); }, [hasChats]);
  const questions = useQuestions();
  const threads = useOpenableThreads(questions);
  const channels = useAllChannels(hasChats);
  const runs = useWaitingRuns();
  const places = useRef(NO_PLACES);
  const cellsText = useStore((st) => needingCells(st.s, st.ui, places.current));
  const cells = useMemo(() => JSON.parse(cellsText) as ListedCell[], [cellsText]);
  const isShown = useIsShown();
  const [, wake] = useReducer((n: number) => n + 1, 0);
  const group = needsGroup({ threads, cells, runs, channels, isShown, places: places.current, now: Date.now(), isStill });
  useLayoutEffect(() => { places.current = group.places; });
  const { nextAt } = group;
  useEffect(() => {
    if (nextAt === null || isStill) return;
    const timer = window.setTimeout(wake, Math.max(0, nextAt - Date.now()) + 20);
    return () => window.clearTimeout(timer);
  }, [nextAt, isStill]);
  return { ...group, threads, questions };
}
