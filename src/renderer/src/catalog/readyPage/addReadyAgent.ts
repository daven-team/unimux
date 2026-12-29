/** Makes an agent of a ready one as it is, with the skills it needs. */
import { shownName } from '../../../../shared/agentNames';
import type { AgentEntry } from '../../../../shared/catalog';
import { freeTitle } from '../../../../shared/freeTitle';
import { translate } from '../../../../shared/i18n';
import type { Language } from '../../../../shared/languages';
import type { ProviderId, ProviderView } from '../../../../shared/providers';
import type { SkillEntry } from '../../../../shared/skills';
import { starterSkill } from '../../starterGallery/content/skills';
import type { AddedAgent } from '../../starterGallery/galleryActions';
import type { StarterAgent } from '../../starterGallery/types';
import { agentName } from '../agentForm';
import { emptyAgent, withBase } from '../newAgent';
import { makeAgent } from '../newAgentActions';

interface Around {
  /** The agents and skills there are. */
  own: readonly AgentEntry[];
  skills: readonly SkillEntry[];
  provider: ProviderId;
  views: readonly ProviderView[];
  language: Language;
}

export function addReadyAgent(item: StarterAgent, { own, skills, provider, views, language }: Around): Promise<AddedAgent> {
  return makeAgent(withBase(emptyAgent(item), item, language), {
    displayName: freeTitle(translate(language, item.title), own.map(shownName)),
    provider,
    item,
    // Under a name the user has a skill of their own, the agent takes that.
    skills: item.skills.flatMap((name) => (skills.some((skill) => skill.scope === 'user' && skill.name === name) ? [] : starterSkill(name) ?? [])),
    taken: own.filter(({ scope }) => scope === 'unimux').map(agentName),
    views,
    language,
  });
}
