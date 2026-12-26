/** Sends a request of the user to an agent while they stay where they are. Reached only through `import()`: it brings the chat along. */
import type { ChatErrorCode } from '../../../shared/chat';
import type { ProviderId, ProviderView } from '../../../shared/providers';
import type { Settings } from '../../../shared/types';
import { getS } from '../store';
import { BUILTIN, builtinAgents } from './agentDirectory';
import { startFromDraft } from './agentUi';
import { ChatRequestError } from './chatErrors';
import { requestProvider } from './requestProvider';

/**
 * Why no chat can start with a provider, `null` when one can. `agentReady` tells of the version alone, never of the sign-in. As
 * long as the version is not known the service decides: it waits for the search and has the words for what it finds.
 */
export function obstacle({ status, version, agentReady, signedIn }: ProviderView): ChatErrorCode | null {
  if (status === 'notInstalled') return 'notInstalled';
  if (version !== undefined && !agentReady) return 'versionTooOld';
  return signedIn === false ? 'signedOut' : null;
}

/** The default provider when it is ready or still being looked for, else a ready one, else one of which too little is known. */
function chooseProvider(views: readonly ProviderView[], settings: Settings): ProviderId {
  const able = views.filter((v) => builtinAgents([v]).length > 0);
  const choose = (from: readonly ProviderView[]) => requestProvider(from.map((v) => v.id), settings);
  const free = able.filter((v) => obstacle(v) === null);
  const provider = choose([...free.filter((v) => v.agentReady), ...free.filter((v) => !v.agentReady && v.status === 'connecting')]) ?? choose(free);
  if (provider !== undefined) return provider;
  const wanted = able.find((v) => v.id === choose(able));
  throw new ChatRequestError({ code: (wanted && obstacle(wanted)) ?? 'notInstalled' });
}

/**
 * Starts a chat with `text` as its first message, on the default provider or on another one that can work now; its agents have
 * the unimux tools. The chat gets a tab and never comes to the front. The user is asked about a new folder as everywhere.
 * Rejects with a `ChatRequestError` when nothing started.
 */
export async function startRequest(text: string, { projectId }: { projectId: string }): Promise<{ threadId: string }> {
  // The list of agents is not read in CLI mode.
  const views = await window.mc.providers.list();
  const { projects, settings } = getS();
  if (!projects.some((p) => p.id === projectId)) throw new ChatRequestError({ code: 'refused', key: 'Projekt już nie istnieje.' });
  const draft = { agentRef: BUILTIN + chooseProvider(views, settings), projectId, model: null, permission: null };
  return { threadId: await startFromDraft(draft, { text, attachments: [] }, undefined, { isInBackground: true }) };
}
