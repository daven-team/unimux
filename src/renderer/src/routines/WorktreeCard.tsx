/** What an archived thread left: a worktree with work in it. The user merges what they need and removes it here. */
import { useState, type JSX } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { removeThreadWorktree } from '../actions';
import { chatFailure } from '../agent/chatCall';
import { failureText } from '../agent/chatErrors';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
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
    <Callout
      tone="warning"
      className="worktree-card"
      testId={`worktree-card-${id}`}
      title={tr('Worktree tego wątku został na dysku')}
      actions={(
        <Button
          size="sm"
          testId={`worktree-remove-${id}`}
          loading={isBusy}
          onClick={() => {
            setBusy(true);
            void remove().finally(() => setBusy(false));
          }}
        >
          {tr('Sprawdź i usuń')}
        </Button>
      )}
    >
      {tr('Scal z brancha {branch} to, czego potrzebujesz, a potem usuń worktree: {path}', { branch: worktree.branch, path: worktree.path })}
    </Callout>
  );
}
