// The agents of a grid as the user knows them: the label of a cell (its name, the conversation title or what runs in it), which
// Claude or Codex cells are in the middle of a turn (closing them would cut the turn), and the text listing them.
import { getProfile } from './state';
import type { CellStatus } from './status';
import type { AppState, Cell } from './types';

/** The label a cell header shows: the name the user gave it, else the conversation title, else `program`, what runs in it. */
export function cellLabel(cell: Pick<Cell, 'name' | 'session'>, sessionTitles: Readonly<Record<string, string>>, program: string): string {
  const name = cell.name?.trim();
  if (name) return name;
  const title = cell.session ? sessionTitles[cell.session.id]?.trim() : undefined;
  return title || program;
}

export interface WorkingAgent { cellId: string; label: string }

/** What to call an own agent by its reference. */
export type AgentNamer = (agentRef: string) => string;

/** Claude and Codex cells among `cellIds` that are working right now (waiting for you, idle or exited cells do not count). */
export function workingAgents(
  s: AppState, cellIds: Iterable<string>, statuses: Readonly<Record<string, CellStatus>>, sessionTitles: Readonly<Record<string, string>>, nameOfAgent: AgentNamer,
): WorkingAgent[] {
  const wanted = new Set(cellIds);
  const out: WorkingAgent[] = [];
  for (const p of s.projects) for (const t of p.tabs) for (const c of t.cells) {
    if (!wanted.has(c.id) || statuses[c.id] !== 'working' || c.ssh) continue;
    const profile = getProfile(s, c.profileId);
    if (profile.cli === 'shell') continue;
    out.push({ cellId: c.id, label: cellLabel(c, sessionTitles, c.agentRef ? nameOfAgent(c.agentRef) : profile.name) });
  }
  return out;
}

/** An Agent mode thread in the middle of a turn; `askingSince`: the turn waits for an answer of the user, since then (ms). */
export interface BusyThread { id: string; projectId: string; label: string; askingSince?: number }
/** An open run of a workflow or routine. `worker`: who does its step now, a thread id or `cell:<id>`; `waits`: it does not go on
 * by itself (an approval, the reset of a limit, the end of the pause), so it outlives a restart and ends only with its project. */
export interface BusyRun { id: string; projectId: string; label: string; worker?: string; waits?: boolean }
/** What works outside the cells. The backend tells it (agent_work.rs), so no window has to load the chat for it. */
export interface ChatWork { threads: BusyThread[]; runs: BusyRun[] }
export const NO_CHAT_WORK: ChatWork = { threads: [], runs: [] };
/** Why main asks: the window closes and unimux may stay in the background, or unimux ends, for a `restart` to come back. What
 * goes on without the window: the `dock`, an automation (`schedule`) and the next chat that goes on by itself (`resume`, ms). */
export interface CloseQuestion { kind: 'close' | 'quit'; dock: boolean; schedule: boolean; resume: { name: string; at: number } | null; restart: boolean }

/**
 * `work` in the terms of cells: who works, and who waits for the user. A run counts on its own only while nobody else counts
 * for it, and one that waits only in `waiting`; `cells` are the cells that count already, as working or as waiting for the user.
 */
export function splitChatWork(work: ChatWork, cells: Iterable<string>): { working: WorkingAgent[]; asking: Array<WorkingAgent & { since: number }>; waiting: WorkingAgent[] } {
  const counted = new Set([...work.threads.map((t) => t.id), ...[...cells].map((id) => `cell:${id}`)]);
  const working: WorkingAgent[] = [];
  const asking: Array<WorkingAgent & { since: number }> = [];
  const waiting: WorkingAgent[] = [];
  for (const t of work.threads) {
    if (t.askingSince === undefined) working.push({ cellId: t.id, label: t.label });
    else asking.push({ cellId: t.id, label: t.label, since: t.askingSince });
  }
  for (const r of work.runs) if (!r.worker || !counted.has(r.worker)) (r.waits ? waiting : working).push({ cellId: r.id, label: r.label });
  return { working, asking, waiting };
}

/** The part of `work` in one project. */
export const chatWorkIn = (work: ChatWork, projectId: string): ChatWork =>
  ({ threads: work.threads.filter((t) => t.projectId === projectId), runs: work.runs.filter((r) => r.projectId === projectId) });

/** Every cell id of the open grids (quitting the app closes them all). */
export const allCellIds = (s: AppState): string[] => s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells.map((c) => c.id)));

/** Whether closing should ask first: the setting is on and at least one affected agent is working. */
export const shouldConfirmClose = (s: AppState, working: readonly WorkingAgent[]): boolean => s.settings.confirmCloseWorking && working.length > 0;

/** The first `max` names joined by commas, then "+N" for the rest. */
export function namesList(labels: readonly string[], max = 3): string {
  const shown = labels.slice(0, max).join(', ');
  return labels.length > max ? `${shown} +${labels.length - max}` : shown;
}
