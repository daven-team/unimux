/** What is known of the chat in front: what it used, and where it works when that is not the folder of the project. */
import type { ChatThread } from '../../../../shared/chat';
import { hasUsage, ThreadCost } from '../../agent/ThreadCost';
import { useI18n } from '../../i18n';
import { Facts } from '../../ui/Facts';

export const hasFacts = (thread: ChatThread | null): thread is ChatThread => thread !== null && (hasUsage(thread) || thread.worktree !== undefined);

export function ChatFacts({ thread }: { thread: ChatThread }) {
  const { tr } = useI18n();
  return (
    <div className="agent-panel__facts">
      <Facts items={[
        { label: tr('Zużycie'), value: hasUsage(thread) && <ThreadCost thread={thread} /> },
        // Only an agent with a worktree of its own works somewhere else than in the project folder.
        { label: tr('Gałąź'), value: thread.worktree?.branch },
        // Its end tells the copy: it wraps and is never cut.
        { label: tr('Folder'), value: thread.worktree && <>{thread.worktree.path}</> },
      ]} />
    </div>
  );
}
