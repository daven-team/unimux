/** What the threads board lists, for the page and for the count on its tile. It sits in the main bundle: no models of threads here. */
import { useMemo } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { threadIdOf } from '../../../shared/conductor';
import type { ProviderId } from '../../../shared/providers';
import { getProfile } from '../../../shared/state';
import type { AppState } from '../../../shared/types';
import type { WaitMark } from '../../../shared/waiting';
import { cellTitle, useAgentFileNames } from '../cellNames';
import { useI18n } from '../i18n';
import { questionText, useMcpDialogs } from '../mcpDialogs';
import { useWaitingRuns } from '../routines/approvals';
import { useStore } from '../store';
import type { BoardCell, WaitingRun } from './boardSections';
import { useThreads } from './threadIndex';

/** A cell with what its row shows. */
export interface ShownCell extends BoardCell {
  provider: ProviderId;
  place: string;
}

function useBoardCells(): ShownCell[] {
  const projects = useStore((st) => st.s.projects);
  const { tr } = useI18n();
  useAgentFileNames();
  const profiles = useStore((st) => st.s.profiles);
  const settings = useStore((st) => st.s.settings);
  const statuses = useStore((st) => st.ui.statuses);
  const waits = useStore((st) => st.ui.waits);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  return projects.flatMap((project) => project.tabs.flatMap((tab) => tab.cells.map((cell) => {
    const profile = getProfile({ profiles } as AppState, cell.profileId);
    const wait: WaitMark | undefined = waits[cell.id];
    return {
      cellId: cell.id,
      projectId: project.id,
      tabId: tab.id,
      title: cellTitle(cell, { profiles, settings }, sessionTitles, tr),
      agent: !cell.ssh && profile.cli !== 'shell',
      status: statuses[cell.id],
      wait,
      queued: cell.promptQueue?.items.length ?? 0,
      updatedAt: wait?.since ?? 0,
      provider: profile.cli,
      place: `${tab.name} · ${project.name}`,
    };
  })));
}

/** What the agents of chats ask in the dialogs of this window, like whether they may show a file; by thread, the oldest question. */
function useQuestions(): ReadonlyMap<string, string> {
  const { tr } = useI18n();
  const dialogs = useMcpDialogs();
  return useMemo(() => new Map(dialogs.flatMap((dialog): [string, string][] => {
    const threadId = threadIdOf(dialog.cell);
    return threadId === null ? [] : [[threadId, questionText(dialog, tr)]];
  }).reverse()), [dialogs, tr]);
}

export interface BoardFeed {
  threads: readonly ChatThread[];
  cells: readonly ShownCell[];
  runs: readonly WaitingRun[];
  /** By thread: what its agent asks in a dialog of this window. */
  questions: ReadonlyMap<string, string>;
}

export function useBoardFeed(): BoardFeed {
  const projects = useStore((st) => st.s.projects);
  const all = useThreads();
  const questions = useQuestions();
  // A thread of a removed project cannot be opened. One whose agent asks in a dialog waits for the user as well.
  const threads = useMemo(() => (
    all.filter((t) => projects.some((p) => p.id === t.projectId)).map((t) => (questions.has(t.id) ? { ...t, needsYou: true } : t))
  ), [all, projects, questions]);
  return { threads, cells: useBoardCells(), runs: useWaitingRuns(), questions };
}
