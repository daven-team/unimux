/** Automation (1.3.0) that starts threads and turns on its own; the serde mirror of Rust `unimux_chat::orchestration`. */

/** The automation that started a thread. */
export type AutomationOrigin =
  | { kind: 'routine'; routineId: string; runId: string }
  | { kind: 'workflow'; runId: string; stepId: string }
  | { kind: 'conductor'; channelId: string };

const ORIGIN_IDS = new Map<unknown, readonly string[]>([
  ['routine', ['routineId', 'runId']],
  ['workflow', ['runId', 'stepId']],
  ['conductor', ['channelId']],
]);

export function isAutomationOrigin(v: unknown): v is AutomationOrigin {
  if (typeof v !== 'object' || v === null) return false;
  const origin = v as Record<string, unknown>;
  return ORIGIN_IDS.get(origin.kind)?.every((id) => typeof origin[id] === 'string') ?? false;
}

/** What the actor id of an Agent mode thread starts with in the team service; a cell's is its bare id. */
export const THREAD_PREFIX = 'thread:';

export const threadActor = (threadId: string): string => `${THREAD_PREFIX}${threadId}`;
