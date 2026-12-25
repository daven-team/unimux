/** What the agent of a thread does right now, from what its chat holds. */
import type { ChatItem } from '../../../shared/chatEvents';
import { shortText } from '../../../shared/secretMask';
import { LABEL_CHARS, stepLabel, type StepLabel } from '../../../shared/stepLabel';
import type { ThreadModel } from './threadModel';

/** `since`: when it began. Plain data, compared as JSON. */
export type Live =
  | { kind: 'waiting'; for: 'question' | 'permission' }
  | { kind: 'retry'; attempt: number; max: number | null; nextAt: number | null; since: number }
  | { kind: 'compacting'; since: number }
  | { kind: 'step'; label: StepLabel; since: number }
  | { kind: 'plan'; text: string; since: number | null }
  | { kind: 'writing' | 'thinking'; since: number | null };

/** Every frame of a streamed output asks, and an item never changes in place. */
const labels = new WeakMap<ChatItem, StepLabel | null>();

function labelOf(item: ChatItem): StepLabel | null {
  let label = labels.get(item);
  if (label === undefined) labels.set(item, label = stepLabel(item));
  return label;
}

/** A subagent is at work, maybe since an earlier turn. */
const hasSubagent = (m: ThreadModel): boolean => m.order.some((key) => {
  const entry = m.entries.get(key);
  return entry?.kind === 'item' && entry.item.kind === 'subagent' && entry.item.status === 'running';
});

/** The first of these that holds: it waits for the user, tries again, shortens the conversation, runs a step, writes, is at a step of its plan, thinks; a subagent and its calls count only when it does nothing itself. */
export function liveState(m: ThreadModel): Live | null {
  if (!m.working || m.hasNewer) return null;
  const held = [...m.entries.values()].find((entry) => entry.kind === 'approval' && entry.outcome === null);
  if (held?.kind === 'approval') return { kind: 'waiting', for: held.request.kind === 'question' ? 'question' : 'permission' };
  if (m.activity) {
    const { at: since, ...activity } = m.activity;
    return activity.kind === 'retry' ? { kind: 'retry', attempt: activity.attempt, max: activity.max ?? null, nextAt: activity.nextAt ?? null, since } : { kind: 'compacting', since };
  }
  let step: ChatItem | null = null;
  let resumedAt = 0;
  let isWriting = false;
  let isThinking = false;
  let plan: string | null = null;
  let hasPlan = false;
  // The wait for an answer, a retry and a compaction are no time of what goes on after them.
  let since = m.resumedAt;
  const seen = (at: number): void => { since = Math.max(since ?? 0, at); };
  // The turn that runs: from the end back to the end of the one before it.
  for (let i = m.order.length - 1; i >= 0; i--) {
    const entry = m.entries.get(m.order[i]);
    if (entry?.kind === 'turnEnd') break;
    if (entry?.kind === 'user') seen(entry.at);
    if (entry?.kind !== 'item') continue;
    const { item, streaming } = entry;
    // The user settles it whenever they like.
    if (item.kind === 'question') continue;
    seen(item.endedAt ?? item.startedAt);
    if (item.kind === 'plan' && !hasPlan) {
      hasPlan = true;
      plan = item.steps.find(({ status }) => status === 'inProgress')?.text ?? null;
    }
    if (!streaming || item.endedAt !== null) continue;
    if (item.kind === 'agentMessage') isWriting = true;
    else if (item.kind === 'reasoning') isThinking = true;
    // The newest one, and a subagent only while nothing else runs.
    else if (labelOf(item) && (!step || step.kind === 'subagent' && item.kind !== 'subagent')) {
      step = item;
      resumedAt = entry.resumedAt ?? 0;
    }
  }
  // While the agent writes or thinks, a subagent runs in the background, and the calls it makes are steps of this turn too.
  if (step && !((isWriting || isThinking) && hasSubagent(m))) return { kind: 'step', label: labelOf(step)!, since: Math.max(step.startedAt, resumedAt) };
  if (isWriting) return { kind: 'writing', since };
  if (plan) return { kind: 'plan', text: shortText(plan, LABEL_CHARS), since };
  return { kind: 'thinking', since };
}
