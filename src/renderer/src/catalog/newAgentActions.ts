/** Makes the agent of the page and opens its chat. Loaded with the page only. */
import type { AgentEntry } from '../../../shared/catalog';
import { agentModeSettingsOf } from '../../../shared/chat';
import type { Language } from '../../../shared/languages';
import type { ProviderId, ProviderView } from '../../../shared/providers';
import { setCatalogAgents, useDirectory } from '../agent/agentDirectory';
import { useAgentUi } from '../agent/agentUi';
import { chatProviders, whyNotReady } from '../agent/providerReady';
import { tr } from '../i18n';
import { forgetChoice } from '../models/choice';
import { frameNow } from '../shell/rightPanelStore';
import { addAgent, type AddedAgent } from '../starterGallery/galleryActions';
import type { StarterAgent, StarterSkill } from '../starterGallery/types';
import { getS, toast } from '../store';
import { catalogAgents } from './agentFeed';
import { fileNameOf, newAgentDefinition, type NewAgent } from './newAgent';
import { finishNewAgent, useNewAgent } from './newAgentStore';
import { ERRORS } from './problemText';
import { SKILL_ERRORS } from './skillActions';

/** The provider of an agent nobody chose a model for: the default one, else the first that can work now, else the default again. */
export function usualProvider(views: readonly ProviderView[], usual: ProviderId = 'claude'): ProviderId {
  const able = chatProviders(views).filter((view) => whyNotReady(view) === null).map(({ id }) => id);
  return able.includes(usual) ? usual : able[0] ?? usual;
}

/** The list knows it at once: its chat opens before the files are read again. */
function noteAgent(entry: AgentEntry, views: readonly ProviderView[]): void {
  const { catalog, isCatalogRead } = useDirectory.getState();
  const agents = catalogAgents([entry], views, agentModeSettingsOf(getS().settings).defaultPermission);
  setCatalogAgents([...catalog.filter((agent) => agent.agentRef !== entry.agentRef), ...agents], isCatalogRead);
  // One that had this file before may have left its model.
  forgetChoice(entry.agentRef);
}

/** So many names are tried when another file takes one meanwhile. */
const MAX_TRIES = 5;

export interface MakeAgent {
  displayName: string;
  provider: ProviderId;
  item?: StarterAgent;
  /** Those that are written with it. */
  skills: readonly StarterSkill[];
  /** The names of the files there are. */
  taken: readonly string[];
  views: readonly ProviderView[];
  language: Language;
}

async function makeAgent(form: NewAgent, { displayName, provider, item, skills, taken, views, language }: MakeAgent): Promise<AddedAgent> {
  const names = [...taken];
  const written: string[] = [];
  for (let attempt = 1; ; attempt++) {
    const fileName = fileNameOf(displayName, names);
    const added = await addAgent(newAgentDefinition(form, { fileName, displayName, provider, item, language }), attempt === 1 ? skills : []);
    written.push(...added.skills);
    if (added.entry) noteAgent(added.entry, views);
    else if (added.failure?.part === 'agent' && added.failure.code === 'exists' && attempt < MAX_TRIES) {
      names.push(fileName);
      continue;
    }
    return { ...added, skills: written };
  }
}

export const failureText = ({ part, code }: NonNullable<AddedAgent['failure']>) => (part === 'skill' ? SKILL_ERRORS : ERRORS)[code];

/** Whether the user sees the page, which then says itself what went wrong. */
const isPageSeen = (): boolean => useAgentUi.getState().newAgentIn !== null && frameNow().surface === 'agent';

/** Makes the agent of the form, one at a time: the user may leave the page and come back meanwhile. */
export async function createAgent(projectId: string, parts: MakeAgent): Promise<void> {
  const { form, isMaking } = useNewAgent.getState();
  if (!form || isMaking) return;
  useNewAgent.setState({ isMaking: true, failure: null });
  try {
    const { entry, failure } = await makeAgent(form, parts);
    if (entry) return finishNewAgent(entry.agentRef, projectId);
    useNewAgent.setState({ failure });
    if (failure && !isPageSeen()) toast(tr('Nie utworzono agenta {name}. {error}', { name: parts.displayName, error: tr(failureText(failure)) }), 'error');
  } finally {
    useNewAgent.setState({ isMaking: false });
  }
}
