/** What the tab "Zadania" keeps while it is not on the screen: the page that is open and what was typed. Another tab of the panel, a panel put away, another project and the way back lose none of it. */
import { create } from 'zustand';

export type View = { page: 'task' | 'agent'; id: string } | { page: 'agents' | 'activity' | 'new' };

/** `chosen`: the cell of the agent; empty until the user chose one. */
export interface TaskDraft { chosen: string; title: string; prompt: string }

interface TeamStore {
  /** By project, the page on top last. */
  views: Readonly<Record<string, readonly View[]>>;
  /** By project. */
  tasks: Readonly<Record<string, TaskDraft>>;
  /** By the cell of the agent they are for. */
  replies: Readonly<Record<string, string>>;
}

export const useTeamStore = create<TeamStore>(() => ({ views: {}, tasks: {}, replies: {} }));

export const NO_VIEWS: readonly View[] = [];
export const NO_TASK: TaskDraft = { chosen: '', title: '', prompt: '' };

export const viewsOf = (projectId: string): readonly View[] => useTeamStore.getState().views[projectId] ?? NO_VIEWS;
export const setViews = (projectId: string, views: readonly View[]): void => useTeamStore.setState((st) => ({ views: { ...st.views, [projectId]: views } }));

export const changeTaskDraft = (projectId: string, change: Partial<TaskDraft>): void =>
  useTeamStore.setState((st) => ({ tasks: { ...st.tasks, [projectId]: { ...(st.tasks[projectId] ?? NO_TASK), ...change } } }));
export const setReplyDraft = (cellId: string, text: string): void => useTeamStore.setState((st) => ({ replies: { ...st.replies, [cellId]: text } }));

/** It was sent. What was typed since stays. */
export function dropTaskDraft(projectId: string, sent: TaskDraft): void {
  if (useTeamStore.getState().tasks[projectId] === sent) changeTaskDraft(projectId, NO_TASK);
}
export function dropReplyDraft(cellId: string, sent: string): void {
  if (useTeamStore.getState().replies[cellId] === sent) setReplyDraft(cellId, '');
}
