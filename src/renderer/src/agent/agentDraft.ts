import type { AgentDraftTarget } from './openThread';

/** `openAgentDraft` of `openThread.ts`, for the rest of the app; loaded on demand, as it needs the whole app around the chat. */
export async function openAgentDraft(target: AgentDraftTarget, text: string): Promise<void> {
  return (await import('./openThread')).openAgentDraft(target, text);
}
