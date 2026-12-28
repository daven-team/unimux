// State of one repository for the Git panel: the status, refreshed when the window gets the focus (debounced), after operations and
// after an agent turn in the shown folder (the project or the worktree on screen).
// The hook lives as long as the panel is on screen, so a hidden panel runs nothing: no listener, no timer.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitErrorCode, GitStatus } from '../../../shared/git';
import { onTurnRefresh, refreshMatches } from '../turnRefresh';
import { forgetRepo, recallRepo, rememberRepo } from './repoMemory';

export interface RepoError { code: GitErrorCode; message: string }

export interface GitRepoState {
  status: GitStatus | null;
  /** The status was read since the folder came on screen; else it is the one remembered from the last time. */
  isFresh: boolean;
  error: RepoError | null;
  loading: boolean;
  /** Reads the status after `delay` ms (calls within the delay collapse into one). */
  refresh(delay?: number): void;
  /** Reads the status now and resolves when it is in (for a visible "refreshing" state). */
  reload(): Promise<void>;
}

/**
 * `enabled` is false while the repository is not trusted: the status runs the repository's filters, so it is not asked for at all
 * (neither on opening the panel nor when the window gets the focus). `folder` names the folder in repoMemory.
 */
export function useGitRepo(projectId: string, worktree: string | undefined, folder: string, enabled = true): GitRepoState {
  const [read, setRead] = useState<{ folder: string; status: GitStatus } | null>(null);
  const isFresh = read?.folder === folder;
  const status = isFresh ? read.status : recallRepo(folder)?.status ?? null;
  const [error, setError] = useState<RepoError | null>(null);
  const [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  const hasRead = useRef(isFresh);
  hasRead.current = isFresh;
  const load = useCallback(async () => {
    if (!enabled) return;
    const mine = ++sequence.current;
    // What is only remembered goes with the error: nothing says that it still holds.
    const fail = (why: RepoError): void => { if (!hasRead.current) forgetRepo(folder); setError(why); };
    try {
      const result = await window.mc.git.status(projectId, worktree ? { worktree } : {});
      if (mine !== sequence.current) return; // a newer read is on its way
      if (result.ok) { rememberRepo(folder, { status: result.data }); setRead({ folder, status: result.data }); setError(null); }
      else fail({ code: result.code, message: result.error });
    } catch (e) {
      if (mine === sequence.current) fail({ code: 'failed', message: String(e) });
    } finally {
      if (mine === sequence.current) setLoading(false);
    }
  }, [projectId, worktree, folder, enabled]);

  // What is on screen when the wait is over: an operation can end after the panel went on to another worktree.
  const current = useRef(load);
  current.current = load;
  const refresh = useCallback((delay = 250) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void current.current(), delay);
  }, []);

  useEffect(() => {
    setRead(null);
    setError(null);
    setLoading(enabled);
    void load();
    const onFocus = (): void => refresh(400);
    window.addEventListener('focus', onFocus);
    // Already debounced per project and worktree (turnRefresh); a status only, never a write, and nothing while not trusted.
    const offTurn = onTurnRefresh((target) => {
      if (enabled && refreshMatches(target, projectId, worktree)) refresh(0);
    });
    return () => { window.clearTimeout(timer.current); sequence.current++; window.removeEventListener('focus', onFocus); offTurn(); };
  }, [load, refresh, enabled, projectId, worktree]);

  return { status, isFresh, error, loading, refresh, reload: load };
}
