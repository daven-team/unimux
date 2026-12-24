/** The commit message being written in each project and worktree: it outlives the Git panel, which closes and moves with the view. */
import { create } from 'zustand';

const useDrafts = create<Readonly<Record<string, string>>>(() => ({}));

const keyOf = (projectId: string, worktree: string | undefined): string => `${projectId}\n${worktree ?? ''}`;

export function setCommitDraft(projectId: string, worktree: string | undefined, message: string): void {
  useDrafts.setState({ [keyOf(projectId, worktree)]: message });
}

export const useCommitDraft = (projectId: string, worktree: string | undefined): string => useDrafts((drafts) => drafts[keyOf(projectId, worktree)] ?? '');
