/** What the user already has of what the gallery offers, in step with the app. */
import { useEffect, useState } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import type { SkillEntry } from '../../../shared/skills';
import { agentName } from '../catalog/agentForm';
import { STARTER_SKILLS } from './content/skills';
import type { StarterSkill } from './types';

export interface OwnSkill { entry: SkillEntry; text: string }

export interface OwnItems {
  agents: readonly AgentEntry[];
  skills: readonly SkillEntry[];
  /** Those that may be a skill of the gallery, with their text. */
  skillTexts: readonly OwnSkill[];
}

const maybeOurs = (entry: SkillEntry): boolean => STARTER_SKILLS.some((item) => item.id === entry.name);

/** For the same thing, whatever its name, or one of the user under the name of the ready one, whatever they changed in it. */
const isMadeOf = (item: StarterSkill, { scope, name, description }: SkillEntry): boolean => description === item.description || (scope === 'user' && name === item.id);

/** The ready skills the user does not have yet, on or off. No agent is told about one that a link leads out of its project. */
export const readySkills = (skills: readonly SkillEntry[]): StarterSkill[] => {
  const own = skills.filter(({ problems }) => problems.every(({ code }) => code !== 'leadsOutside'));
  return STARTER_SKILLS.filter((item) => !own.some((entry) => isMadeOf(item, entry)));
};

/** The ready skill this one still is by its name and its description, which are for the agent and in English. */
export const starterOf = (entry: SkillEntry): StarterSkill | undefined =>
  STARTER_SKILLS.find((item) => item.id === entry.name && item.description === entry.description);

async function readSkills(projectId: string | null): Promise<Pick<OwnItems, 'skills' | 'skillTexts'>> {
  const skills = await window.mc.skills.list(projectId ?? undefined);
  const read = await Promise.all(skills.filter(maybeOurs).map(async (entry): Promise<OwnSkill[]> => {
    const file = await window.mc.skills.read(entry.skillRef).catch(() => null);
    return file?.ok ? [{ entry, text: file.text }] : [];
  }));
  return { skills, skillTexts: read.flat() };
}

/** `null` until everything was read once; a part that cannot be read counts as empty, because the app checks every name again when it writes. */
export function useOwnItems(projectId: string | null): OwnItems | null {
  const [state, setState] = useState<{ projectId: string | null; own: Partial<OwnItems> }>({ projectId, own: {} });
  useEffect(() => {
    let isLive = true;
    /** The later of two reads wins. */
    const reader = <T extends Partial<OwnItems>>(read: () => Promise<T>, none: T) => {
      let last = 0;
      return () => {
        const id = ++last;
        const note = (part: T) => { if (isLive && id === last) setState((now) => ({ projectId, own: { ...(now.projectId === projectId ? now.own : {}), ...part } })); };
        read().then(note, () => note(none));
      };
    };
    const agents = reader(async () => ({ agents: await window.mc.catalog.list(projectId ?? undefined) }), { agents: [] });
    const skills = reader(() => readSkills(projectId), { skills: [], skillTexts: [] });
    for (const read of [agents, skills]) read();
    const offs = [window.mc.on('catalog:changed', agents), window.mc.on('skills:changed', skills)];
    return () => {
      isLive = false;
      for (const off of offs) off();
    };
  }, [projectId]);
  const { agents, skills, skillTexts } = state.projectId === projectId ? state.own : {};
  return agents && skills && skillTexts ? { agents, skills, skillTexts } : null;
}

/** What an agent of the gallery finds under the name of a skill it needs. */
export type NeededSkill = 'new' | 'same' | 'own' | 'disabled';
export function neededSkill(item: StarterSkill, own: OwnItems): NeededSkill {
  const entry = own.skills.find(({ scope, name }) => scope === 'user' && name === item.id);
  if (!entry) return 'new';
  if (!entry.enabled) return 'disabled';
  return own.skillTexts.some((skill) => skill.entry === entry && skill.text.trim() === item.text.trim()) ? 'same' : 'own';
}

/** The providers an agent may run on: those the user turned on that have an Agent mode. */
export const agentProviders = (agents: readonly AgentEntry[]): string[] => agents
  .filter(({ scope }) => scope === 'builtin').map(agentName)
  .filter((id) => PROVIDER_REGISTRY.every((p) => p.id !== id || p.agentTransport));

/** Those of `providers` for which unimux copies the skills, because they do not read the Claude folder. */
export const copyProviders = (providers: readonly string[]): string[] => providers.filter((id) => PROVIDER_REGISTRY.some((p) => p.id === id && p.copiesSkills));
