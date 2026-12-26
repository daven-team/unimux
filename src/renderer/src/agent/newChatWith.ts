/** Whom a new chat can be with, as the plus of the list and that of the dock say it. */
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderView } from '../../../shared/providers';
import type { AgentSummary } from './agentDirectory';
import { whyNotReady } from './providerReady';

/** `ready`: a chat can start with it now, which its version alone does not say. */
export type Candidate = AgentSummary & { isSignedOut: boolean };

export function candidate(agent: AgentSummary, views: readonly ProviderView[]): Candidate {
  const view = views.find(({ id }) => id === agent.provider);
  const reason = view?.enabled ? whyNotReady(view) : null;
  return { ...agent, ready: view?.enabled ? reason === null : agent.ready, isSignedOut: reason === 'signedOut' };
}

/** What stands on the row of one that cannot start. */
export const candidateNeeds = ({ ready, isSignedOut }: Candidate): MessageKey | undefined =>
  ready ? undefined : isSignedOut ? 'Zaloguj się' : 'Dostawca niegotowy';
