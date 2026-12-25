/** Sends a request of the user to an agent while they stay where they are. Reached only through `import()`: it brings the chat along. */
import type { ChatErrorCode } from '../../../shared/chat';
import type { ProviderStatusKind } from '../../../shared/providers';
import { getS } from '../store';
import { BUILTIN, builtinAgents } from './agentDirectory';
import { startFromDraft } from './agentUi';
import { ChatRequestError } from './chatErrors';
import { requestProvider } from './requestProvider';

const NOT_READY: Partial<Record<ProviderStatusKind, ChatErrorCode>> = { signInNeeded: 'signedOut', updateRequired: 'versionTooOld' };

/**
 * Starts a chat with `text` as its first message, on the default provider or on another one that is ready; its agents have
 * the unimux tools. The chat gets a tab and never comes to the front. The user is asked about a new folder as everywhere.
 * Rejects with a `ChatRequestError` when nothing started.
 */
export async function startRequest(text: string, { projectId }: { projectId: string }): Promise<{ threadId: string }> {
  // The list of agents is not read in CLI mode.
  const views = await window.mc.providers.list();
  const { projects, settings } = getS();
  if (!projects.some((p) => p.id === projectId)) throw new ChatRequestError({ code: 'refused', key: 'Projekt już nie istnieje.' });
  const agents = builtinAgents(views);
  const provider = requestProvider(agents.filter((a) => a.ready).map((a) => a.provider), settings);
  if (provider === undefined) {
    const wanted = requestProvider(agents.map((a) => a.provider), settings);
    const status = views.find((v) => v.id === wanted)?.status;
    throw new ChatRequestError({ code: (status && NOT_READY[status]) ?? 'notInstalled' });
  }
  const draft = { agentRef: BUILTIN + provider, projectId, model: null, permission: null };
  return { threadId: await startFromDraft(draft, { text, attachments: [] }, undefined, { isInBackground: true }) };
}
