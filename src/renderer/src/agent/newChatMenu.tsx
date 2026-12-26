/** The menu of the plus over the list: whom to start a chat with, then a new agent and a new group. */
import { agentLabel } from '../../../shared/agentNames';
import { newChatRows } from '../../../shared/chatList';
import { providerSignInMethods, type ProviderView } from '../../../shared/providers';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { tr } from '../i18n';
import { startProviderSignIn } from '../providers/signIn';
import { openSettings } from '../settings/openSettings';
import { chooseAppMode } from '../shell/appModeActions';
import { getS } from '../store';
import { openMenuAt } from '../ui/ContextMenu';
import type { MenuItem } from '../ui/types';
import { AgentAvatar } from './AgentAvatar';
import { agentRefSlug, listAgents, type AgentSummary } from './agentDirectory';
import { editGroup, searchInList } from './agentListUi';
import { openDraft } from './agentUi';
import { listThreads } from './threadIndex';

/** An empty chat with an agent, from wherever the user is. */
export function newChat(agentRef: string, projectId: string): void {
  chooseAppMode('agent');
  openDraft(agentRef, projectId);
}

/** The menu does not wait longer for the providers, which say what one that is not ready needs. */
const PROVIDERS_WAIT_MS = 500;

async function readProviders(): Promise<readonly ProviderView[]> {
  const late = new Promise<readonly ProviderView[]>((resolve) => { setTimeout(() => resolve([]), PROVIDERS_WAIT_MS); });
  return Promise.race([window.mc.providers.list(), late]).catch(() => []);
}

function agentItem(agent: AgentSummary, all: readonly AgentSummary[], views: readonly ProviderView[], projectId: string, button: HTMLElement): MenuItem {
  const { agentRef, provider, ready } = agent;
  const isSignedOut = !ready && views.find((view) => view.id === provider)?.signedIn === false;
  return {
    id: agentRef,
    label: agentLabel(agent, all, tr),
    media: <AgentAvatar agent={agent} mood={ready ? 'idle' : 'asleep'} size="sm" />,
    shortcut: ready ? undefined : tr(isSignedOut ? 'Zaloguj się' : 'Dostawca niegotowy'),
    testId: `list-new-chat-${agentRefSlug(agentRef)}`,
    onSelect: () => {
      if (ready) newChat(agentRef, projectId);
      else if (isSignedOut) startProviderSignIn(button, provider, providerSignInMethods(provider, getS().settings.customProviders));
      else openSettings('providers', { provider });
    },
  };
}

/** Opens it under the plus. */
export async function openNewChatMenu(button: HTMLElement, projectId: string): Promise<void> {
  const agents = listAgents();
  const { rows, hasMore } = newChatRows(agents, listThreads({ projectId, includeArchived: true }), projectId);
  const views = rows.every((agent) => agent.ready) ? [] : await readProviders();
  openMenuAt(button, [
    ...(rows.length > 0 ? [
      { header: tr('Nowy czat z') },
      ...rows.map((agent) => agentItem(agent, agents, views, projectId, button)),
      ...(hasMore ? [{ id: 'more', label: tr('Więcej'), testId: 'list-new-more', onSelect: searchInList }] : []),
      { separator: true } as const,
    ] : []),
    { id: 'agent', label: tr('Nowy agent'), icon: 'agent', testId: 'list-new-agent', onSelect: () => openAgentEditor({ projectId }) },
    { id: 'group', label: tr('Nowa grupa'), icon: 'users', testId: 'list-new-group', onSelect: () => editGroup(projectId) },
  ]);
}
