/** What is known of the chat in front: what it used, and where it works when that is not the folder of the project. */
import type { ChatThread } from '../../../../shared/chat';
import { hasUsage, ThreadCost } from '../../agent/ThreadCost';
import { useI18n } from '../../i18n';
import { Facts } from '../../ui/Facts';

export const hasFacts = (thread: ChatThread | null): thread is ChatThread => thread !== null && (hasUsage(thread) || thread.worktree !== undefined);

/** The rows of it, in a `RowCard`. */
export function ChatFacts({ thread }: { thread: ChatThread }) {
  const { tr } = useI18n();
  const { worktree } = thread;
  return (
    <>
      {hasUsage(thread) && <ThreadCost thread={thread} />}
      {/* Only an agent with a worktree of its own works somewhere else than in the project folder. */}
      {worktree && (
        <div className="agent-panel__facts">
          {/* The end of a folder tells the copy: it wraps and is never cut. */}
          <Facts items={[{ label: tr('Gałąź'), value: worktree.branch }, { label: tr('Folder'), value: <>{worktree.path}</> }]} />
        </div>
      )}
    </>
  );
}
