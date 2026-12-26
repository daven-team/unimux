/** Moves one conversation between a chat thread and a terminal cell. Rust sees to it that only one of them runs it. */
import type { ChatThread, TerminalHandoff, ThreadStatus } from '../../../shared/chat';
import { isCliId } from '../../../shared/cliStatus';
import { growLayout } from '../../../shared/layout';
import { normalizeProjectPath } from '../../../shared/platform';
import type { ProviderId } from '../../../shared/providers';
import { activeTab, findCell } from '../../../shared/state';
import type { SessionInfo } from '../../../shared/types';
import { restartCell, resumeSession, switchProject } from '../actions';
import { tr } from '../i18n';
import { setAppMode } from '../shell/appModeActions';
import { askChoice, getS, getUi, setUi, toast } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { BUILTIN, nameOfAgent } from './agentDirectory';
import { openThread } from './agentUi';
import { chatFailure } from './chatCall';
import { failureOf, failureText, type ChatFailure } from './chatErrors';
import { shownTitle } from './machineLine';
import { noteThread, whenThread } from './threadIndex';

/** The service merges thread changes for 100 ms, so right after an answer the index may still show an older status. */
const INDEX_LAG_MS = 150;
const BUSY: readonly ThreadStatus[] = ['starting', 'resuming', 'working', 'needsYou'];

/** Claude and Codex resume the same sessions in both modes; the other providers do not. */
export const canHandOver = (provider: ProviderId): boolean => isCliId(provider);

export function handoffSessionInfo(h: TerminalHandoff, thread: ChatThread): SessionInfo {
  const { createdAt, updatedAt, worktree, agentRef } = thread;
  return {
    cli: h.provider, id: h.sessionId, cwd: h.cwd, title: shownTitle(thread), startedAt: createdAt, updatedAt,
    ...(worktree ? { worktree: { ...worktree, label: worktree.branch, exists: true } } : {}),
    // A built-in agent is the profile of the cell.
    ...(agentRef && !agentRef.startsWith(BUILTIN) ? { agentRef } : {}),
  };
}

const complain = (failure: ChatFailure): void => toast(tr(failureText(failure)), 'error');

/** The newest attempt per thread: a later click takes over from one that still waits for the turn to end. */
const attempts = new Map<string, symbol>();

/** Opens the conversation of a thread in a new terminal cell. The user chooses what happens to a turn that runs. */
export async function openInTerminal(thread: ChatThread): Promise<void> {
  const attempt = Symbol(thread.id);
  attempts.set(thread.id, attempt);
  const isCurrent = () => attempts.get(thread.id) === attempt;
  let waits = false;
  try {
    for (;;) {
      const result = await window.mc.chat.openInTerminal(thread.id);
      if (!isCurrent()) return;
      if (result.ok) return resumeInCell(result.handoff, thread);
      if (result.code !== 'busy') return complain(result);
      if (!waits) {
        const choice = await askChoice(tr('Agent pracuje'), shownTitle(thread) || nameOfAgent(thread.agentRef), [
          { label: tr('Poczekaj do końca tury'), value: 'wait', primary: true },
          { label: tr('Przerwij teraz'), value: 'interrupt', danger: true },
        ]);
        if (choice === null || !isCurrent()) return;
        waits = choice === 'wait';
        const failure = waits ? null : await chatFailure(() => window.mc.chat.interrupt(thread.id));
        if (failure) return complain(failure);
      }
      await new Promise((resolve) => setTimeout(resolve, INDEX_LAG_MS));
      await whenThread(thread.id, (t) => !t || !BUSY.includes(t.status));
      if (!isCurrent()) return;
    }
  } catch (error) {
    complain(failureOf(error));
  } finally {
    if (isCurrent()) attempts.delete(thread.id);
  }
}

function resumeInCell(handoff: TerminalHandoff, thread: ChatThread): void {
  if (thread.projectId !== getS().activeProjectId) switchProject(thread.projectId);
  setAppMode('cli');
  const project = getS().projects.find((p) => p.id === thread.projectId);
  const isElsewhere = !thread.worktree && !!project && normalizeProjectPath(handoff.cwd) !== normalizeProjectPath(project.path);
  const tab = activeTab(project ?? null);
  const isFull = !!tab && !growLayout(tab.layout);
  resumeSession(handoffSessionInfo(handoff, thread), isFull ? 'newTab' : 'newCell', isElsewhere ? handoff.cwd : undefined);
}

/** Stops the agent of a cell and goes on with its conversation in the chat. */
export async function openCellAsChat(cellId: string): Promise<void> {
  const before = getUi().statuses[cellId];
  if (before === 'working' || before === 'waiting') {
    const choice = await askChoice(tr('Otwórz jako czat'), tr('Zatrzymać agenta w komórce i otworzyć rozmowę jako czat?'), [
      { label: tr('Otwórz jako czat'), value: 'open', primary: true },
    ]);
    if (choice === null) return;
  }
  if (!findCell(getS(), cellId)?.cell.session) return;
  let thread: ChatThread;
  try {
    await window.mc.killCellAndWait(cellId);
    const result = await window.mc.chat.adoptCell(cellId);
    if (!result.ok) {
      complain(result);
      // The conversation stays with the cell.
      if (before !== 'exited') restartCell(cellId, 'resume');
      return;
    }
    ({ thread } = result);
  } catch (error) {
    complain(failureOf(error));
    return;
  }
  terminals.ended(cellId, 0);
  setUi((ui) => {
    // Why it could not start, for example that the conversation was open in Agent mode already, matters no more.
    const { [cellId]: _, ...cellErrors } = ui.cellErrors;
    return { cellErrors, cellNotices: { ...ui.cellNotices, [cellId]: tr('Rozmowa przeniesiona do trybu Agent') } };
  });
  noteThread(thread);
  setAppMode('agent');
  openThread(thread.id);
}
