/** What an archived chat left: a copy of the files (a worktree) with work in it. The user merges what they need and removes it here. */
import { useState, type JSX } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { removeThreadWorktree } from '../actions';
import { chatFailure } from '../agent/chatCall';
import { failureText } from '../agent/chatErrors';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { Icon } from '../ui/Icon';
import { Problem } from '../ui/Problem';
import './routines.css';

export function WorktreeCard({ thread, projectPath }: { thread: ChatThread; projectPath: string }): JSX.Element | null {
  const { tr } = useI18n();
  const [isBusy, setBusy] = useState(false);
  const { id, projectId, worktree } = thread;
  if (!worktree) return null;

  async function remove(): Promise<void> {
    if (!worktree || !await removeThreadWorktree(projectId, projectPath, worktree)) return;
    // Archiving once more lets the thread forget a worktree that is gone.
    const failure = await chatFailure(() => window.mc.chat.archive(id, true));
    if (failure) toast(tr(failureText(failure)), 'error');
  }

  return (
    <div className="worktree-card" title={worktree.path}>
      <Problem
        testId={`worktree-card-${id}`}
        mark={<Icon name="branch" size={16} />}
        announce={false}
        action={{
          label: tr('Usuń kopię'), loading: isBusy, testId: `worktree-remove-${id}`,
          onClick: () => {
            setBusy(true);
            void remove().finally(() => setBusy(false));
          },
        }}
      >
        {tr('Zmiany tego agenta czekają w osobnej kopii plików, na gałęzi {branch}. Zanim ją usuniesz, przenieś to, czego potrzebujesz.', { branch: worktree.branch })}
      </Problem>
    </div>
  );
}
