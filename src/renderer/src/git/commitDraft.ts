/** The commit message being written in each project: it outlives the Git panel, which closes and moves with the view. */
import { create } from 'zustand';

const useDrafts = create<Readonly<Record<string, string>>>(() => ({}));

export function setCommitDraft(projectId: string, message: string): void {
  useDrafts.setState({ [projectId]: message });
}

export const useCommitDraft = (projectId: string): string => useDrafts((drafts) => drafts[projectId] ?? '');
