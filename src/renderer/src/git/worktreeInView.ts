// The git worktree the user looks at: in CLI mode the one of the focused cell, in Agent mode the one of the chat on screen.
// Agent mode tells its thread here, so the Git panel needs no code of the chat.
import { create } from 'zustand';
import { findCell } from '../../../shared/state';
import { useAppMode } from '../shell/appModeActions';
import { useStore } from '../store';

const useChatWorktree = create<{ path: string | undefined }>(() => ({ path: undefined }));

/** The worktree of the thread in the chat; undefined without a thread and for one that works in the project folder. */
export const setChatWorktree = (path: string | undefined): void => useChatWorktree.setState({ path });

/** Its folder; undefined when the work is done in the project folder. */
export function useWorktreeInView(): string | undefined {
  const mode = useAppMode();
  const ofChat = useChatWorktree((st) => st.path);
  const ofCell = useStore((st) => { const id = st.ui.focusedCellId; return id ? findCell(st.s, id)?.cell.worktree?.path : undefined; });
  return mode === 'agent' ? ofChat : ofCell;
}
