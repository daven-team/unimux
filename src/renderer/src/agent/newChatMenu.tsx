/** The menus of the button over the list: whom to start a chat with, then a new group; and whom a group begins with. */
import { agentLabel } from '../../../shared/agentNames';
import { newChatRows } from '../../../shared/chatList';
import { providerSignInMethods, type ProviderView } from '../../../shared/providers';
import { tr } from '../i18n';
import { startProviderSignIn } from '../providers/signIn';
import { openSettings } from '../settings/openSettings';
import { chooseAppMode } from '../shell/appModeActions';
import { getS } from '../store';
import { openMenuAt } from '../ui/ContextMenu';
import type { MenuItem } from '../ui/types';
import { AgentAvatar } from './AgentAvatar';
import { agentRefSlug, listAgents, setProviderViews, useDirectory, type AgentSummary } from './agentDirectory';
import { canLead, newGroup, rowsNow, type Confirm } from './agentGroups';
import { searchInList } from './agentListUi';
import { openDraft } from './agentUi';
import { candidate, candidateNeeds, type Candidate } from './newChatWith';
import { listThreads } from './threadIndex';

/** An empty chat with an agent, from wherever the user is; its composer says in which project. */
export function newChat(agentRef: string, projectId?: string): void {
  chooseAppMode('agent');
  openDraft(agentRef, projectId);
}

/** The menu does not wait longer for the providers, which say who can start and what the others need. */
const PROVIDERS_WAIT_MS = 500;
/** Right after the start nobody read them yet: a menu without a single agent would be worse than a late one. */
const FIRST_WAIT_MS = 5000;

async function readProviders(waitMs: number): Promise<readonly ProviderView[]> {
  const late = new Promise<readonly ProviderView[]>((resolve) => { setTimeout(() => resolve([]), waitMs); });
  return Promise.race([window.mc.providers.list(), late]).catch(() => []);
}

function agentItem(agent: Candidate, all: readonly AgentSummary[], button: HTMLElement, pick: (agentRef: string) => void = newChat): MenuItem {
  const { agentRef, provider, ready, isSignedOut } = agent;
  const needs = candidateNeeds(agent);
  return {
    id: agentRef,
    label: agentLabel(agent, all, tr),
    media: <AgentAvatar agent={agent} mood={ready ? undefined : 'asleep'} size="sm" />,
    shortcut: needs && tr(needs),
    testId: `list-new-chat-${agentRefSlug(agentRef)}`,
    onSelect: () => {
      if (ready) pick(agentRef);
      else if (isSignedOut) startProviderSignIn(button, provider, providerSignInMethods(provider, getS().settings.customProviders));
      else openSettings('providers', { provider });
    },
  };
}

/** The agents a new group can begin with; the others of it are dragged or picked in their own menu. */
function groupItems(confirm: Confirm): MenuItem[] {
  const agents = listAgents().filter((agent) => canLead(agent.agentRef));
  return agents.map((agent): MenuItem => ({
    id: agent.agentRef,
    label: agentLabel(agent, agents, tr),
    media: <AgentAvatar agent={agent} mood={agent.ready ? undefined : 'asleep'} size="sm" />,
    testId: `list-new-group-${agentRefSlug(agent.agentRef)}`,
    onSelect: () => void newGroup(rowsNow(), agent.agentRef, confirm),
  }));
}

/** Asks with whom a new group begins. */
export function openNewGroupMenu(button: HTMLElement, confirm: Confirm): void {
  openMenuAt(button, [{ header: tr('Nowa grupa') }, ...groupItems(confirm)]);
}

/** The providers alone: a chat with one of them is one without an agent of the user. */
const withoutAgent = (views: readonly ProviderView[]): Candidate[] =>
  newChatRows(listAgents().filter((agent) => agent.builtin).map((agent) => candidate(agent, views)), listThreads({ includeArchived: true }), Infinity).rows;

/** A chat without an agent: with the one provider that can work, or the menu to choose from. */
export async function openChatWithoutAgent(button: HTMLElement): Promise<void> {
  const alone = withoutAgent(await readProviders(PROVIDERS_WAIT_MS));
  const able = alone.filter(({ ready }) => ready);
  if (able.length === 1) newChat(able[0].agentRef);
  else openMenuAt(button, alone.map((agent) => agentItem(agent, alone, button)));
}

/** Whom the work goes to: the agents of the user, then the providers alone. */
export async function openAgentChoice(button: HTMLElement, chosen: string | null, pick: (agentRef: string) => void): Promise<void> {
  const views = await readProviders(PROVIDERS_WAIT_MS);
  const agents = listAgents();
  const { rows } = newChatRows(agents.filter((agent) => !agent.builtin).map((agent) => candidate(agent, views)), listThreads({ includeArchived: true }), Infinity);
  const alone = withoutAgent(views);
  const item = (agent: Candidate): MenuItem => ({ ...agentItem(agent, agents, button, pick), checked: agent.agentRef === chosen });
  openMenuAt(button, [...rows.map(item), ...(alone.length > 0 ? [{ header: tr('Bez agenta') }, ...alone.map(item)] : [])]);
}

/** Opens it under the button. */
export async function openNewChatMenu(button: HTMLElement, confirm: Confirm): Promise<void> {
  const isFirst = useDirectory.getState().builtin === null;
  const views = await readProviders(isFirst ? FIRST_WAIT_MS : PROVIDERS_WAIT_MS);
  if (views.length > 0 && useDirectory.getState().builtin === null) setProviderViews(views);
  const agents = listAgents();
  const { rows, hasMore } = newChatRows(agents.filter((agent) => !agent.builtin).map((agent) => candidate(agent, views)), listThreads({ includeArchived: true }));
  const alone = withoutAgent(views);
  if (rows.length === 0 && alone.length === 0) {
    // Not known yet, or only files that cannot be used, is not the same as none.
    const { builtin, isCatalogRead } = useDirectory.getState();
    const header = builtin === null || !isCatalogRead ? tr('Wczytywanie…') : agents.length === 0 ? tr('Brak agentów') : tr('Nie można użyć pliku agenta');
    openMenuAt(button, [{ header }, { id: 'providers', label: tr('Dostawcy'), icon: 'settings', testId: 'list-new-providers', onSelect: () => openSettings('providers') }]);
    return;
  }
  const groups = groupItems(confirm);
  openMenuAt(button, [
    ...(rows.length > 0 ? [{ header: tr('Nowy czat z') }, ...rows.map((agent) => agentItem(agent, agents, button))] : []),
    ...(hasMore ? [{ id: 'more', label: tr('Więcej'), testId: 'list-new-more', onSelect: searchInList }] : []),
    ...(alone.length > 0 ? [{ header: tr('Bez agenta') }, ...alone.map((agent) => agentItem(agent, agents, button))] : []),
    { separator: true },
    { id: 'group', label: tr('Nowa grupa'), icon: 'users', testId: 'list-new-group', disabled: groups.length === 0, submenu: groups },
  ]);
}
